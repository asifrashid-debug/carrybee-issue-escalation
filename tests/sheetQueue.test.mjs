import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireLease, releaseLease, claimNextJob, drainSheetQueue, enqueueHubWrite, MAX_ATTEMPTS, leaseKey } from '../lib/sheetQueue.mjs';

// Minimal in-memory stand-in for the supabase-js builder calls that lib/sheetQueue.mjs uses.
function fakeSb(seed = {}) {
  const db = { app_config: [], sync_log: [], escalations: [], ...seed };
  let nextId = 1000;
  const getv = (row, col) => {
    if (col.includes('->>')) { const [base, key] = col.split('->>'); return row[base]?.[key] ?? null; }
    return row[col] ?? null;
  };
  const cmp = (a, b) => (a === null || b === null ? null : a < b ? -1 : a > b ? 1 : 0);
  class Q {
    constructor(t) { this.t = t; this.mode = 'select'; this.filters = []; this.ord = null; this.lim = null; this.vals = null; this.isSingle = false; }
    select() { this.wantRows = true; return this; }
    update(v) { this.mode = 'update'; this.vals = v; return this; }
    upsert(v, o) { this.mode = 'upsert'; this.vals = v; this.opts = o; return this; }
    insert(v) { this.mode = 'insert'; this.vals = v; return this; }
    eq(c, v) { this.filters.push((r) => getv(r, c) === v); return this; }
    lt(c, v) { this.filters.push((r) => { const x = cmp(getv(r, c), v); return x !== null && x < 0; }); return this; }
    order(c) { this.ord = c; return this; }
    limit(n) { this.lim = n; return this; }
    single() { this.isSingle = true; return this; }
    then(res, rej) { try { return Promise.resolve(this.exec()).then(res, rej); } catch (e) { return Promise.reject(e).then(res, rej); } }
    exec() {
      const rows = db[this.t];
      const match = rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.mode === 'insert') {
        const row = { id: nextId++, ...this.vals, created_at: new Date().toISOString() };
        rows.push(row);
        return { data: this.wantRows ? row : null, error: null };
      }
      if (this.mode === 'upsert') {
        if (!rows.find((r) => r.key === this.vals.key)) rows.push({ ...this.vals });
        return { data: null, error: null };
      }
      if (this.mode === 'update') {
        match.forEach((r) => Object.assign(r, this.vals));
        return { data: this.wantRows ? match.map((r) => ({ ...r })) : null, error: null };
      }
      let out = match;
      if (this.ord) out = [...out].sort((a, b) => a[this.ord] - b[this.ord]);
      if (this.lim != null) out = out.slice(0, this.lim);
      if (this.isSingle) return out.length ? { data: { ...out[0] }, error: null } : { data: null, error: { message: 'no rows' } };
      return { data: out.map((r) => ({ ...r })), error: null };
    }
  }
  return { db, from: (t) => new Q(t) };
}

const SID = 'SHEET_OSD';
const job = (over = {}) => ({ spreadsheet_id: SID, status: 'queued', retries: 0, issue_id: 'CB-1', ...over });
const at = (ms) => ms; // fixed clock helper

test('lease: one holder at a time, free after release', async () => {
  const sb = fakeSb();
  const a = await acquireLease(sb, SID, 'drain-a', at(1_000_000));
  assert.ok(a, 'first drain gets the lease');
  assert.equal(await acquireLease(sb, SID, 'drain-b', at(1_000_100)), null, 'second drain is refused while held');
  await releaseLease(sb, a);
  const b = await acquireLease(sb, SID, 'drain-b', at(1_000_200));
  assert.ok(b, 'released lease can be taken');
  assert.equal(b.key, leaseKey(SID));
});

test('lease: an expired lease is taken over', async () => {
  const sb = fakeSb();
  await acquireLease(sb, SID, 'crashed', at(1_000_000), 60_000);
  assert.equal(await acquireLease(sb, SID, 'drain-b', at(1_000_000 + 30_000)), null, 'not expired yet');
  assert.ok(await acquireLease(sb, SID, 'drain-b', at(1_000_000 + 61_000)), 'expired, so taken over');
});

test('enqueue: queues a hub job with the sheet id; a zone with no sheet is logged as failed', async () => {
  const sb = fakeSb();
  const ok = await enqueueHubWrite(sb, { issue_id: 'CB-1', zone: 'OSD' }, SID);
  assert.deepEqual(ok, { queued: true });
  assert.equal(sb.db.sync_log[0].status, 'queued');
  assert.equal(sb.db.sync_log[0].spreadsheet_id, SID);
  const bad = await enqueueHubWrite(sb, { issue_id: 'CB-2', zone: 'XYZ' }, undefined);
  assert.equal(bad.queued, false);
  assert.equal(sb.db.sync_log[1].status, 'failed');
});

test('drain: writes queued jobs in order, marks them success, and releases the lease', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, issue_id: 'A' }), job({ id: 2, issue_id: 'B' })] });
  const written = [];
  const r = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h1', writeJob: async (j) => { written.push(j.issue_id); } });
  assert.deepEqual(written, ['A', 'B']);
  assert.deepEqual({ busy: r.busy, done: r.done, failed: r.failed, more: r.more }, { busy: false, done: 2, failed: 0, more: false });
  assert.deepEqual(sb.db.sync_log.map((j) => j.status), ['success', 'success']);
  const lease = sb.db.app_config.find((c) => c.key === leaseKey(SID));
  assert.equal(lease.value.holder, 'free', 'lease released');
});

test('drain: a busy sheet writes nothing', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1 })] });
  await acquireLease(sb, SID, 'someone-else');
  let calls = 0;
  const r = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h2', writeJob: async () => { calls++; } });
  assert.equal(r.busy, true);
  assert.equal(calls, 0);
  assert.equal(sb.db.sync_log[0].status, 'queued');
});

test('drain: two drains racing on one sheet, only one writes, the other is busy', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, issue_id: 'A' }), job({ id: 2, issue_id: 'B' })] });
  const slow = async () => new Promise((res) => setTimeout(res, 20));
  const [x, y] = await Promise.all([
    drainSheetQueue({ sb, spreadsheetId: SID, holder: 'x', writeJob: slow }),
    drainSheetQueue({ sb, spreadsheetId: SID, holder: 'y', writeJob: slow }),
  ]);
  assert.equal([x, y].filter((r) => r.busy).length, 1, 'exactly one drain is refused');
  assert.equal([x, y].reduce((n, r) => n + r.done, 0), 2, 'every job written once');
});

test('drain: writes are never run in parallel on one sheet', async () => {
  const sb = fakeSb({ sync_log: [1, 2, 3].map((id) => job({ id, issue_id: `I${id}` })) });
  let inFlight = 0, peak = 0;
  await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h', writeJob: async () => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((res) => setTimeout(res, 5));
    inFlight--;
  } });
  assert.equal(peak, 1);
});

test('drain: a failed job goes back to queued with retries+1, and is tried once per drain', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, issue_id: 'BAD' }), job({ id: 2, issue_id: 'GOOD' })] });
  const seen = [];
  const writeJob = async (j) => { seen.push(j.issue_id); if (j.issue_id === 'BAD') throw new Error('sheet 429'); };
  const r = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h', writeJob });
  assert.deepEqual(seen, ['BAD', 'GOOD'], 'failed job is not retried in the same drain; the next job still runs');
  assert.equal(r.failed, 1);
  assert.equal(r.done, 1);
  const bad = sb.db.sync_log.find((j) => j.id === 1);
  assert.equal(bad.status, 'queued');
  assert.equal(bad.retries, 1);
  assert.match(bad.error_message, /429/);
});

test('drain: a job that keeps failing is dropped to failed after MAX_ATTEMPTS drains', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, issue_id: 'BAD' })] });
  const failing = async () => { throw new Error('boom'); };
  for (let i = 0; i < MAX_ATTEMPTS; i++) await drainSheetQueue({ sb, spreadsheetId: SID, holder: `h${i}`, writeJob: failing });
  const j = sb.db.sync_log[0];
  assert.equal(j.status, 'failed');
  assert.equal(j.retries, MAX_ATTEMPTS);
});

test('drain: stops at the limit and reports more, and the next drain takes the rest', async () => {
  const sb = fakeSb({ sync_log: Array.from({ length: 12 }, (_, i) => job({ id: i + 1, issue_id: `I${i + 1}` })) });
  const ok = async () => {};
  const a = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'a', writeJob: ok, limit: 10 });
  assert.equal(a.done, 10);
  assert.equal(a.more, true);
  const b = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'b', writeJob: ok, limit: 10 });
  assert.equal(b.done, 2);
  assert.equal(b.more, false);
});

test('drain: only jobs for the drained sheet are written', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, spreadsheet_id: 'OTHER', issue_id: 'X' }), job({ id: 2, issue_id: 'Y' })] });
  const seen = [];
  await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h', writeJob: async (j) => seen.push(j.issue_id) });
  assert.deepEqual(seen, ['Y']);
  assert.equal(sb.db.sync_log[0].status, 'queued');
});

test('claim: a processing job left behind by a crash is taken back after it goes stale', async () => {
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  const sb = fakeSb({ sync_log: [job({ id: 1, status: 'processing', updated_at: old, issue_id: 'STUCK' })] });
  const seen = [];
  const r = await drainSheetQueue({ sb, spreadsheetId: SID, holder: 'h', writeJob: async (j) => seen.push(j.issue_id) });
  assert.deepEqual(seen, ['STUCK']);
  assert.equal(r.done, 1);
});

test('claim: a fresh processing job is left alone', async () => {
  const sb = fakeSb({ sync_log: [job({ id: 1, status: 'processing', updated_at: new Date().toISOString() })] });
  const got = await claimNextJob(sb, SID, [], Date.now());
  assert.equal(got, null);
});

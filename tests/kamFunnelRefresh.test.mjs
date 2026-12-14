import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  refreshKamFunnel, autoBlockReason, parseSourceRef, sourceRefFor, funnelSource,
  AUTO_UPLOADER, AUTO_MAX_DEACTIVATE_SHARE,
} from '../lib/kamFunnelRefresh.mjs';

const SID = '1YBOhdN5r6dPFfYg19ebSEsu0I0_cusZ-HrWVAgbm6UE';
const REF = sourceRefFor(SID, 'Unique Merchants');

// Minimal Supabase stand-in: business_master pages, business_upload_log, business_master_changes.
function fakeDb({ master, lastRef = REF }) {
  const writes = { upserts: [], changes: [], logs: [], logUpdates: [] };
  const sb = {
    from(table) {
      if (table === 'business_master') {
        return {
          select: () => ({ order: () => ({ range: async (from, to) => ({ data: master.slice(from, to + 1), error: null }) }) }),
          upsert: async (rows) => { writes.upserts.push(...rows); return { error: null }; },
        };
      }
      if (table === 'business_upload_log') {
        return {
          select: () => {
            const q = { eq: () => q, order: () => q, limit: async () => ({ data: lastRef ? [{ source_ref: lastRef }] : [], error: null }) };
            return q;
          },
          insert: (row) => { writes.logs.push(row); return { select: () => ({ single: async () => ({ data: { id: 9 }, error: null }) }) }; },
          update: (patch) => ({ eq: async () => { writes.logUpdates.push(patch); return { error: null }; } }),
        };
      }
      if (table === 'business_master_changes') {
        return { insert: async (rows) => { writes.changes.push(...rows); return { error: null }; } };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { sb, writes };
}

const HEADER = ['business id', 'business name', 'KAM name', 'source'];
const active = (id, name, kam) => ({ business_id: id, business_name: name, kam_name: kam, is_active: true });

test('parseSourceRef reads the sheet and tab the admin upload logged', () => {
  assert.deepEqual(parseSourceRef(REF), { sid: SID, tab: 'Unique Merchants' });
  assert.equal(parseSourceRef('upload.csv'), null);
});

test('funnelSource prefers KAM_FUNNEL_SHEET / KAM_FUNNEL_TAB over the upload log', async () => {
  const { sb } = fakeDb({ master: [] });
  assert.deepEqual(await funnelSource(sb, { KAM_FUNNEL_SHEET: `https://docs.google.com/spreadsheets/d/${SID}/edit`, KAM_FUNNEL_TAB: 'Live' }), { sid: SID, tab: 'Live' });
  assert.deepEqual(await funnelSource(sb, {}), { sid: SID, tab: 'Unique Merchants' });
});

test('a new funnel merchant is added and logged as the system refresh', async () => {
  const { sb, writes } = fakeDb({ master: [active('1', 'Old Shop', 'A')] });
  const readTab = async (sid, tab) => { assert.equal(sid, SID); assert.equal(tab, 'Unique Merchants'); return [HEADER, ['1', 'Old Shop', 'A'], ['43892', 'Luxe Choco BD', 'Akash Saha']]; };
  const r = await refreshKamFunnel({ sb, readTab, env: {} });
  assert.equal(r.status, 'applied');
  assert.equal(r.summary.added, 1);
  assert.deepEqual(writes.upserts.map((u) => u.business_id), ['43892']);
  assert.equal(writes.logs[0].uploaded_by, AUTO_UPLOADER);
  assert.equal(writes.logs[0].source, 'sheet');
  assert.equal(writes.logUpdates.at(-1).status, 'done');
});

test('no change means no log row, so the ops sync keeps its cached KAM index', async () => {
  const { sb, writes } = fakeDb({ master: [active('1', 'Old Shop', 'A')] });
  const r = await refreshKamFunnel({ sb, readTab: async () => [HEADER, ['1', 'Old Shop', 'A']], env: {} });
  assert.equal(r.status, 'unchanged');
  assert.equal(writes.logs.length, 0);
  assert.equal(writes.upserts.length, 0);
});

test('a dry run plans but writes nothing', async () => {
  const { sb, writes } = fakeDb({ master: [] });
  const r = await refreshKamFunnel({ sb, readTab: async () => [HEADER, ['2', 'New', 'K']], dryRun: true, env: {} });
  assert.equal(r.status, 'would_apply');
  assert.equal(writes.logs.length + writes.upserts.length, 0);
});

test(`a refresh that would deactivate over ${AUTO_MAX_DEACTIVATE_SHARE * 100}% of active merchants waits for an admin`, async () => {
  const master = Array.from({ length: 20 }, (_, i) => active(String(i + 1), `Shop ${i + 1}`, 'K'));
  const keep = master.slice(0, 17).map((m) => [m.business_id, m.business_name, 'K']); // drops 3 of 20 = 15%
  const { sb, writes } = fakeDb({ master });
  const r = await refreshKamFunnel({ sb, readTab: async () => [HEADER, ...keep], env: {} });
  assert.equal(r.status, 'blocked');
  assert.match(r.reason, /deactivate 3 of 20/);
  assert.equal(writes.upserts.length, 0);
});

test('autoBlockReason allows a small drop and refuses an empty tab', () => {
  assert.equal(autoBlockReason({ counts: { activeAfter: 95, deactivated: 5, activeBefore: 100 } }), null);
  assert.match(autoBlockReason({ counts: { activeAfter: 0, deactivated: 0, activeBefore: 100 } }), /no usable merchants/);
});

test('with no sheet configured and no earlier sheet upload, the refresh skips', async () => {
  const { sb } = fakeDb({ master: [], lastRef: null });
  const r = await refreshKamFunnel({ sb, readTab: async () => { throw new Error('should not read'); }, env: {} });
  assert.equal(r.status, 'skipped');
});

test('vercel.json runs the refresh once a day at 10:00 AM Dhaka (04:00 UTC) through the top-level crons array', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const entries = config.crons.filter((c) => c.path === '/api/cron/kam-funnel-refresh');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].schedule, '0 4 * * *');
  assert.equal(Object.values(config.schedules || {}).some((s) => s.path === '/api/cron/kam-funnel-refresh'), false);
});

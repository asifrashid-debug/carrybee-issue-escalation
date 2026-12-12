// API 2 (Inbound CRM read-only): rules in lib/crmApi.mjs, reads in lib/crmRead.mjs, guard in lib/crmHttp.js,
// routes in app/api/crm/*.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CRM_COLUMNS, CRM_EXCLUDED, CRM_LIMITS, createRateLimiter, decodeCursor, dhakaDayBound, encodeCursor, ilikeExact,
  keysetFilter, parseListQuery, shapeFollowups, shapeHistory, shapeRecord, shapeReference,
} from '../lib/crmApi.mjs';
import { getEscalation, getReference, listEscalations } from '../lib/crmRead.mjs';
import { indexCategories } from '../lib/categorySla.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const qs = (s) => new URLSearchParams(s);

// ---------- a fake Supabase client that records every query ----------
function fakeDb(tables) {
  const calls = [];
  const from = (table) => {
    const call = { table, ops: [] };
    calls.push(call);
    const rows = () => tables[table] || [];
    const b = {};
    for (const op of ['select', 'order', 'limit', 'in', 'gte', 'lte', 'lt', 'eq', 'or', 'ilike', 'range']) {
      b[op] = (...args) => { call.ops.push([op, ...args]); return b; };
    }
    b.maybeSingle = () => Promise.resolve({ data: rows()[0] || null, error: null });
    b.then = (ok, bad) => {
      const range = call.ops.find((o) => o[0] === 'range');
      const limit = call.ops.find((o) => o[0] === 'limit');
      let data = rows();
      if (range) data = data.slice(range[1], range[2] + 1);
      else if (limit) data = data.slice(0, limit[1]);
      return Promise.resolve({ data, error: null }).then(ok, bad);
    };
    return b;
  };
  return { sb: { from }, calls };
}

const ROW = (n, extra = {}) => ({
  issue_id: `CB-09-12-A00${n}`, channel: 'MX', email: 'mx.agent@carrybee.com', submitted_at: '2026-12-09T04:00:00.000Z',
  zone: 'ISD', issue_category: 'Pickup', issue_sub_category: 'Late', issue_status: 'Open', ops_status: 'Pending',
  is_archived: false, updated_at: `2026-12-09T06:0${n}:00.123456+00:00`,
  // internal columns a careless select('*') would return; they must never come out
  sheet_row_number: 12, drive_link: 'https://drive.example/x', row_version: 3,
  ...extra,
});

// ---------- field allowlist ----------
test('the column allowlist covers the contract and never includes an excluded field', () => {
  for (const f of CRM_EXCLUDED) assert.ok(!CRM_COLUMNS.includes(f), `${f} must not be selectable`);
  assert.equal(new Set(CRM_COLUMNS).size, CRM_COLUMNS.length, 'no duplicate columns');
  for (const f of ['issue_id', 'layer1_response', 'final_response', 'kam_feedback_status', 'ops_issue_status', 'ops_status',
    'validation', 'pick_due_at', 'pick_missed', 'ir_status', 'business_pick_time', 'is_archived', 'updated_at']) {
    assert.ok(CRM_COLUMNS.includes(f), `${f} is part of the contract`);
  }
});

test('a record keeps only allow-listed fields, adds external_id after issue_id and the SLA summary', () => {
  const index = indexCategories([{ category: 'Pickup', sub_category: 'Late', side: 'requester', is_active: true, sla_isd: 2 }]);
  const rec = shapeRecord(ROW(1), { externalId: 'INBCRM-1', slaIndex: index, nowMs: Date.parse('2026-12-12T00:00:00Z') });
  const keys = Object.keys(rec);
  assert.deepEqual(keys.slice(0, 2), ['issue_id', 'external_id']);
  for (const f of CRM_EXCLUDED) assert.ok(!(f in rec), `${f} leaked`);
  assert.equal(rec.external_id, 'INBCRM-1');
  assert.equal(rec.sla_resolution_days, 2);
  assert.equal(rec.sla_resolution_due_at, '2026-12-11T04:00:00.000Z');
  assert.equal(rec.sla_resolution_breached, true);
  assert.equal(rec.layer1_response, null, 'missing values are null, not undefined');
  assert.equal(shapeRecord(ROW(1, { is_archived: null }), { slaIndex: index }).is_archived, false);
});

// ---------- parameters ----------
test('list parameters are validated and every problem is reported', () => {
  assert.deepEqual(parseListQuery(qs('')).query, { limit: 100, includeArchived: true });
  const bad = parseListQuery(qs('limit=501&updated_since=yesterday&cursor=zzz&channel=SMS&zone=DHK&issue_status=Done&include_archived=maybe&reporter_email=a*b@x.com&foo=1'));
  assert.equal(bad.ok, false);
  const params = bad.errors.map((e) => e.param).sort();
  assert.deepEqual(params, ['channel', 'cursor', 'foo', 'include_archived', 'issue_status', 'limit', 'reporter_email', 'updated_since', 'zone']);
  const many = Array.from({ length: CRM_LIMITS.idsMax + 1 }, (_, i) => `CB-01-01-${String(i).padStart(4, '0')}`).join(',');
  assert.equal(parseListQuery(qs(`issue_id=${many}`)).ok, false);
  const good = parseListQuery(qs('limit=500&channel=mx&zone=isd&issue_status=closed&include_archived=false&reporter_email=MX.Agent@CarryBee.com&issue_id=CB-1, CB-2,CB-1'));
  assert.equal(good.ok, true);
  assert.deepEqual({ ...good.query, issueIds: good.query.issueIds }, {
    limit: 500, includeArchived: false, channel: 'MX', zone: 'ISD', issue_status: 'Closed',
    reporterEmail: 'mx.agent@carrybee.com', issueIds: ['CB-1', 'CB-2'],
  });
});

test('a plain date is a whole Dhaka day; a timestamp is used as it is', () => {
  assert.deepEqual(dhakaDayBound('2026-12-01', 'from'), { iso: '2026-11-30T18:00:00.000Z', exclusive: false });
  assert.deepEqual(dhakaDayBound('2026-12-01', 'to'), { iso: '2026-12-01T18:00:00.000Z', exclusive: true });
  assert.deepEqual(dhakaDayBound('2026-12-01T10:00:00Z', 'to'), { iso: '2026-12-01T10:00:00.000Z', exclusive: false });
  assert.equal(dhakaDayBound('2026-02-30', 'from'), null);
  assert.equal(parseListQuery(qs('submitted_from=2026-12-09&submitted_to=2026-12-01')).ok, false);
});

test('the cursor round-trips the exact stored updated_at and rejects anything else', () => {
  const row = { updated_at: '2026-12-09T06:12:50.112345+00:00', issue_id: 'CB-09-12-K7QM' };
  assert.deepEqual(decodeCursor(encodeCursor(row)), row);
  assert.equal(decodeCursor('not-a-cursor'), null);
  assert.equal(decodeCursor(Buffer.from('{"u":"x","i":"CB-1"}').toString('base64url')), null);
  assert.equal(keysetFilter(row), 'updated_at.gt."2026-12-09T06:12:50.112345+00:00",and(updated_at.eq."2026-12-09T06:12:50.112345+00:00",issue_id.gt."CB-09-12-K7QM")');
  assert.equal(ilikeExact('a_b%c\\d'), 'a\\_b\\%c\\\\d');
});

// ---------- reads ----------
test('list: explicit allowlist select, stable order, filters, has_more and next_cursor', async () => {
  const { sb, calls } = fakeDb({
    escalations: [ROW(1), ROW(2), ROW(3)],
    mx_api_requests: [{ external_id: 'INBCRM-2', issue_id: 'CB-09-12-A002' }],
    category_master: [],
  });
  const q = parseListQuery(qs('limit=2&updated_since=2026-12-09T06:00:00Z&channel=MX&include_archived=false&submitted_to=2026-12-09')).query;
  const out = await listEscalations(sb, q, new Date('2026-12-09T07:00:00Z'));
  const esc = calls.find((c) => c.table === 'escalations').ops;
  assert.deepEqual(esc[0], ['select', CRM_COLUMNS.join(',')]);
  assert.ok(!esc.some((o) => o[0] === 'select' && o[1] === '*'));
  assert.deepEqual(esc.filter((o) => o[0] === 'order').map((o) => o[1]), ['updated_at', 'issue_id']);
  assert.deepEqual(esc.find((o) => o[0] === 'limit'), ['limit', 3], 'one extra row tells whether there is a next page');
  assert.deepEqual(esc.find((o) => o[0] === 'gte'), ['gte', 'updated_at', '2026-12-09T06:00:00.000Z']);
  assert.ok(esc.some((o) => o[0] === 'eq' && o[1] === 'is_archived' && o[2] === false));
  assert.ok(esc.some((o) => o[0] === 'lt' && o[1] === 'submitted_at' && o[2] === '2026-12-09T18:00:00.000Z'));
  assert.equal(out.data.length, 2);
  assert.equal(out.has_more, true);
  assert.deepEqual(decodeCursor(out.next_cursor), { updated_at: ROW(2).updated_at, issue_id: 'CB-09-12-A002' });
  assert.equal(out.data[1].external_id, 'INBCRM-2');
  assert.equal(out.data[0].external_id, null);
  assert.equal(out.server_time, '2026-12-09T07:00:00.000Z');
  for (const rec of out.data) for (const f of CRM_EXCLUDED) assert.ok(!(f in rec));
});

test('list: the last page has no cursor; a cursor adds the keyset filter', async () => {
  const { sb, calls } = fakeDb({ escalations: [ROW(3)], mx_api_requests: [], category_master: [] });
  const cursor = encodeCursor(ROW(2));
  const out = await listEscalations(sb, parseListQuery(qs(`cursor=${cursor}`)).query);
  assert.equal(out.has_more, false);
  assert.equal(out.next_cursor, null);
  const or = calls.find((c) => c.table === 'escalations').ops.find((o) => o[0] === 'or');
  assert.equal(or[1], keysetFilter(decodeCursor(cursor)));
});

test('list: external_id finds the CRM issues, and an unknown one returns an empty page without a table scan', async () => {
  const hit = fakeDb({ escalations: [ROW(2)], mx_api_requests: [{ external_id: 'INBCRM-2', issue_id: 'CB-09-12-A002' }], category_master: [] });
  await listEscalations(hit.sb, parseListQuery(qs('external_id=INBCRM-2')).query);
  assert.deepEqual(hit.calls.find((c) => c.table === 'escalations').ops.find((o) => o[0] === 'in'), ['in', 'issue_id', ['CB-09-12-A002']]);

  const miss = fakeDb({ escalations: [ROW(1)], mx_api_requests: [], category_master: [] });
  const out = await listEscalations(miss.sb, parseListQuery(qs('external_id=NOPE-1')).query);
  assert.deepEqual(out.data, []);
  assert.equal(out.has_more, false);
  assert.ok(!miss.calls.some((c) => c.table === 'escalations'));
});

test('detail: record, history without actor_email, follow-ups without notes; unknown issue is null', async () => {
  const { sb } = fakeDb({
    escalations: [ROW(1)],
    mx_api_requests: [],
    category_master: [],
    audit_log: [
      { id: 2, field_name: 'issue_status', old_value: 'Open', new_value: 'Closed', source: 'tracker', created_at: '2026-12-10T05:02:00Z', actor_email: 'staff@carrybee.com' },
      { id: 1, field_name: 'create', old_value: null, new_value: 'CB-09-12-A001', source: 'system', created_at: '2026-12-09T04:00:00Z', actor_email: 'staff@carrybee.com' },
    ],
    followups: [{ level: 1, done_at: '2026-12-09T09:00:00Z', actor_email: 'cm@carrybee.com', note: 'called' }, { level: 0, done_at: '2026-12-09T08:00:00Z' }],
  });
  const out = await getEscalation(sb, 'CB-09-12-A001');
  assert.equal(out.data.issue_id, 'CB-09-12-A001');
  assert.deepEqual(out.history.map((h) => h.field), ['create', 'issue_status']);
  assert.ok(out.history.every((h) => !('actor_email' in h)));
  assert.deepEqual(out.followups, [{ level: 0, kind: 'KAM', done_at: '2026-12-09T08:00:00Z' }, { level: 1, kind: 'CM', done_at: '2026-12-09T09:00:00Z' }]);
  assert.equal(await getEscalation(fakeDb({ escalations: [] }).sb, 'CB-00-00-NONE'), null);
});

test('reference: hubs and active category pairs with their priority', async () => {
  const { sb } = fakeDb({
    hub_master: [{ hub_name: 'Mirpur Hub', zone: 'ISD', division: 'Dhaka' }],
    category_master: [{ category: 'Pickup', sub_category: 'Late', issue_type: 'Regular', is_active: true }, { category: 'Damage', sub_category: 'Broken', issue_type: 'Critical', is_active: true }],
  });
  const out = await getReference(sb, new Date('2026-12-09T06:20:00Z'));
  assert.deepEqual(out.hubs, [{ hub_name: 'Mirpur Hub', zone: 'ISD', division: 'Dhaka' }]);
  assert.deepEqual(out.category_pairs, [{ category: 'Damage', sub_category: 'Broken', priority: 'P1' }, { category: 'Pickup', sub_category: 'Late', priority: 'P3' }]);
  assert.equal(out.generated_at, '2026-12-09T06:20:00.000Z');
  assert.deepEqual(shapeReference([], [{ category: 'A', sub_category: 'B', issue_type: 'Urgent', is_active: false }]).category_pairs, []);
  assert.deepEqual(shapeHistory([]), []);
  assert.deepEqual(shapeFollowups([]), []);
});

// ---------- rate limit ----------
test('rate limit: 120 a minute, refilled smoothly, with a Retry-After in seconds', () => {
  let t = 0;
  const rl = createRateLimiter({ perMinute: 120, now: () => t });
  for (let i = 0; i < 120; i += 1) assert.equal(rl.take().ok, true);
  const blocked = rl.take();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.retryAfter, 1);
  t += 500; // half a second refills one request
  assert.equal(rl.take().ok, true);
  assert.equal(rl.take().ok, false);
});

// ---------- routes, middleware and migration ----------
test('routes are GET-only, key-checked with CRM_READ_API_KEY, and public in middleware', () => {
  const guard = read('lib/crmHttp.js');
  assert.doesNotMatch(read('lib/crmRead.mjs'), /next\/server/);
  assert.match(guard, /apiKeyOk\(bearerToken\(req\.headers\.get\('authorization'\)\), process\.env\.CRM_READ_API_KEY\)/);
  assert.match(guard, /'WWW-Authenticate': 'Bearer'/);
  assert.match(guard, /'Retry-After'/);
  assert.doesNotMatch(guard, /MX_API_KEY/);
  for (const file of ['app/api/crm/escalations/route.js', 'app/api/crm/escalations/[id]/route.js', 'app/api/crm/reference/route.js']) {
    const src = read(file);
    assert.match(src, /export async function GET\(req/);
    assert.match(src, /const denied = crmGuard\(req\);/);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.match(src, new RegExp(`export const ${m} = methodNotAllowed;`));
    assert.doesNotMatch(src, /select\('\*'\)/);
  }
  assert.match(read('middleware.js'), /'\/api\/mx\/', '\/api\/crm\/'/);
  assert.match(read('supabase/migrations/044_escalations_updated_at_index.sql'), /CREATE INDEX IF NOT EXISTS escalations_updated_at_issue_idx\s+ON public\.escalations \(updated_at, issue_id\);/);
});

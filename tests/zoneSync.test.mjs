import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planPullRow, SHEET_WINS_FIELDS } from '../lib/divisionPull.mjs';
import { planRefresh, planRefreshRows } from '../lib/divisionRefresh.mjs';
import { applyRowChanges } from '../lib/divisionApply.mjs';
import { ZONE_SYNC_ZONES, isZoneSyncZone, zoneSheetId } from '../lib/zoneSync.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// ---------------------------------------------------------------- zone identity (planPullRow)

function zoneSheetRow(over = {}) {
  const r = new Array(39).fill('');
  r[0] = 'ISD-1';
  r[16] = 'Typed on sheet';
  r[29] = '4';       // AD: matches dbRow.row_version
  r[30] = '05-Dec-2026 01:00 AM'; // AE baseline (older than dbRow.updated_at)
  return Object.assign(r, over);
}

function zoneDbRow(over = {}) {
  return {
    issue_id: 'ISD-1', zone: 'ISD', concern_hub: 'ISD-Hub', row_version: 4,
    updated_at: '2026-12-05T01:30:00Z', // newer than the AE baseline
    layer1_response: 'DB value', layer2_response: null, layer3_response: null,
    final_response: null, ops_issue_status: null, remarks: null,
    ops_status: null, validation: null, ops_category: null,
    ...over,
  };
}

test('zone mode: a row from another zone is skipped', () => {
  const plan = planPullRow(zoneSheetRow(), zoneDbRow({ zone: 'CTG' }), { zone: 'ISD' });
  assert.equal(plan.action, 'skip');
  assert.equal(plan.reason, 'not_zone_row');
});

test('zone mode: identity comes from the DB zone, not column Z (blank on hub rows)', () => {
  const plan = planPullRow(zoneSheetRow(), zoneDbRow(), { zone: 'ISD', changedIdx: [16] });
  assert.equal(plan.action, 'apply');
  // The edited response column wins over the newer DB value (spec point 2).
  assert.deepEqual(plan.changes, [{ field: 'layer1_response', from: 'DB value', to: 'Typed on sheet' }]);
});

test('zone mode: an untouched column is never written back', () => {
  const plan = planPullRow(zoneSheetRow({ 22: 'sheet remark' }), zoneDbRow({ remarks: 'db remark' }), {
    zone: 'ISD', changedIdx: [16],
  });
  assert.equal(plan.action, 'apply');
  assert.ok(!plan.changes.some((c) => c.field === 'remarks'));
});

test('zone mode: response columns are the sheet-wins set from the spec (Q,R,S,T,AA,AB)', () => {
  assert.deepEqual(
    [...SHEET_WINS_FIELDS].sort(),
    ['final_response', 'layer1_response', 'layer2_response', 'layer3_response', 'ops_status', 'validation'],
  );
});

test('division mode: unchanged - Z column and hub set still decide identity', () => {
  const r = new Array(39).fill('');
  r[0] = 'OSD-1';
  r[25] = 'Sylhet';
  r[29] = '1';
  r[30] = '05-Dec-2026 01:00 AM';
  const db = zoneDbRow({ issue_id: 'OSD-1', zone: 'OSD', concern_hub: 'Sylhet-Sadar', row_version: 1, updated_at: '2026-12-01T00:00:00Z' });
  const ok = planPullRow(r, db, { division: 'Sylhet', hubs: new Set(['Sylhet-Sadar']), changedIdx: [16] });
  assert.equal(ok.action, 'apply');
  const wrongHub = planPullRow(r, db, { division: 'Sylhet', hubs: new Set(['Other']), changedIdx: [16] });
  assert.equal(wrongHub.reason, 'not_division_row');
  const wrongZ = planPullRow(Object.assign(r, { 25: '' }), db, { division: 'Sylhet', hubs: new Set(['Sylhet-Sadar']) });
  assert.equal(wrongZ.reason, 'not_division_row');
});

// ---------------------------------------------------------------- refresh planner (zone mode)

function refreshSheetRow(over = {}) {
  const r = new Array(32).fill('');
  r[0] = 'ISD-1';
  r[7] = 'ISD-Hub';
  r[16] = 'Sheet text';
  r[26] = 'Completed';
  r[29] = '4';
  r[30] = '05-Dec-2026 01:00 AM';
  return Object.assign(r, over);
}

function refreshDbRow(over = {}) {
  return {
    issue_id: 'ISD-1', zone: 'ISD', concern_hub: 'ISD-Hub', row_version: 5,
    layer1_response: 'DB text', layer2_response: null, layer3_response: null, final_response: null,
    ops_issue_status: null, remarks: null, ops_status: 'Completed', validation: null, ops_category: null,
    ...over,
  };
}

test('zone refresh: a non-blank layer difference is reported, never overwritten', () => {
  const p = planRefresh(refreshSheetRow(), refreshDbRow(), { zone: 'ISD' });
  assert.deepEqual(p.overwrites, []);
  assert.deepEqual(p.differs, [{ field: 'layer1_response', sheet: 'Sheet text', db: 'DB text' }]);
  assert.equal(p.stamp, false);
});

test('zone refresh: blank cells are filled from the DB', () => {
  const p = planRefresh(refreshSheetRow({ 16: '' }), refreshDbRow(), { zone: 'ISD' });
  assert.deepEqual(p.fill, [{ idx: 16, field: 'layer1_response', value: 'DB text' }]);
  assert.equal(p.stamp, true);
});

test('zone refresh: rows are identified by DB zone; Z stays blank', () => {
  const dbById = new Map([['ISD-1', refreshDbRow()]]);
  const derive = () => ['pick', 'resolution', 'overall'];
  const out = planRefreshRows([{ row: 2, values: refreshSheetRow() }], dbById, {
    zone: 'ISD', snapshotStamp: '05-Dec-2026 02:00 AM', derive,
  });
  assert.equal(out.skipped, 0);
  assert.equal(out.derived.length, 1, 'every matched row gets the AG:AI + layer-time write plan');
  assert.deepEqual(out.derived[0].cells, ['pick', 'resolution', 'overall']);

  const other = planRefreshRows([{ row: 2, values: refreshSheetRow() }], dbById, {
    zone: 'CTG', snapshotStamp: '05-Dec-2026 02:00 AM', derive,
  });
  assert.equal(other.skipped, 1);
  assert.equal(other.skipped_rows[0].reason, 'not_zone_row');
});

test('zone refresh: division-mode skip reasons are untouched', () => {
  const dbById = new Map([['ISD-1', refreshDbRow()]]);
  const blankZ = planRefreshRows([{ row: 2, values: refreshSheetRow({ 25: '' }) }], dbById, {
    division: 'Sylhet', hubs: new Set(['ISD-Hub']), snapshotStamp: 'x',
  });
  assert.equal(blankZ.skipped_rows[0].reason, 'blank_division');
});

// ---------------------------------------------------------------- applyRowChanges zone tagging

function fakeSb(dbRow) {
  const calls = { inserts: [] };
  function query(table) {
    const q = {
      update() { return q; }, eq() { return q; },
      insert(rows) { calls.inserts.push({ table, rows }); return Promise.resolve({ error: null }); },
      select() { return Promise.resolve({ data: [dbRow], error: null }); },
    };
    return q;
  }
  return { sb: { from: query }, calls };
}

test('zone apply tags the audit actor and sync_log payload as zone:<zone>', async () => {
  const dbRow = refreshDbRow();
  const { sb, calls } = fakeSb(dbRow);
  const res = await applyRowChanges(sb, {
    zone: 'ISD', issueId: 'ISD-1', dbRow, sid: 'sheet-xyz',
    changes: [{ field: 'layer1_response', from: 'DB text', to: 'Sheet text' }],
  });
  assert.equal(res.status, 'applied');
  const audit = calls.inserts.find((i) => i.table === 'audit_log');
  assert.equal(audit.rows[0].actor_email, 'zone:ISD');
  const sync = calls.inserts.find((i) => i.table === 'sync_log');
  assert.deepEqual(sync.rows.payload.zone, 'ISD');
  assert.equal(sync.rows.payload.division, undefined);
});

test('division apply keeps the division:<name> actor', async () => {
  const dbRow = refreshDbRow();
  const { sb, calls } = fakeSb(dbRow);
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'ISD-1', dbRow, sid: 'sheet-xyz',
    changes: [{ field: 'remarks', from: 'a', to: 'b' }],
  });
  const audit = calls.inserts.find((i) => i.table === 'audit_log');
  assert.equal(audit.rows[0].actor_email, 'division:Sylhet');
});

// ---------------------------------------------------------------- constants + routes (source level)

test('zone-sync covers exactly ISD and CTG; OSD keeps its own pipeline', () => {
  assert.deepEqual(ZONE_SYNC_ZONES, ['ISD', 'CTG']);
  assert.equal(isZoneSyncZone('OSD'), false);
  assert.equal(isZoneSyncZone('ISD'), true);
  assert.equal(zoneSheetId('OSD'), null);
});

test('every zone route authenticates with DIVISION_SYNC_SECRET', () => {
  const zoneRoutes = [
    'app/api/webhook/zone-sheet/route.js',
    'app/api/zones/feed/route.js',
    'app/api/zones/refresh/route.js',
    'app/api/cron/zone-response-times/route.js',
  ];
  for (const path of zoneRoutes) {
    const src = read(path);
    assert.match(src, /process\.env\.DIVISION_SYNC_SECRET/, path);
    assert.doesNotMatch(src, /process\.env\.CRON_SECRET.*Bearer \$\{secret\}/, path);
  }
  // The cron accepts CRON_SECRET as well, like the division cron.
  assert.match(read('app/api/cron/zone-response-times/route.js'), /process\.env\.CRON_SECRET/);
});

test('middleware publishes the zone Apps Script routes', () => {
  const src = read('middleware.js');
  assert.match(src, /'\/api\/webhook\/zone-sheet'/);
  assert.match(src, /'\/api\/zones\/feed'/);
  assert.match(src, /'\/api\/zones\/refresh'/);
});

test('vercel.json schedules the zone response mirror every 15 minutes', () => {
  const src = read('vercel.json');
  assert.match(src, /\/api\/cron\/zone-response-times/);
  assert.match(src, /\*\/15 \* \* \*/);
});

test('the zone cron mirrors U and AK:AM through the shared mirror modules', () => {
  const src = read('app/api/cron/zone-response-times/route.js');
  assert.match(src, /mirrorDivisionResponseTimes/);
  assert.match(src, /mirrorDivisionResponseWithin/);
  assert.match(src, /ZONE_SYNC_ZONES/);
  assert.match(src, /zoneSheetId/);
});

test('the zone webhook plans with zone identity and writes back AD:AI + changed cells', () => {
  const src = read('app/api/webhook/zone-sheet/route.js');
  assert.match(src, /planPullRow\(values, dbRow, \{ zone, dbChangedFields, changedIdx \}\)/);
  assert.match(src, /applyRowChanges\(sb, \{ zone, issueId, dbRow, changes, sid \}\)/);
  assert.match(src, /actor_email: `zone:\$\{zone\}`/);
  assert.match(src, /applyWrites\(sheetRow/);
  assert.match(src, /guardFinalResponse\(dbRow, plan\.changes\)/);
});

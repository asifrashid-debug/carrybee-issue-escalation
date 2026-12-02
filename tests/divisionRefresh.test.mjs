import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRefresh, planRefreshRows, loadRefreshPlan } from '../lib/divisionRefresh.mjs';

const DIV = 'Sylhet';
const HUBS = new Set(['Sylhet-Sadar']);

function sheetRow(over = {}) {
  const r = new Array(32).fill('');
  r[0] = 'OLD-OSD-E074322655';
  r[7] = 'Sylhet-Sadar';
  r[16] = '';
  r[21] = 'Raised'; r[25] = DIV; r[26] = 'Pending';
  r[29] = '5'; r[30] = '22-Nov-2026 11:40 PM';
  return Object.assign(r, over);
}

function dbRow(over = {}) {
  return {
    issue_id: 'OLD-OSD-E074322655', concern_hub: 'Sylhet-Sadar', row_version: 6,
    layer1_response: 'Return', layer2_response: null, layer3_response: null, final_response: null,
    ops_issue_status: 'New', remarks: null, ops_status: 'Pending', validation: null, ops_category: null,
    ...over,
  };
}

// Small thenable Supabase double. It records the real query chain and applies eq/in filters.
function fakeSb({ hubRows = [], escs = [], auditRows = [], categoryRows = [], hubError = null, escError = null, auditError = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = [];
      let inFilter = null;
      let gtFilter = null;
      const builder = {
        select() { return builder; },
        eq(col, value) { filters.push([col, value]); return builder; },
        in(col, values) { inFilter = { col, values }; return builder; },
        gt(col, value) { gtFilter = { col, value }; return builder; },
        order() { return builder; },
        limit() { return builder; },
        then(resolve, reject) {
          calls.push({ table, filters: [...filters], inFilter, gtFilter });
          const source = table === 'hub_master' ? hubRows
            : table === 'audit_log' ? auditRows
              : table === 'category_master' ? categoryRows : escs;
          let data = (source || []).filter((row) => filters.every(([col, value]) => row[col] === value));
          if (inFilter) data = data.filter((row) => inFilter.values.includes(row[inFilter.col]));
          if (gtFilter) data = data.filter((row) => Date.parse(row[gtFilter.col]) > Date.parse(gtFilter.value));
          const error = table === 'hub_master' ? hubError : table === 'audit_log' ? auditError : escError;
          return Promise.resolve({ data: error ? null : data, error }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

test('blank sheet cell with DB value is filled', () => {
  const p = planRefresh(sheetRow(), dbRow());
  assert.deepEqual(p.fill, [{ idx: 16, field: 'layer1_response', value: 'Return' }]);
  assert.deepEqual(p.differs, []);
  assert.equal(p.stamp, true);
});

test('blank DB value is never written to the sheet', () => {
  const p = planRefresh(sheetRow(), dbRow({ layer1_response: '' }));
  assert.deepEqual(p.fill, []);
  assert.equal(p.stamp, false);
});

test('sheet value different from DB is reported, not overwritten', () => {
  const p = planRefresh(sheetRow({ 16: 'Typed on sheet' }), dbRow());
  assert.deepEqual(p.fill, []);
  assert.deepEqual(p.differs, [{ field: 'layer1_response', sheet: 'Typed on sheet', db: 'Return' }]);
  assert.equal(p.stamp, false);
});

test('a row with a difference is not stamped, even if other cells are filled', () => {
  const p = planRefresh(sheetRow({ 16: 'Typed' }), dbRow({ layer2_response: 'Delivered' }));
  assert.equal(p.fill.length, 1);
  assert.equal(p.differs.length, 1);
  assert.equal(p.stamp, false);
});

test('dropdown mapping is applied before fill and comparison', () => {
  const filled = planRefresh(sheetRow({ 21: '', 26: '' }), dbRow({ ops_status: 'In progress' }));
  assert.deepEqual(filled.fill, [
    { idx: 16, field: 'layer1_response', value: 'Return' },
    { idx: 21, field: 'ops_issue_status', value: 'Raised' },
    { idx: 26, field: 'ops_status', value: 'In Progress' },
  ]);
  assert.deepEqual(filled.differs, []);
  assert.equal(filled.stamp, true);

  const same = planRefresh(sheetRow({ 16: 'Return', 21: 'Raised', 26: 'In Progress' }), dbRow({ ops_status: 'In progress' }));
  assert.deepEqual(same.fill, []);
  assert.deepEqual(same.differs, []);
});

test('planRefreshRows: only the division rows, and updates carry row version and stamp', () => {
  const dbById = new Map([
    ['OLD-OSD-E074322655', dbRow()],
    ['CB-DHAKA', dbRow({ issue_id: 'CB-DHAKA', concern_hub: 'Dhaka-X', layer1_response: 'x' })],
  ]);
  const rows = [
    { row: 2, values: sheetRow() },
    { row: 3, values: sheetRow({ 0: 'CB-DHAKA', 7: 'Dhaka-X', 25: 'Dhaka' }) },
    { row: 4, values: sheetRow({ 0: 'CB-NOPE' }) },
  ];
  const out = planRefreshRows(rows, dbById, { division: DIV, hubs: HUBS, snapshotStamp: '30-Nov-2026 06:00 PM' });
  assert.equal(out.updates.length, 1);
  assert.deepEqual(out.updates[0].cells, [{ col: 17, value: 'Return', field: 'layer1_response', expected: '' }]);
  assert.equal(out.updates[0].row_version, 6);
  assert.equal(out.updates[0].stamp, '30-Nov-2026 06:00 PM');
  assert.equal(out.updates[0].stamp_col_ad, 30);
  assert.equal(out.updates[0].stamp_col_ae, 31);
  assert.equal(out.skipped, 2);
  assert.deepEqual(out.skipped_rows, [
    { row: 3, issue_id: 'CB-DHAKA', reason: 'division_mismatch' },
    { row: 4, issue_id: 'CB-NOPE', reason: 'unknown_issue' },
  ]);
});

test('planRefreshRows returns DB response timestamps for AK:AM on every matched row', () => {
  const id = 'OLD-OSD-E074322655';
  const db = dbRow({ layer1_response_time: '2026-11-22T06:00:00Z',
    layer2_response_time: '2026-11-22T07:00:00Z', layer3_response_time: '2026-11-22T08:00:00Z' });
  const out = planRefreshRows([{ row: 2, values: sheetRow({ 16: 'Return' }) }], new Map([[id, db]]),
    { division: DIV, hubs: HUBS, snapshotStamp: 'S', derive: () => ['Pending', 'Pending', 'escalation needed'] });
  assert.deepEqual(out.derived[0].layer_times, [
    '22-Nov-2026 12:00 PM', '22-Nov-2026 01:00 PM', '22-Nov-2026 02:00 PM',
  ]);
});

test('planRefreshRows: blank Division is reported as a metadata skip, never refreshed', () => {
  const id = 'OLD-OSD-E074322655';
  const out = planRefreshRows([{ row: 2, values: sheetRow({ 25: '' }) }],
    new Map([[id, dbRow()]]), { division: DIV, hubs: HUBS, snapshotStamp: 'x' });
  assert.deepEqual(out.updates, []);
  assert.deepEqual(out.derived, []);
  assert.equal(out.skipped, 1);
  assert.deepEqual(out.skipped_rows, [{ row: 2, issue_id: id, reason: 'blank_division' }]);
});

test('planRefreshRows: a row with a difference is reported and has no stamp', () => {
  const dbById = new Map([['OLD-OSD-E074322655', dbRow({ layer2_response: 'Delivered' })]]);
  const out = planRefreshRows([{ row: 2, values: sheetRow({ 16: 'Typed' }) }], dbById,
    { division: DIV, hubs: HUBS, snapshotStamp: 'x' });
  assert.equal(out.updates.length, 1);
  assert.equal(out.updates[0].stamp, undefined);
  assert.equal(out.differs.length, 1);
  assert.equal(out.differs[0].row, 2);
});

test('loadRefreshPlan reads active OSD hubs and the requested DB rows', async () => {
  const sb = fakeSb({
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }],
    escs: [dbRow()],
  });
  const out = await loadRefreshPlan(sb, { division: DIV, rows: [{ row: 2, values: sheetRow() }] },
    { nowIso: '2026-11-30T12:00:00.000Z' });
  assert.equal(out.division, DIV);
  assert.equal(out.stamp, '30-Nov-2026 06:00 PM');
  assert.equal(out.updates.length, 1);
  assert.equal(sb.calls[0].table, 'hub_master');
  assert.deepEqual(sb.calls[0].filters, [['zone', 'OSD'], ['is_active', true], ['division', 'Sylhet']]);
  assert.equal(sb.calls[1].table, 'escalations');
  assert.deepEqual(sb.calls[1].inFilter.values, ['OLD-OSD-E074322655']);
});

test('loadRefreshPlan chunks more than 200 issue ids', async () => {
  const rows = Array.from({ length: 201 }, (_, i) => ({ row: i + 2, values: sheetRow({ 0: `ID-${i}` }) }));
  const escs = rows.map((r) => dbRow({ issue_id: r.values[0] }));
  const sb = fakeSb({
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }], escs,
  });
  await loadRefreshPlan(sb, { division: DIV, rows }, { nowIso: '2026-11-30T12:00:00.000Z' });
  const escCalls = sb.calls.filter((c) => c.table === 'escalations');
  assert.equal(escCalls.length, 2);
  assert.equal(escCalls[0].inFilter.values.length, 200);
  assert.equal(escCalls[1].inFilter.values.length, 1);
});

test('loadRefreshPlan skips every row when the division has no active OSD hubs', async () => {
  const sb = fakeSb();
  const out = await loadRefreshPlan(sb, { division: DIV, rows: [{ row: 2, values: sheetRow() }] });
  assert.deepEqual(out.updates, []);
  assert.deepEqual(out.differs, []);
  assert.equal(out.skipped, 1);
  assert.deepEqual(out.skipped_rows, [{ row: 2, issue_id: 'OLD-OSD-E074322655', reason: 'no_active_hubs' }]);
  assert.equal(sb.calls.filter((c) => c.table === 'escalations').length, 0);
});

test('loadRefreshPlan surfaces hub_master errors', async () => {
  const sb = fakeSb({ hubError: { message: 'hub down' } });
  await assert.rejects(() => loadRefreshPlan(sb, { division: DIV, rows: [] }), /hub_master: hub down/);
});

test('loadRefreshPlan surfaces escalations errors', async () => {
  const sb = fakeSb({
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }],
    escError: { message: 'db down' },
  });
  await assert.rejects(() => loadRefreshPlan(sb, { division: DIV, rows: [{ row: 2, values: sheetRow() }] }),
    /escalations: db down/);
});

test('only Q/R/S overwrite non-blank cells, and only with field-specific history', () => {
  const history = new Map([
    ['layer1_response', '2026-11-22T18:00:00Z'],
    ['layer2_response', '2026-11-22T18:01:00Z'],
    ['layer3_response', '2026-11-22T18:02:00Z'],
    ['final_response', '2026-11-22T18:03:00Z'],
    ['ops_status', '2026-11-22T18:04:00Z'],
  ]);
  const sheet = sheetRow({
    16: 'old L1', 17: 'old L2', 18: 'old L3', 19: 'division final',
    26: 'Pending',
  });
  const db = dbRow({
    layer1_response: 'new L1', layer2_response: 'new L2', layer3_response: 'new L3',
    final_response: 'db final', ops_status: 'Completed',
  });
  const p = planRefresh(sheet, db, { dbChangedFields: history });
  assert.deepEqual(p.overwrites.map((o) => o.field), ['layer1_response', 'layer2_response', 'layer3_response']);
  assert.deepEqual(p.overwrites.map((o) => [o.from, o.value]), [
    ['old L1', 'new L1'], ['old L2', 'new L2'], ['old L3', 'new L3'],
  ]);
  assert.deepEqual(p.differs, [
    { field: 'final_response', sheet: 'division final', db: 'db final' },
    { field: 'ops_status', sheet: 'Pending', db: 'Completed' },
  ]);
  assert.equal(p.stamp, false, 'protected differences keep AD/AE unchanged');
});

test('missing history, unchanged fields and blank DB values never cause an overwrite', () => {
  const sheet = sheetRow({ 16: 'division L1', 17: 'same L2', 18: 'division L3' });
  const db = dbRow({ layer1_response: 'db L1', layer2_response: 'same L2', layer3_response: '' });
  assert.deepEqual(planRefresh(sheet, db).overwrites, []);
  assert.deepEqual(planRefresh(sheet, db, { dbChangedFields: new Map() }).overwrites, []);
  const p = planRefresh(sheet, db, { dbChangedFields: new Map([
    ['layer1_response', 'x'], ['layer2_response', 'x'], ['layer3_response', 'x'],
  ]) });
  assert.deepEqual(p.overwrites.map((o) => o.field), ['layer1_response'], 'equal and blank fields stay untouched');
  assert.equal(p.fill.length, 0);
  assert.deepEqual(p.differs.map((d) => d.field), ['layer3_response'].filter((f) => db[f]));
});

test('planRefreshRows returns audit receipts and stamps only a conflict-free overwrite', () => {
  const id = 'OLD-OSD-E074322655';
  const changes = new Map([[id, new Map([['layer2_response', '2026-11-22T18:00:00Z']])]]);
  const out = planRefreshRows([{ row: 7, values: sheetRow({ 16: 'Return', 17: 'old L2' }) }],
    new Map([[id, dbRow({ layer1_response: 'Return', layer2_response: 'Delivered' })]]),
    { division: DIV, hubs: HUBS, snapshotStamp: '30-Nov-2026 06:00 PM', changesByIssue: changes });
  assert.equal(out.overwrites.length, 1);
  assert.deepEqual(out.overwrites[0], {
    row: 7, issue_id: id, field: 'layer2_response', sheet: 'old L2', db: 'Delivered',
    row_version: 6, db_changed_at: '2026-11-22T18:00:00Z',
  });
  assert.equal(out.updates[0].cells[0].overwrite, true);
  assert.equal(out.updates[0].cells[0].expected, 'old L2');
  assert.equal(out.updates[0].db_row_version, 6);
  assert.equal(out.updates[0].stamp, '30-Nov-2026 06:00 PM');
});

test('loadRefreshPlan loads post-AE field history and uses it for overwrites', async () => {
  const sb = fakeSb({
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }],
    escs: [dbRow({ layer1_response: 'Delivered' })],
    auditRows: [
      { issue_id: 'OLD-OSD-E074322655', field_name: 'layer1_response', created_at: '2026-11-22T17:41:00Z' },
      { issue_id: 'OLD-OSD-E074322655', field_name: 'layer1_response', created_at: '2026-11-22T17:42:00Z' },
    ],
  });
  const out = await loadRefreshPlan(sb, { division: DIV, rows: [{ row: 2, values: sheetRow({ 16: 'Typed' }) }] },
    { nowIso: '2026-11-30T12:00:00.000Z' });
  assert.equal(out.overwrites.length, 1, 'the change one minute after AE is eligible');
  assert.equal(out.updates[0].cells[0].overwrite, true);
  assert.equal(out.overwrites[0].db_changed_at, '2026-11-22T17:42:00Z');
  const auditCall = sb.calls.find((c) => c.table === 'audit_log');
  assert.deepEqual(auditCall.inFilter.values, ['OLD-OSD-E074322655']);
});

test('loadRefreshPlan never overwrites a non-blank layer cell without a valid AE baseline', async () => {
  const sb = fakeSb({
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }],
    escs: [dbRow({ layer1_response: 'Delivered' })],
    auditRows: [{ issue_id: 'OLD-OSD-E074322655', field_name: 'layer1_response', created_at: '2026-11-22T18:00:00Z' }],
  });
  const out = await loadRefreshPlan(sb, { division: DIV, rows: [{ row: 2, values: sheetRow({ 16: 'Typed', 30: '' }) }] });
  assert.equal(out.overwrites.length, 0);
  assert.equal(out.differs.length, 1);
  assert.equal(sb.calls.filter((c) => c.table === 'audit_log').length, 0);
});

test('loadRefreshPlan treats same-minute history as stale and audit failures as no history', async () => {
  const base = {
    hubRows: [{ hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true }],
    escs: [dbRow({ layer1_response: 'Delivered' })],
  };
  const sameMinute = await loadRefreshPlan(fakeSb({ ...base, auditRows: [
    { issue_id: 'OLD-OSD-E074322655', field_name: 'layer1_response', created_at: '2026-11-22T17:40:59Z' },
  ] }), { division: DIV, rows: [{ row: 2, values: sheetRow({ 16: 'Typed' }) }] });
  assert.equal(sameMinute.overwrites.length, 0);
  assert.equal(sameMinute.differs.length, 1);

  const failed = await loadRefreshPlan(fakeSb({ ...base, auditError: { message: 'audit down' } }),
    { division: DIV, rows: [{ row: 2, values: sheetRow({ 16: 'Typed' }) }] });
  assert.equal(failed.overwrites.length, 0);
  assert.equal(failed.differs.length, 1);
});

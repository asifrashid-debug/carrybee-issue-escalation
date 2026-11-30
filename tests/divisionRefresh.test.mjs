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
function fakeSb({ hubRows = [], escs = [], hubError = null, escError = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = [];
      let inFilter = null;
      const builder = {
        select() { return builder; },
        eq(col, value) { filters.push([col, value]); return builder; },
        in(col, values) { inFilter = { col, values }; return builder; },
        then(resolve, reject) {
          calls.push({ table, filters: [...filters], inFilter });
          let data = table === 'hub_master' ? hubRows : escs;
          data = (data || []).filter((row) => filters.every(([col, value]) => row[col] === value));
          if (table === 'escalations' && inFilter) data = data.filter((row) => inFilter.values.includes(row[inFilter.col]));
          const error = table === 'hub_master' ? hubError : escError;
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
  assert.deepEqual(out.updates[0].cells, [{ col: 17, value: 'Return' }]);
  assert.equal(out.updates[0].row_version, 6);
  assert.equal(out.updates[0].stamp, '30-Nov-2026 06:00 PM');
  assert.equal(out.updates[0].stamp_col_ad, 30);
  assert.equal(out.updates[0].stamp_col_ae, 31);
  assert.equal(out.skipped, 2);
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

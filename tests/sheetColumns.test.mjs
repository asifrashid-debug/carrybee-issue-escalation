import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLS, HEADERS, escToRow, rowRanges, colLetter, cellPlan } from '../lib/sheets.js';

// A:AM layout: Completed At AF, derived AG:AI, Import Batch AJ, response times AK:AM.
test('Completed At stays in AF and per-layer response times are AK:AM', () => {
  assert.equal(COLS.length, 39);
  assert.equal(HEADERS.length, 39);
  assert.equal(COLS[31], 'completed_at');
  assert.equal(HEADERS[31], 'Completed At');
  assert.deepEqual(COLS.slice(32, 35), ['issue_pick_check', 'issue_resolution_check', 'overall_validation']);
  assert.equal(COLS[35], 'import_batch');
  assert.deepEqual(COLS.slice(36), ['layer1_response_time', 'layer2_response_time', 'layer3_response_time']);
  assert.deepEqual(HEADERS.slice(36), ['Layer 1 Response Time', 'Layer 2 Response Time', 'Layer 3 Response Time']);
});

test('escToRow writes 39 values with DB timestamps in AK:AM', () => {
  const row = escToRow({ issue_id: 'CB-14-11-TEST', submitted_at: '2026-11-14T06:00:00Z', zone: 'ISD', channel: 'KAM', issue_details: 'x'.repeat(20), ops_status: 'Completed', completed_at: '2026-11-15T06:00:00Z', layer1_response: '', layer1_response_time: '2026-11-14T07:00:00Z', layer2_response_time: '2026-11-14T08:00:00Z', layer3_response_time: '2026-11-14T09:00:00Z' });
  assert.equal(row.length, 39);
  assert.notEqual(row[31], '');
  assert.deepEqual(row.slice(36), ['14-Nov-2026 01:00 PM', '14-Nov-2026 02:00 PM', '14-Nov-2026 03:00 PM']);
  assert.equal(escToRow({ issue_id: 'a', zone: 'ISD', channel: 'KAM', ops_status: 'Pending' })[31], '');
});

test('response timestamps use Dhaka time regardless of the server timezone', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const row = escToRow({ issue_id: 'a', layer1_response_time: '2026-11-14T07:00:00Z' });
    assert.equal(row[36], '14-Nov-2026 01:00 PM');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('rowRanges writes AK:AM but never formula-owned U or import-owned AJ', () => {
  const row = escToRow({ issue_id: 'a', layer1_response_time: '2026-11-14T07:00:00Z' });
  assert.deepEqual(rowRanges(4, row, { includeLayerTimes: true }).map((w) => w.range), ['Active!A4:T4', 'Active!V4:AI4', 'Active!AK4:AM4']);
  assert.deepEqual(rowRanges(4, row).map((w) => w.range), ['Active!A4:T4', 'Active!V4:AI4']);
});

test('colLetter maps indexes to A1 letters', () => {
  assert.equal(colLetter(0), 'A');
  assert.equal(colLetter(25), 'Z');
  assert.equal(colLetter(26), 'AA');
  assert.equal(colLetter(28), 'AC');
  assert.equal(colLetter(30), 'AE');
});

test('cellPlan writes only the changed columns plus row_version and last_synced_at', () => {
  const esc = { issue_id: 'CB-14-11-TEST', submitted_at: '2026-11-14T06:00:00Z', zone: 'ISD', channel: 'KAM', issue_details: 'x'.repeat(20), ops_status: 'Completed', remarks: 'ok', row_version: 4, layer1_response: 'hub text' };
  const plan = cellPlan(esc, ['ops_status', 'remarks']);
  const cols = plan.map(c => c.col);
  // Derived AG-AI are always refreshed with the edit (the AG-AI rules), so they are part of every plan.
  // AA = ops_status, W = remarks, AD = row_version, AE = last_synced_at.
  assert.deepEqual(cols.sort(), ['AA', 'AD', 'AE', 'AG', 'AH', 'AI', 'W'].sort());
  assert.equal(plan.find(c => c.col === 'AA').value, 'Completed');
  assert.equal(plan.find(c => c.col === 'W').value, 'ok');
  assert.equal(plan.find(c => c.col === 'AD').value, '4');
  assert.ok(!cols.includes('A'), 'Issue ID column must never be written');
  assert.ok(!cols.includes('Q'), 'hub Layer 1 must not be written by a tracker edit');
});

test('cellPlan with no changed fields still bumps row_version and refreshes AG-AI', () => {
  const plan = cellPlan({ issue_id: 'a', zone: 'ISD', channel: 'KAM', row_version: 2 }, []);
  assert.deepEqual(plan.map(c => c.field).sort(), ['issue_pick_check', 'issue_resolution_check', 'last_synced_at', 'overall_validation', 'row_version']);
});

test('cellPlan adds the DB timestamp whenever an OSD layer response changes', () => {
  const plan = cellPlan({ issue_id: 'a', zone: 'OSD', channel: 'KAM', row_version: 2,
    layer1_response: 'done', layer1_response_time: '2026-11-14T07:00:00Z' }, ['layer1_response']);
  assert.deepEqual(plan.map((c) => c.col).sort(), ['AD', 'AE', 'AG', 'AH', 'AI', 'AK', 'Q'].sort());
  assert.equal(plan.find((c) => c.col === 'AK').value, '14-Nov-2026 01:00 PM');
});

test('cellPlan adds the DB timestamp on ISD/CTG layer responses too (zone-sync point 4)', () => {
  const plan = cellPlan({ issue_id: 'a', zone: 'ISD', channel: 'KAM', row_version: 2,
    layer1_response: 'done', layer1_response_time: '2026-11-14T07:00:00Z' }, ['layer1_response', 'layer1_response_time']);
  assert.ok(plan.some((c) => c.col === 'AK'), 'ISD layer edits must push AK');
  const ctg = cellPlan({ issue_id: 'a', zone: 'CTG', channel: 'KAM', row_version: 2,
    layer2_response: 'done', layer2_response_time: '2026-11-14T07:00:00Z' }, ['layer2_response']);
  assert.ok(ctg.some((c) => c.col === 'AL'), 'CTG layer edits must push AL (auto-added from the response field)');
});

test('cellPlan still never writes AK:AM for non-hub zones', () => {
  const plan = cellPlan({ issue_id: 'a', zone: 'ROUTE_ONLY', channel: 'KAM', row_version: 2,
    layer1_response: 'done', layer1_response_time: '2026-11-14T07:00:00Z' }, ['layer1_response', 'layer1_response_time']);
  assert.equal(plan.some((c) => c.col === 'AK'), false);
});

// Column U is "Response Within" (sheet formula), not the pick time.
test('column U (index 20) is Response Within and is left to the sheet formula', () => {
  assert.equal(COLS[20], 'response_within');
  assert.equal(HEADERS[20], 'Response Within');
  const row = escToRow({ issue_id: 'CB-14-11-U', submitted_at: '2026-11-14T04:00:00Z', zone: 'ISD', channel: 'KAM', issue_details: 'x'.repeat(20), ops_status: 'Pending' });
  assert.equal(row[20], ''); // the app never writes U; the sheet formula owns it
});

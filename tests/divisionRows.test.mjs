import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_HEADERS,
  ACTIVE_WIDTH,
  DIVISIONS,
  U_INDEX,
  activeCells,
  activeWrites,
  divisionSheetEnv,
  fmtDhaka,
  hubsForDivision,
  opsCells,
  opsHelperCells,
  opsProjectionCells,
  planNewRows,
  sheetValue,
} from '../lib/divisionRows.mjs';

const sample = {
  issue_id: 'CB-22-11-N9Q4', submitted_at: '2026-11-22T04:40:00Z', email: 'a@carrybee.com',
  consignment_id: 'F1118G9HAH6', merchant_name: 'M', channel: 'KAM', zone: 'OSD',
  concern_hub: 'Sylhet-Sadar', issue_status: 'Open', issue_category: 'Delivery Delay',
  issue_sub_category: 'Urgent', issue_details: '=HYPERLINK("x")', kam_name: 'Md. Rasel',
  week: '2026-W47', priority_scale: 'P2', kam_feedback_status: 'Pending',
  layer1_response: 'L1', layer2_response: '', layer3_response: '', final_response: '',
  layer1_response_time: '2026-11-30T06:07:00Z', layer2_response_time: null, layer3_response_time: null,
  ops_issue_status: 'New', remarks: '', regional_lead: 'RL', issue_response_datetime: '2026-11-30T06:07:00Z',
  ops_status: 'Pending', validation: '', ops_category: '', row_version: 8,
  last_synced_at: '2026-11-30T10:04:00Z', completed_at: null,
};

test('8 divisions and 39 Active headers, Response Within at U', () => {
  assert.equal(DIVISIONS.length, 8);
  assert.equal(DIVISIONS.includes('Sylhet'), true);
  assert.equal(ACTIVE_HEADERS.length, 39);
  assert.equal(ACTIVE_WIDTH, 39);
  assert.equal(ACTIVE_HEADERS[U_INDEX], 'Response Within');
  assert.equal(ACTIVE_HEADERS[38], 'Layer 3 Response Time');
});

test('Dhaka time format matches the sheet', () => {
  assert.equal(fmtDhaka('2026-11-22T04:40:00Z'), '22-Nov-2026 10:40 AM');
  assert.equal(fmtDhaka('2026-11-30T12:07:00Z'), '30-Nov-2026 06:07 PM');
  assert.equal(fmtDhaka(null), '');
});

test('activeCells: 39 wide, U blank, Division set from routing, DB fields in place', () => {
  const c = activeCells(sample, 'Sylhet');
  assert.equal(c.length, 39);
  assert.equal(c[0], 'CB-22-11-N9Q4');
  assert.equal(c[1], '22-Nov-2026 10:40 AM');
  assert.equal(c[7], 'Sylhet-Sadar');
  assert.equal(c[U_INDEX], '');
  assert.equal(c[21], 'Raised');           // V ISSUE STATUS <- ops_issue_status, mapped to the sheet dropdown
  assert.equal(c[25], 'Sylhet');          // Z Division <- routing, not escalations.division
  assert.equal(c[29], '8');               // AD Row Version
  assert.equal(c[31], '');                // AF Completed At (null)
  for (let i = 32; i < 36; i++) assert.equal(c[i], ''); // AG:AJ never written
  assert.equal(c[36], '30-Nov-2026 12:07 PM'); // AK from DB
  assert.equal(c[37], '');
  assert.equal(c[38], '');
});

test('activeWrites never touch U or AG:AJ, and mirror AK:AM from the DB', () => {
  const writes = activeWrites(7, activeCells(sample, 'Sylhet'));
  assert.deepEqual(writes.map((w) => w.range), ['Active!A7:T7', 'Active!V7:AF7', 'Active!AK7:AM7']);
  assert.equal(writes[0].values[0].length, 20);
  assert.equal(writes[1].values[0].length, 11);
  assert.deepEqual(writes[2].values, [['30-Nov-2026 12:07 PM', '', '']]);
  const all = writes.flatMap((w) => w.values[0]);
  assert.equal(all.length, 34);
});

test('formula-looking text stays a value (writer uses RAW; cell is passed as-is)', () => {
  const c = activeCells(sample, 'Sylhet');
  assert.equal(c[11], '=HYPERLINK("x")');
});

test('planNewRows: appends after the last filled row, skips existing and duplicates', () => {
  const colA = [['Issue ID'], ['A-1'], [''], ['A-2'], ['']];
  const plan = planNewRows(colA, ['A-2', 'A-3', 'A-4', 'A-3', null]);
  assert.deepEqual(plan, [{ issue_id: 'A-3', row: 5 }, { issue_id: 'A-4', row: 6 }]);
});

test('planNewRows on an empty tab starts at row 2', () => {
  assert.deepEqual(planNewRows([['Issue ID']], ['X-1']), [{ issue_id: 'X-1', row: 2 }]);
});

test('hubsForDivision keeps only active OSD hubs of that division', () => {
  const hubs = [
    { hub_name: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet', is_active: true },
    { hub_name: 'Old-Hub', zone: 'OSD', division: 'Sylhet', is_active: false },
    { hub_name: 'Dhaka-X', zone: 'OSD', division: 'Dhaka', is_active: true },
    { hub_name: 'ISD-Hub', zone: 'ISD', division: 'Sylhet', is_active: true },
  ];
  assert.deepEqual([...hubsForDivision(hubs, 'Sylhet')], ['Sylhet-Sadar']);
});

test('divisionSheetEnv names the env var per division', () => {
  assert.equal(divisionSheetEnv('Sylhet'), 'SHEET_OSD_SYLHET');
  assert.equal(divisionSheetEnv('Dhaka'), 'SHEET_OSD_DHAKA');
});

test('opsCells: 12 columns A to L, raise time formatted', () => {
  const c = opsCells({ issue_id: 'OPS-1', raised_at: '2026-11-22T04:40:00Z', merchant_name: 'M', hub_name: 'Sylhet-Sadar', kam_feedback: 'ok' });
  assert.equal(c.length, 12);
  assert.equal(c[0], 'OPS-1');
  assert.equal(c[1], '22-Nov-2026 10:40 AM');
  assert.equal(c[11], 'ok');
});

test('opsProjectionCells: A:P carries Team Lead Feedback and static N:P values, never Q:R helpers', () => {
  const cells = opsProjectionCells({
    issue_id: 'OPS-1', raised_at: '2026-12-02T04:00:00Z', merchant_name: 'M', hub_name: 'Sylhet-Sadar',
    issue_status: 'Picked', picked_at: '2026-12-02T04:30:00Z', kam_feedback: 'ok', team_lead_feedback: 'lead note',
  }, '2026-12-02T06:30:00Z');
  assert.equal(cells.length, 16);
  assert.equal(cells[12], 'lead note');
  assert.deepEqual(cells.slice(13, 16), ['Responded', 'Within SLA', 'Pending']);
});

test('opsHelperCells: Q:R lifecycle timestamps remain available to the OSD mirror', () => {
  assert.deepEqual(opsHelperCells({ picked_at: '2026-11-22T04:40:00Z', closed_at: '2026-11-23T04:40:00Z' }), [
    '22-Nov-2026 10:40 AM', '23-Nov-2026 10:40 AM',
  ]);
  assert.deepEqual(opsHelperCells({}), ['', '']);
});

// ---------------------------------------------------------------- sheet dropdown values
// The division sheets enforce dropdowns. escalations.ops_issue_status says 'New', which is not on the
// sheet's V list (Raised, Picked, In Progress, Resolved, Not Resolved) - Sheets rejected the write with
// "The data you entered in the cell V3 violates the data validation rules".

test("sheetValue maps the DB's 'New' onto the sheet's 'Raised'", () => {
  assert.equal(sheetValue('ops_issue_status', 'New'), 'Raised');
});

test('sheetValue normalises the ops_status casing', () => {
  assert.equal(sheetValue('ops_status', 'In progress'), 'In Progress');
  assert.equal(sheetValue('ops_status', 'Pending'), 'Pending');
  assert.equal(sheetValue('ops_status', 'Completed'), 'Completed');
});

test('sheetValue passes through anything it does not recognise', () => {
  // A new DB value must surface as a validation error, not vanish.
  assert.equal(sheetValue('ops_issue_status', 'Something New'), 'Something New');
  assert.equal(sheetValue('ops_issue_status', 'Picked'), 'Picked');
  assert.equal(sheetValue('ops_status', 'Weird'), 'Weird');
});

test('sheetValue treats null and undefined as empty', () => {
  assert.equal(sheetValue('ops_issue_status', null), '');
  assert.equal(sheetValue('ops_issue_status', undefined), '');
  assert.equal(sheetValue('ops_issue_status', ''), '');
});

test('sheetValue ignores unmapped fields', () => {
  assert.equal(sheetValue('remarks', 'New'), 'New');
  assert.equal(sheetValue('validation', 'No proper info'), 'No proper info');
});

test('activeCells writes the mapped value into V (21) and AA (26)', () => {
  const c = activeCells({ issue_id: 'E1', ops_issue_status: 'New', ops_status: 'In progress' }, 'Sylhet');
  assert.equal(c[21], 'Raised', 'V must be on the sheet dropdown');
  assert.equal(c[26], 'In Progress');
  assert.equal(c.length, 39);
});

test('activeCells never writes U (20) or AG:AJ (32-35)', () => {
  const c = activeCells({ issue_id: 'E1', ops_issue_status: 'New' }, 'Sylhet');
  assert.equal(c[20], '');
  for (let i = 32; i < 36; i++) assert.equal(c[i], '');
  for (let i = 36; i < 39; i++) assert.equal(c[i], '');
});

test('opsCells maps its status column too', () => {
  const c = opsCells({ issue_id: 'O1', issue_status: 'New' });
  assert.equal(c[9], 'Raised');
});

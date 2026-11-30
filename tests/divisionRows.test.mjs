import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIVISIONS, ACTIVE_HEADERS, ACTIVE_WIDTH, U_INDEX, fmtDhaka, activeCells, activeWrites,
  opsCells, planNewRows, hubsForDivision, divisionSheetEnv,
} from '../lib/divisionRows.mjs';

const sample = {
  issue_id: 'CB-22-11-N9Q4', submitted_at: '2026-11-22T04:40:00Z', email: 'a@carrybee.com',
  consignment_id: 'F1118G9HAH6', merchant_name: 'M', channel: 'KAM', zone: 'OSD',
  concern_hub: 'Sylhet-Sadar', issue_status: 'Open', issue_category: 'Delivery Delay',
  issue_sub_category: 'Urgent', issue_details: '=HYPERLINK("x")', kam_name: 'Md. Rasel',
  week: '2026-W47', priority_scale: 'P2', kam_feedback_status: 'Pending',
  layer1_response: 'L1', layer2_response: '', layer3_response: '', final_response: '',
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
  assert.equal(c[21], 'New');             // V ISSUE STATUS <- ops_issue_status
  assert.equal(c[25], 'Sylhet');          // Z Division <- routing, not escalations.division
  assert.equal(c[29], '8');               // AD Row Version
  assert.equal(c[31], '');                // AF Completed At (null)
  for (let i = 32; i < 39; i++) assert.equal(c[i], ''); // AG:AM never written
});

test('activeWrites never touch U or AG:AM', () => {
  const writes = activeWrites(7, activeCells(sample, 'Sylhet'));
  assert.deepEqual(writes.map((w) => w.range), ['Active!A7:T7', 'Active!V7:AF7']);
  assert.equal(writes[0].values[0].length, 20);
  assert.equal(writes[1].values[0].length, 11);
  const all = writes.flatMap((w) => w.values[0]);
  assert.equal(all.length, 31);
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { mapActiveRow, mapOpsIssueRow, mapOperationalRow, parseSheetDate } from '../lib/osdSheetMapping.mjs';

const meta = { spreadsheet_id: 'osd-sheet-id', sheet_id: 12, row_number: 2 };

test('parses formatted OSD spreadsheet timestamps as Asia/Dhaka values', () => {
  assert.equal(parseSheetDate('22-Nov-2026 10:40 AM'), '2026-11-22T04:40:00.000Z');
  assert.equal(parseSheetDate(''), null);
  assert.equal(parseSheetDate('not a timestamp'), null);
});

test('maps Active operational columns to normalized OSD escalation fields', () => {
  const headers = ['Issue ID', 'Timestamp', 'Zone', 'Concern Hub', 'ISSUE STATUS', 'Ops Status', 'Row Version', 'Layer 1 Response (HUB Incharge)'];
  const values = ['CB-22-11-N9Q4', '22-Nov-2026 10:40 AM', 'OSD', 'Barisal-Bakerganj', 'New', 'Completed', '12', 'Delivered'];
  const row = mapActiveRow(headers, values, meta, '2026-12-01T00:00:00.000Z');
  assert.equal(row.issue_id, 'CB-22-11-N9Q4');
  assert.equal(row.submitted_at, '2026-11-22T04:40:00.000Z');
  assert.equal(row.zone, 'OSD');
  assert.equal(row.concern_hub, 'Barisal-Bakerganj');
  assert.equal(row.ops_issue_status, 'New');
  assert.equal(row.ops_status, 'Completed');
  assert.equal(row.row_version, 12);
  assert.equal(row.layer1_response, 'Delivered');
  assert.equal(row.source_row_number, 2);
  assert.deepEqual(row.raw_values, values);
});

test('maps Ops Issues headers separately and ignores helper/reference tabs', () => {
  const headers = ['Issue ID', 'Issue Raise Time', 'Consignment ID', 'HUB Name', 'Issue Status', 'KAM Feedback', 'Pick Done At (helper)'];
  const values = ['OPS-100', '01-Dec-2026 01:00 PM', 'ABC12345', 'Dhaka Hub', 'Picked', 'Resolved', '01-Dec-2026 01:20 PM'];
  const row = mapOpsIssueRow(headers, values, meta);
  assert.equal(row.issue_id, 'OPS-100');
  assert.equal(row.raised_at, '2026-12-01T07:00:00.000Z');
  assert.equal(row.picked_at, '2026-12-01T07:20:00.000Z');
  assert.equal(row.hub_name, 'Dhaka Hub');
  assert.equal(mapOperationalRow('HUB LIST', headers, values, meta), null);
  assert.equal(mapOperationalRow('Active', ['Helper'], ['x'], meta), null);
});

// Archive propagation: once an issue is archived, no sync path may keep touching it, and the
// archive delete jobs must resolve to the right spreadsheet for every target.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPullRow, IDX_DIVISION } from '../lib/divisionPull.mjs';
import { planRefreshRows } from '../lib/divisionRefresh.mjs';
import { blankTargetSheetId } from '../lib/sheetJobs.js';

const archivedRow = (over = {}) => ({
  issue_id: 'CB-06-12-TEST',
  zone: 'OSD',
  division: 'Dhaka',
  concern_hub: 'Hub A',
  is_archived: true,
  updated_at: '2026-12-06T10:00:00Z',
  row_version: 3,
  ...over,
});

test('planPullRow never applies sheet edits to an archived issue', () => {
  const sheetRow = ['CB-06-12-TEST'];
  const div = planPullRow(sheetRow, archivedRow(), { division: 'Dhaka', hubs: new Set(['Hub A']) });
  assert.equal(div.action, 'skip');
  assert.equal(div.reason, 'archived');
  assert.equal(div.changes.length, 0);

  const zone = planPullRow(sheetRow, archivedRow({ zone: 'ISD' }), { zone: 'ISD' });
  assert.equal(zone.action, 'skip');
  assert.equal(zone.reason, 'archived');

  // A live row must not be filtered out by the archived guard.
  const live = planPullRow(sheetRow, archivedRow({ is_archived: false }), { zone: 'OSD' });
  assert.notEqual(live.reason, 'archived');
});

test('planRefreshRows never refreshes an archived row (division and zone modes)', () => {
  const values = ['CB-06-12-TEST'];
  values[IDX_DIVISION] = 'Dhaka';
  const dbById = new Map([['CB-06-12-TEST', archivedRow()]]);
  const opts = { snapshotStamp: '07-Dec-2026 10:00 AM', derive: null, changesByIssue: null };

  const div = planRefreshRows([{ row: 5, values }], dbById, { division: 'Dhaka', ...opts });
  assert.equal(div.updates.length, 0);
  assert.equal(div.skipped, 1);
  assert.equal(div.skipped_rows[0].reason, 'archived');

  const zone = planRefreshRows([{ row: 9, values }], dbById, { zone: 'OSD', ...opts });
  assert.equal(zone.updates.length, 0);
  assert.equal(zone.skipped_rows[0].reason, 'archived');
});

test('blankTargetSheetId resolves every archive target to its spreadsheet', () => {
  process.env.SHEET_OSD = 'osd-sheet';
  process.env.SHEET_ISD = 'isd-sheet';
  process.env.IR_SHEET_ID = 'ir-sheet';
  process.env.SHEET_TNL = 'tnl-sheet';
  process.env.SHEET_CENTRAL_SORT = 'sort-sheet';

  assert.equal(blankTargetSheetId({ zone: 'OSD', route_hub: true }, 'hub'), 'osd-sheet');
  assert.equal(blankTargetSheetId({ zone: 'ISD', route_hub: true }, 'hub'), 'isd-sheet');
  // Never routed to the hub sheet: no hub row exists, so nothing to delete.
  assert.equal(blankTargetSheetId({ zone: 'OSD', route_hub: false }, 'hub'), null);
  assert.equal(blankTargetSheetId({ division: 'Dhaka' }, 'ir'), 'ir-sheet');
  assert.equal(blankTargetSheetId({ division: 'Dhaka' }, 'central_sort'), 'sort-sheet');
  assert.equal(blankTargetSheetId({ division: 'Dhaka' }, 'tnl'), 'tnl-sheet');
  // Division sheet ids come from SHEET_OSD_<DIVISION> (Mymensingh has a checked-in fallback).
  assert.equal(blankTargetSheetId({ division: 'Mymensingh' }, 'division'), '1p9FDmhRcftofl6b7ReprJsM2Qbq_7U2UvCyKtKCLMc8');
  assert.equal(blankTargetSheetId({ division: 'Nowhere' }, 'division'), null);
  assert.equal(blankTargetSheetId({ zone: 'OSD' }, 'unknown_target'), null);
});

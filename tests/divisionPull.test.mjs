import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtDhaka } from '../lib/divisionRows.mjs';
import { dhakaStampMinutes, isoMinutes, planPullRow, buildPatch, baselineStampData } from '../lib/divisionPull.mjs';

const HUBS = new Set(['Sylhet-Sadar']);
const DIV = 'Sylhet';

// A 32-cell sheet row (A:AF) with the given overrides by index.
function sheetRow(over = {}) {
  const r = new Array(32).fill('');
  r[0] = 'CB-22-11-N9Q4';
  r[7] = 'Sylhet-Sadar';
  r[16] = ''; r[17] = ''; r[18] = ''; r[19] = ''; r[21] = 'New'; r[22] = ''; r[25] = DIV; r[26] = 'Pending'; r[27] = ''; r[28] = '';
  r[29] = '8';
  r[30] = '30-Nov-2026 10:04 AM'; // AE: last synced to DB
  return Object.assign(r, over);
}
function dbRow(over = {}) {
  return {
    issue_id: 'CB-22-11-N9Q4', concern_hub: 'Sylhet-Sadar', row_version: 8,
    layer1_response: null, layer2_response: null, layer3_response: null, final_response: null,
    ops_issue_status: 'New', remarks: null, ops_status: 'Pending', validation: null, ops_category: null,
    updated_at: '2026-11-30T04:04:00Z', completed_at: null, issue_response_datetime: null,
    ...over,
  };
}

test('dhaka stamp round trip matches the DB writer format', () => {
  const iso = '2026-11-30T09:04:00Z'; // 3:04 PM Dhaka
  assert.equal(fmtDhaka(iso), '30-Nov-2026 03:04 PM');
  assert.equal(dhakaStampMinutes(fmtDhaka(iso)), isoMinutes(iso));
  assert.equal(dhakaStampMinutes('bad'), null);
  assert.equal(dhakaStampMinutes(''), null);
});

test('dhaka stamp accepts Date cells and the ISO strings Apps Script sends for them', () => {
  const iso = '2026-11-30T06:28:00.000Z';
  assert.equal(dhakaStampMinutes(new Date(iso)), isoMinutes(iso));
  assert.equal(dhakaStampMinutes(iso), isoMinutes(iso));
  assert.equal(dhakaStampMinutes('2026-11-30T06:28:00Z'), isoMinutes(iso));
  assert.equal(dhakaStampMinutes('not-a-date'), null);
});

test('an ISO baseline does not skip the row and a blank DB response accepts the sheet value', () => {
  const r = sheetRow({ 16: 'ok', 30: '2026-11-30T06:28:00.000Z' });
  const db = dbRow({ updated_at: '2026-11-30T06:28:37Z' });
  const p = planPullRow(r, db, { division: DIV, hubs: HUBS });
  assert.equal(p.action, 'apply');
  assert.deepEqual(p.changes, [{ field: 'layer1_response', from: '', to: 'ok' }]);
  assert.deepEqual(p.conflicts, []);

  const newer = planPullRow(r, dbRow({ updated_at: '2026-11-30T15:11:46Z' }), { division: DIV, hubs: HUBS });
  assert.deepEqual(newer.changes, [{ field: 'layer1_response', from: '', to: 'ok' }]);
  assert.deepEqual(newer.conflicts, []);
});

test('a non-empty DB value still conflicts when the DB row is newer and no field history is available', () => {
  const r = sheetRow({ 16: 'sheet response', 30: '2026-11-30T06:28:00.000Z' });
  const db = dbRow({ layer1_response: 'db response', updated_at: '2026-11-30T15:11:46Z' });
  const p = planPullRow(r, db, { division: DIV, hubs: HUBS });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.conflicts, [{ field: 'layer1_response', sheet: 'sheet response', db: 'db response' }]);
});

test('field-level history allows a response when only an unrelated DB field changed', () => {
  const r = sheetRow({ 16: 'ok', 30: '2026-11-30T06:28:00.000Z' });
  const db = dbRow({ layer1_response: 'old db response', updated_at: '2026-11-30T15:11:46Z' });
  const changed = new Map([['ops_status', '2026-11-30T15:11:46Z']]);
  const p = planPullRow(r, db, { division: DIV, hubs: HUBS, dbChangedFields: changed });
  assert.deepEqual(p.changes, [{ field: 'layer1_response', from: 'old db response', to: 'ok' }]);
  assert.deepEqual(p.conflicts, []);
});

test('field-level history keeps a same-field DB change as a conflict', () => {
  const r = sheetRow({ 16: 'sheet response', 30: '2026-11-30T06:28:00.000Z' });
  const db = dbRow({ layer1_response: 'db response', updated_at: '2026-11-30T15:11:46Z' });
  const changed = new Map([['layer1_response', '2026-11-30T15:11:46Z']]);
  const p = planPullRow(r, db, { division: DIV, hubs: HUBS, dbChangedFields: changed });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.conflicts, [{
    field: 'layer1_response', sheet: 'sheet response', db: 'db response',
    db_changed_at: '2026-11-30T15:11:46Z',
  }]);
});

test('known division dropdown values normalize to the DB vocabulary', () => {
  const r = sheetRow({ 21: 'Raised', 26: 'In Progress' });
  const db = dbRow({ ops_issue_status: 'New', ops_status: 'In progress' });
  const p = planPullRow(r, db, { division: DIV, hubs: HUBS });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.conflicts, []);
});

test('a sheet edit to an editable column becomes a change when the DB row is not newer', () => {
  const r = sheetRow({ 16: 'Checked with hub' });
  const p = planPullRow(r, dbRow(), { division: DIV, hubs: HUBS });
  assert.equal(p.action, 'apply');
  assert.deepEqual(p.changes, [{ field: 'layer1_response', from: '', to: 'Checked with hub' }]);
  assert.deepEqual(p.conflicts, []);
});

test('identical values produce no change and report whether the baseline is stale', () => {
  const current = planPullRow(sheetRow(), dbRow(), { division: DIV, hubs: HUBS });
  assert.equal(current.action, 'apply');
  assert.deepEqual(current.changes, []);
  assert.equal(current.needsBaseline, false);

  const stale = planPullRow(sheetRow(), dbRow({ updated_at: '2026-11-30T05:00:00Z' }), { division: DIV, hubs: HUBS });
  assert.deepEqual(stale.changes, []);
  assert.deepEqual(stale.conflicts, []);
  assert.equal(stale.needsBaseline, true);
});

test('baseline stamps advance AD/AE after apply, AD only after partial apply, and AE only after a clean no-op', () => {
  const stamp = '30-Nov-2026 03:04 PM';
  assert.deepEqual(baselineStampData(277, { version: 3, stamp }), [
    { range: "'Active'!AD277:AE277", values: [['3', stamp]] },
  ]);
  assert.deepEqual(baselineStampData(277, { version: 3, stamp, conflicts: 1 }), [
    { range: "'Active'!AD277", values: [['3']] },
  ]);
  assert.deepEqual(baselineStampData(277, { version: 3, stamp, applied: false }), [
    { range: "'Active'!AE277", values: [[stamp]] },
  ]);
});

test('DB changed after the last sync: a non-empty DB value is a conflict, not applied', () => {
  const r = sheetRow({ 22: 'sheet remark' });
  const p = planPullRow(r, dbRow({ remarks: 'db remark', updated_at: '2026-11-30T05:00:00Z' }), { division: DIV, hubs: HUBS });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.conflicts, [{ field: 'remarks', sheet: 'sheet remark', db: 'db remark' }]);
});

test('same minute as the last sync is not a conflict (AE has minute precision)', () => {
  const r = sheetRow({ 22: 'x' }); // AE 30-Nov-2026 10:04 AM Dhaka = 04:04Z
  const p = planPullRow(r, dbRow({ updated_at: '2026-11-30T04:04:37Z' }), { division: DIV, hubs: HUBS });
  assert.equal(p.changes.length, 1);
  assert.deepEqual(p.conflicts, []);
});

test('requester and read-only columns are never planned as changes', () => {
  const r = sheetRow({ 4: 'Changed Merchant', 12: 'Other KAM', 20: '99%', 25: DIV });
  const p = planPullRow(r, dbRow({ merchant_name: 'Old', kam_name: 'Old' }), { division: DIV, hubs: HUBS });
  assert.deepEqual(p.changes, []);
});

test('skips: wrong division, hub not in the division, unknown issue, no sync baseline', () => {
  assert.equal(planPullRow(sheetRow({ 25: 'Dhaka' }), dbRow(), { division: DIV, hubs: HUBS }).reason, 'not_division_row');
  assert.equal(planPullRow(sheetRow(), dbRow({ concern_hub: 'Dhaka-X' }), { division: DIV, hubs: HUBS }).reason, 'not_division_row');
  assert.equal(planPullRow(sheetRow(), undefined, { division: DIV, hubs: HUBS }).reason, 'unknown_issue');
  assert.equal(planPullRow(sheetRow({ 30: '' }), dbRow(), { division: DIV, hubs: HUBS }).reason, 'no_baseline');
});

test('buildPatch: version bump, completed_at, first-response stamp, blanks stored as null', () => {
  const now = '2026-11-30T10:00:00.000Z';
  const p = buildPatch(dbRow({ row_version: 8 }), [
    { field: 'layer1_response', from: '', to: 'Done' },
    { field: 'ops_status', from: 'Pending', to: 'Completed' },
    { field: 'remarks', from: 'x', to: '' },
  ], now);
  assert.equal(p.row_version, 9);
  assert.equal(p.updated_at, now);
  assert.equal(p.layer1_response, 'Done');
  assert.equal(p.remarks, null);
  assert.equal(p.completed_at, now);
  assert.equal(p.issue_response_datetime, now);
});

test('buildPatch keeps the first completion and first response times', () => {
  const now = '2026-11-30T10:00:00.000Z';
  const p = buildPatch(dbRow({ completed_at: '2026-11-29T01:00:00Z', issue_response_datetime: '2026-11-29T02:00:00Z' }), [
    { field: 'ops_status', from: 'Completed', to: 'Completed' },
    { field: 'layer2_response', from: '', to: 'more' },
  ], now);
  assert.equal(p.completed_at, '2026-11-29T01:00:00Z');
  assert.equal(p.issue_response_datetime, undefined);
});

test('ops_status moved away from Completed clears completed_at', () => {
  const p = buildPatch(dbRow({ completed_at: '2026-11-29T01:00:00Z' }), [{ field: 'ops_status', from: 'Completed', to: 'Pending' }], '2026-11-30T10:00:00.000Z');
  assert.equal(p.completed_at, null);
});

// The split conflict rule: a sheet edit that reports which cells it touched (changed) treats a response column
// (Q layer1, R layer2, S layer3, T final, AA ops_status, AB validation) as the division's own answer, so it wins
// even when the DB row is newer. The other editable columns (V ISSUE STATUS, W Remarks, AC Issue Category) keep
// newest-wins. Cells the edit did not touch are never written back. Without `changed` the old rule still applies
// to every editable column, so the polling path (/api/sync/divisions) is unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPullRow, SHEET_WINS_FIELDS } from '../lib/divisionPull.mjs';

const HUBS = new Set(['Sylhet-Sadar']);
const DIV = 'Sylhet';
const Q = 16, R = 17, S = 18, T = 19, V = 21, W = 22, AA = 26, AB = 27, AC = 28;

function sheetRow(over = {}) {
  const r = new Array(39).fill('');
  r[0] = 'OLD-OSD-E0B8816833';
  r[7] = 'Sylhet-Sadar';
  r[V] = 'New'; r[AA] = 'Pending'; r[25] = DIV;
  r[29] = '5';
  r[30] = '29-Nov-2026 03:10 PM'; // AE baseline: the sheet last saw the DB here
  return Object.assign(r, over);
}
function dbRow(over = {}) {
  return {
    issue_id: 'OLD-OSD-E0B8816833', concern_hub: 'Sylhet-Sadar', row_version: 5,
    layer1_response: 'hub answered', layer2_response: null, layer3_response: null, final_response: null,
    ops_issue_status: 'New', remarks: 'db remark', ops_status: 'Pending', validation: null, ops_category: null,
    // Newer than the AE baseline: the DB moved after the sheet last synced.
    updated_at: '2026-11-30T09:00:00Z', completed_at: null, issue_response_datetime: null,
    ...over,
  };
}

test('an edited response column wins over a newer DB value', () => {
  const p = planPullRow(sheetRow({ [Q]: 'division answer' }), dbRow(), { division: DIV, hubs: HUBS, changedIdx: [Q] });
  assert.equal(p.action, 'apply');
  assert.deepEqual(p.changes, [{ field: 'layer1_response', from: 'hub answered', to: 'division answer' }]);
  assert.deepEqual(p.conflicts, []);
});

test('Ops Status and Validation are response columns too, and win when edited', () => {
  const aa = planPullRow(sheetRow({ [AA]: 'In Progress' }), dbRow({ ops_status: 'Pending' }), { division: DIV, hubs: HUBS, changedIdx: [AA] });
  assert.deepEqual(aa.changes, [{ field: 'ops_status', from: 'Pending', to: 'In progress' }]); // dropdown normalized
  const ab = planPullRow(sheetRow({ [AB]: 'Valid' }), dbRow({ validation: 'Invalid' }), { division: DIV, hubs: HUBS, changedIdx: [AB] });
  assert.deepEqual(ab.changes, [{ field: 'validation', from: 'Invalid', to: 'Valid' }]);
  assert.deepEqual([...SHEET_WINS_FIELDS].sort(), ['final_response', 'layer1_response', 'layer2_response', 'layer3_response', 'ops_status', 'validation']);
});

test('an edited non-response column still loses to a newer DB value', () => {
  const w = planPullRow(sheetRow({ [W]: 'sheet remark' }), dbRow(), { division: DIV, hubs: HUBS, changedIdx: [W] });
  assert.deepEqual(w.changes, []);
  assert.deepEqual(w.conflicts.map((c) => c.field), ['remarks']);
  const ac = planPullRow(sheetRow({ [AC]: 'sheet category' }), dbRow({ ops_category: 'db category' }), { division: DIV, hubs: HUBS, changedIdx: [AC] });
  assert.deepEqual(ac.changes, []);
  assert.deepEqual(ac.conflicts.map((c) => c.field), ['ops_category']);
});

test('cells the edit did not touch are ignored, even when they differ from the DB', () => {
  // W and V differ, but the team lead only typed in Q.
  const p = planPullRow(sheetRow({ [Q]: 'division answer', [W]: 'stale remark', [V]: 'Raised' }), dbRow(), { division: DIV, hubs: HUBS, changedIdx: [Q] });
  assert.deepEqual(p.changes.map((c) => c.field), ['layer1_response']);
  assert.deepEqual(p.conflicts, []);
});

test('without changedIdx every editable column is compared and newest-wins applies (the polling path)', () => {
  const p = planPullRow(sheetRow({ [Q]: 'division answer', [W]: 'stale remark' }), dbRow(), { division: DIV, hubs: HUBS });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.conflicts.map((c) => c.field).sort(), ['layer1_response', 'remarks']);
});

test('a blank DB value still accepts the sheet response, edited or not', () => {
  const edited = planPullRow(sheetRow({ [T]: 'final text' }), dbRow(), { division: DIV, hubs: HUBS, changedIdx: [T] });
  assert.deepEqual(edited.changes, [{ field: 'final_response', from: '', to: 'final text' }]);
  const polled = planPullRow(sheetRow({ [T]: 'final text' }), dbRow(), { division: DIV, hubs: HUBS });
  assert.deepEqual(polled.changes, [{ field: 'final_response', from: '', to: 'final text' }]);
});

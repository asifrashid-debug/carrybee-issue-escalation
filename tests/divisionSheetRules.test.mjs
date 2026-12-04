import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardFinalResponse, responseStampValue, applyWrites, revertWrite, batchByOption } from '../lib/divisionSheetRules.mjs';
import { planRefreshRows } from '../lib/divisionRefresh.mjs';
import { derivedCells } from '../lib/derivedCells.mjs';
import { derivedCells as sheetsDerivedCells } from '../lib/sheets.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const blankRow = () => new Array(39).fill('');

// Final Response rule (mirrors OSD: lib/finalResponse.js)
test('Completed without Final Response is blocked and reverted to the stored status', () => {
  const cur = { ops_status: 'Pending', final_response: '' };
  const g = guardFinalResponse(cur, [{ field: 'ops_status', from: 'Pending', to: 'Completed' }]);
  assert.equal(g.allowed.length, 0);
  assert.equal(g.blocked.length, 1);
  assert.equal(g.blocked[0].field, 'ops_status');
  assert.equal(g.blocked[0].a1, 'AA');
  assert.equal(g.blocked[0].revertTo, 'Pending');
  assert.match(g.blocked[0].error, /Final Response is required/);
  assert.deepEqual(revertWrite(12, g.blocked[0]), { range: "'Active'!AA12", values: [['Pending']] });
});

test('Completed with Final Response text is allowed', () => {
  const cur = { ops_status: 'Pending', final_response: 'Delivered' };
  const g = guardFinalResponse(cur, [{ field: 'ops_status', from: 'Pending', to: 'Completed' }]);
  assert.equal(g.blocked.length, 0);
  assert.equal(g.allowed.length, 1);
});

test('Final Response cannot be cleared while Ops Status is Completed', () => {
  const cur = { ops_status: 'Completed', final_response: 'Delivered' };
  const g = guardFinalResponse(cur, [{ field: 'final_response', from: 'Delivered', to: '' }]);
  assert.equal(g.blocked.length, 1);
  assert.equal(g.blocked[0].a1, 'T');
  assert.equal(g.blocked[0].revertTo, 'Delivered');
});

test('Final Response and Ops Status = Completed pasted together are allowed (post-edit check)', () => {
  const cur = { ops_status: 'Pending', final_response: '' };
  const g = guardFinalResponse(cur, [
    { field: 'final_response', from: '', to: 'Delivered' },
    { field: 'ops_status', from: 'Pending', to: 'Completed' },
  ]);
  assert.equal(g.blocked.length, 0);
  assert.equal(g.allowed.length, 2);
});

test('Completed pasted with Final Response cleared in the same paste is blocked', () => {
  const cur = { ops_status: 'Pending', final_response: 'Delivered' };
  const g = guardFinalResponse(cur, [
    { field: 'final_response', from: 'Delivered', to: '' },
    { field: 'ops_status', from: 'Pending', to: 'Completed' },
  ]);
  assert.deepEqual(g.blocked.map((b) => b.field).sort(), ['final_response', 'ops_status']);
});

test('Final Response can be cleared when Ops Status is not Completed', () => {
  const cur = { ops_status: 'Pending', final_response: 'Delivered' };
  const g = guardFinalResponse(cur, [{ field: 'final_response', from: 'Delivered', to: '' }]);
  assert.equal(g.blocked.length, 0);
});

test('rows already Completed are not re-checked (existing data unaffected)', () => {
  const cur = { ops_status: 'Completed', final_response: '' };
  const g = guardFinalResponse(cur, [{ field: 'ops_status', from: 'Completed', to: 'Completed' }]);
  assert.equal(g.blocked.length, 0);
});

test('a blocked Ops Status does not stop the other fields in the same paste', () => {
  const cur = { ops_status: 'Pending', final_response: '', layer1_response: '' };
  const g = guardFinalResponse(cur, [
    { field: 'layer1_response', from: '', to: 'Return' },
    { field: 'ops_status', from: 'Pending', to: 'Completed' },
  ]);
  assert.deepEqual(g.allowed.map((c) => c.field), ['layer1_response']);
  assert.deepEqual(g.blocked.map((b) => b.field), ['ops_status']);
});

// Y: first response time, only into a blank cell
test('Y is written from the DB first-response time only when the sheet cell is blank', () => {
  const updated = { issue_response_datetime: '2026-11-30T06:00:00Z' };
  assert.equal(responseStampValue(blankRow(), updated), '30-Nov-2026 12:00 PM');
  const filled = blankRow(); filled[24] = '29-Nov-2026 09:00 AM';
  assert.equal(responseStampValue(filled, updated), null);
  assert.equal(responseStampValue(blankRow(), { issue_response_datetime: null }), null);
});

// AD:AI write plan
test('applyWrites writes Y, AD:AE and AF:AI, plus DB response times AK:AM', () => {
  const updated = { issue_response_datetime: '2026-11-30T06:00:00Z', completed_at: null,
    layer1_response_time: '2026-11-30T06:00:00Z', layer2_response_time: '2026-11-30T07:00:00Z', layer3_response_time: null };
  const derived = ['Within SLA', 'Pending', 'escalation needed'];
  const w = applyWrites(7, { sheetValues: blankRow(), updated, derived, version: 4, stamp: '30-Nov-2026 06:00 PM' });
  assert.deepEqual(w.map((x) => x.range), ["'Active'!Y7", "'Active'!AD7:AE7", "'Active'!AF7:AI7", "'Active'!AK7:AM7"]);
  assert.deepEqual(w.map((x) => x.option), ['USER_ENTERED', 'RAW', 'USER_ENTERED', 'USER_ENTERED']);
  assert.deepEqual(w[1].values, [['4', '30-Nov-2026 06:00 PM']]);
  assert.deepEqual(w[2].values, [['', 'Within SLA', 'Pending', 'escalation needed']]);
  assert.deepEqual(w[3].values, [['30-Nov-2026 12:00 PM', '30-Nov-2026 01:00 PM', '']]);
});

test('batchByOption sends one batchUpdate per valueInputOption, with the same data', () => {
  const w = applyWrites(7, { sheetValues: blankRow(),
    updated: { issue_response_datetime: '2026-11-30T06:00:00Z', completed_at: null },
    derived: ['Pending', 'Pending', 'escalation needed'], version: 1, stamp: 'S' });
  const reqs = batchByOption('SID', w);
  assert.deepEqual(reqs.map((r) => r.requestBody.valueInputOption), ['USER_ENTERED', 'RAW']);
  assert.equal(reqs[0].spreadsheetId, 'SID');
  assert.deepEqual(reqs[0].requestBody.data.map((d) => d.range), ["'Active'!Y7", "'Active'!AF7:AI7", "'Active'!AK7:AM7"]);
  assert.deepEqual(reqs[1].requestBody.data.map((d) => d.range), ["'Active'!AD7:AE7"]);
});

test('applyWrites leaves Y alone when the sheet already has a value', () => {
  const sheet = blankRow(); sheet[24] = 'typed by someone';
  const w = applyWrites(7, { sheetValues: sheet, updated: { issue_response_datetime: '2026-11-30T06:00:00Z' },
    derived: ['Pending', 'Pending', 'escalation needed'], version: 1, stamp: 's' });
  assert.deepEqual(w.map((x) => x.range), ["'Active'!AD7:AE7", "'Active'!AF7:AI7", "'Active'!AK7:AM7"]);
});

// AE is the conflict baseline: a row with unresolved conflicts keeps its old AE so it stays visibly conflicted.
test('applyWrites writes AD alone when the AE baseline must stay stale', () => {
  const w = applyWrites(7, { sheetValues: blankRow(), updated: { issue_response_datetime: null },
    derived: ['Pending', 'Pending', 'escalation needed'], version: 9, stamp: '30-Nov-2026 06:00 PM', advanceAe: false });
  assert.deepEqual(w.map((x) => x.range), ["'Active'!AD7", "'Active'!AF7:AI7", "'Active'!AK7:AM7"]);
  assert.deepEqual(w[0].values, [['9']]);
  assert.equal(w[0].option, 'RAW');
});

// Derived values: the same function OSD uses
test('derivedCells is one function, shared by the sheet and the division code', () => {
  assert.equal(sheetsDerivedCells, derivedCells);
  const e = { submitted_at: '2026-11-18T08:00:00Z', issue_response_datetime: '2026-11-18T09:00:00Z',
    completed_at: '2026-11-18T12:00:00Z', kam_feedback_status: 'Resolved', ops_status: 'Completed' };
  assert.deepEqual(derivedCells(e, 24), ['Within SLA', 'Within SLA', 'No Further Escalation']);
});

test('derivedCells: pick is Breached past 2 office hours, overall needs both Resolved and Completed', () => {
  const e = { submitted_at: '2026-11-18T04:00:00Z', issue_response_datetime: '2026-11-18T08:00:00Z',
    kam_feedback_status: 'Resolved', ops_status: 'Pending' };
  assert.deepEqual(derivedCells(e, null), ['Breached', 'Pending', 'escalation needed']);
});

// Refresh: derived output per matched row
test('planRefreshRows returns derived AG:AI and the Y stamp for matched rows', () => {
  const values = blankRow(); values[0] = 'CB-1'; values[25] = 'Sylhet';
  const db = { issue_id: 'CB-1', concern_hub: 'Sylhet-Sadar', zone: 'OSD', division: 'Sylhet',
    submitted_at: '2026-11-18T04:00:00Z', issue_response_datetime: '2026-11-18T05:00:00Z',
    layer1_response: '', kam_feedback_status: 'Pending', ops_status: 'Pending', row_version: 3 };
  const out = planRefreshRows([{ row: 5, values }], new Map([['CB-1', db]]), {
    division: 'Sylhet', hubs: new Set(['Sylhet-Sadar']), snapshotStamp: 'S', derive: (r) => derivedCells(r, null),
  });
  assert.equal(out.derived.length, 1);
  assert.equal(out.derived[0].row, 5);
  assert.equal(out.derived[0].y, '18-Nov-2026 11:00 AM');
  assert.deepEqual(out.derived[0].cells, ['Within SLA', 'Pending', 'escalation needed']);
});

test('planRefreshRows without derive returns no derived entries (existing contract unchanged)', () => {
  const out = planRefreshRows([], new Map(), { division: 'Sylhet', hubs: new Set(), snapshotStamp: 'S' });
  assert.deepEqual(out.derived, []);
});

// Webhook wiring: the route uses the rules module and no longer writes AD:AE in RAW.
test('division webhook applies the Final Response guard before the DB write', () => {
  const src = read('app/api/webhook/division-sheet/route.js');
  assert.match(src, /guardFinalResponse\(dbRow, plan\.changes\)/);
  assert.ok(src.indexOf('guardFinalResponse(') < src.indexOf('applyRowChanges('), 'guard must run before the write');
  assert.match(src, /batchByOption\(sid, writes\)/);
  assert.ok(src.indexOf('batchByOption(') > src.indexOf('applyRowChanges(') , 'stamp after DB write');
  assert.doesNotMatch(src, /AD\$\{sheetRow\}:AE\$\{sheetRow\}/);
  assert.doesNotMatch(src, /valueInputOption: 'RAW',\s*data: \[\{ range: `'Active'!AD/);
});

test('division webhook pushes the applied changes to OSD Active (pushFields), after the DB write', () => {
  const src = read('app/api/webhook/division-sheet/route.js');
  assert.match(src, /import \{ pushFields \} from '..\/..\/..\/..\/lib\/sheets'/);
  assert.match(src, /await pushFields\(res\.updated, osdFields, null, \{ timeoutMs: BACKGROUND_API_TIMEOUT_MS \}\)/);
  assert.ok(src.indexOf('applyRowChanges(') < src.indexOf('pushFields(res.updated'), 'OSD push must follow the DB write');
  assert.ok(src.indexOf('pushFields(res.updated') < src.indexOf('batchByOption(sid, writes)'), 'OSD push before the division stamp');
  assert.match(src, /osd_sync_error/);
  assert.match(src, /issue_response_datetime'\)/, 'first response time crosses to OSD Y');
});

// Merged with main's field-level conflict rule: AE is the baseline, so it must not advance on a conflicted row.
test('division webhook keeps the AE baseline stale while a row has unresolved conflicts', () => {
  const src = read('app/api/webhook/division-sheet/route.js');
  assert.match(src, /advanceAe: plan\.conflicts\.length === 0/);
  assert.doesNotMatch(src, /stampData/, 'the AD/AE stamp is built by applyWrites, not inline in the route');
  assert.match(src, /loadIssueFieldChanges\(/);
  // Both conflict inputs must reach the planner: the audit history (field-level newest-wins) and the
  // indexes the sheet edit touched (split rule: an edited response column wins over a newer DB value).
  assert.match(src, /planPullRow\(values, dbRow, \{ division, hubs, dbChangedFields, changedIdx \}\)/);
  assert.match(src, /Array\.isArray\(body\.changed\)/, 'the touched columns come from the Apps Script trigger');
});

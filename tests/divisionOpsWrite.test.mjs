import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planOpsEdit, opsCellsFor, opsDbPatch, opsRevertWrites,
  OPS_TAB, OPS_WIDTH, OPS_EDIT_COLS, OPS_EDIT_FIELDS, IDX_OPS_ISSUE_ID,
} from '../lib/divisionOpsWrite.mjs';
import { KAM_FEEDBACK_MAX } from '../lib/opsIssues.mjs';
import { STATUSES, VALIDATIONS } from '../lib/opsLifecycle.mjs';

const ISSUE = 'CB-30-11-9RAN';

// A 13-cell Ops Issues row (A:M) with the given overrides by index.
function row(over = {}) {
  const r = new Array(OPS_WIDTH).fill('');
  r[0] = ISSUE;
  r[7] = 'Moulvibazar-Kulaura';
  r[8] = 'Md. Rasel';
  r[9] = 'In Progress';   // J Issue Status
  r[10] = '';             // K Validation
  r[11] = 'talked to the merchant'; // L KAM Feedback
  r[12] = '';             // M Team Lead Feedback
  return Object.assign(r, over);
}
function db(over = {}) {
  return {
    issue_id: ISSUE, issue_status: 'In Progress', validation: null,
    kam_feedback: 'talked to the merchant', team_lead_feedback: null,
    ...over,
  };
}
const only = (field) => [OPS_EDIT_FIELDS.find((f) => f.field === field).idx];

test('layout constants match the Ops Issues tab', () => {
  assert.equal(OPS_TAB, 'Ops Issues');
  assert.equal(OPS_WIDTH, 13);
  assert.deepEqual(OPS_EDIT_COLS, [10, 11, 12, 13]); // 1-based J, K, L, M
  assert.equal(IDX_OPS_ISSUE_ID, 0);
  assert.deepEqual(OPS_EDIT_FIELDS.map((f) => [f.a1, f.field]), [
    ['J', 'issue_status'], ['K', 'validation'], ['L', 'kam_feedback'], ['M', 'team_lead_feedback'],
  ]);
});

test('an edited J writes the new Issue Status', () => {
  const p = planOpsEdit(row({ 9: 'Resolved' }), db(), { changed: only('issue_status') });
  assert.deepEqual(p.changes, [{ field: 'issue_status', a1: 'J', from: 'In Progress', to: 'Resolved' }]);
  assert.deepEqual(p.blocked, []);
});

test('an edited K writes the Validation', () => {
  const p = planOpsEdit(row({ 10: 'Valid' }), db(), { changed: only('validation') });
  assert.deepEqual(p.changes, [{ field: 'validation', a1: 'K', from: null, to: 'Valid' }]);
});

test('an edited L writes KAM Feedback and an edited M writes Team Lead Feedback', () => {
  const l = planOpsEdit(row({ 11: 'new kam text' }), db(), { changed: only('kam_feedback') });
  assert.deepEqual(l.changes, [{ field: 'kam_feedback', a1: 'L', from: 'talked to the merchant', to: 'new kam text' }]);
  const m = planOpsEdit(row({ 12: 'team lead checked it' }), db(), { changed: only('team_lead_feedback') });
  assert.deepEqual(m.changes, [{ field: 'team_lead_feedback', a1: 'M', from: null, to: 'team lead checked it' }]);
});

test('a paste across several editable columns writes all of them', () => {
  const p = planOpsEdit(row({ 9: 'Resolved', 10: 'Valid', 12: 'closed by TL' }), db(), { changed: [9, 10, 12] });
  assert.deepEqual(p.changes.map((c) => c.field), ['issue_status', 'validation', 'team_lead_feedback']);
  assert.deepEqual(p.blocked, []);
});

test('a column the edit did not touch is never written back', () => {
  // L differs from the DB, but the team lead only edited M.
  const p = planOpsEdit(row({ 11: 'someone else typed this', 12: 'TL note' }), db(), { changed: only('team_lead_feedback') });
  assert.deepEqual(p.changes.map((c) => c.field), ['team_lead_feedback']);
});

test('read-only columns are never editable, whatever changed says', () => {
  const p = planOpsEdit(row({ 4: 'hacked category', 8: 'hacked kam' }), db(), { changed: [4, 8, 0, 1] });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.blocked, []);
});

test('changed: null compares every editable column (older scripts that do not send it)', () => {
  const p = planOpsEdit(row({ 9: 'Picked', 12: 'TL note' }), db(), { changed: null });
  assert.deepEqual(p.changes.map((c) => c.field), ['issue_status', 'team_lead_feedback']);
});

test('a value that already matches the DB is not a change', () => {
  const p = planOpsEdit(row(), db(), { changed: [9, 10, 11, 12] });
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.blocked, []);
});

test('cell text is trimmed, so padding is not a change and stored text has no spaces', () => {
  const same = planOpsEdit(row({ 9: '  In Progress  ' }), db(), { changed: only('issue_status') });
  assert.deepEqual(same.changes, []);
  const p = planOpsEdit(row({ 12: '  TL note  ' }), db(), { changed: only('team_lead_feedback') });
  assert.equal(p.changes[0].to, 'TL note');
});

test('a status outside the lifecycle vocabulary is blocked and reverted to the stored value', () => {
  const p = planOpsEdit(row({ 9: 'Done' }), db(), { changed: only('issue_status') });
  assert.deepEqual(p.changes, []);
  assert.equal(p.blocked.length, 1);
  assert.equal(p.blocked[0].field, 'issue_status');
  assert.equal(p.blocked[0].a1, 'J');
  assert.equal(p.blocked[0].revertTo, 'In Progress');
  assert.match(p.blocked[0].error, new RegExp(STATUSES.join('|')));
});

test('a validation outside the vocabulary is blocked', () => {
  const p = planOpsEdit(row({ 10: 'Maybe' }), db(), { changed: only('validation') });
  assert.deepEqual(p.changes, []);
  assert.equal(p.blocked[0].field, 'validation');
  assert.match(p.blocked[0].error, new RegExp(VALIDATIONS[0]));
});

test('clearing J or K is blocked: a row always keeps its status and validation', () => {
  const j = planOpsEdit(row({ 9: '' }), db(), { changed: only('issue_status') });
  assert.equal(j.blocked[0].error, 'Issue Status cannot be cleared');
  assert.equal(j.blocked[0].revertTo, 'In Progress');
  const k = planOpsEdit(row({ 10: '' }), db({ validation: 'Valid' }), { changed: only('validation') });
  assert.equal(k.blocked[0].error, 'Validation cannot be cleared');
});

test('clearing L or M is allowed and stored as null', () => {
  const l = planOpsEdit(row({ 11: '' }), db(), { changed: only('kam_feedback') });
  assert.deepEqual(l.changes, [{ field: 'kam_feedback', a1: 'L', from: 'talked to the merchant', to: null }]);
  const m = planOpsEdit(row({ 12: '' }), db({ team_lead_feedback: 'old note' }), { changed: only('team_lead_feedback') });
  assert.deepEqual(m.changes, [{ field: 'team_lead_feedback', a1: 'M', from: 'old note', to: null }]);
});

test('feedback over the length limit is blocked', () => {
  const p = planOpsEdit(row({ 12: 'x'.repeat(KAM_FEEDBACK_MAX + 1) }), db(), { changed: only('team_lead_feedback') });
  assert.deepEqual(p.changes, []);
  assert.match(p.blocked[0].error, new RegExp(`${KAM_FEEDBACK_MAX} characters`));
  const ok = planOpsEdit(row({ 12: 'x'.repeat(KAM_FEEDBACK_MAX) }), db(), { changed: only('team_lead_feedback') });
  assert.equal(ok.changes.length, 1);
});

test('accepted and rejected cells in one edit are reported separately', () => {
  const p = planOpsEdit(row({ 9: 'Nope', 12: 'TL note' }), db(), { changed: [9, 12] });
  assert.deepEqual(p.changes.map((c) => c.field), ['team_lead_feedback']);
  assert.deepEqual(p.blocked.map((b) => b.field), ['issue_status']);
});

test('opsCellsFor and opsDbPatch turn a plan into a sheet write and a DB patch', () => {
  const { changes } = planOpsEdit(row({ 9: 'Resolved', 11: '' }), db(), { changed: [9, 11] });
  assert.deepEqual(opsCellsFor(changes), { J: 'Resolved', L: '' });
  assert.deepEqual(opsDbPatch(changes), { issue_status: 'Resolved', kam_feedback: null });
  assert.deepEqual(opsCellsFor([]), {});
  assert.deepEqual(opsDbPatch([]), {});
});

test('opsRevertWrites addresses the Ops Issues tab cells of the blocked columns', () => {
  const { blocked } = planOpsEdit(row({ 9: 'Done', 10: 'Maybe' }), db(), { changed: [9, 10] });
  assert.deepEqual(opsRevertWrites(7, blocked), [
    { range: "'Ops Issues'!J7", values: [['In Progress']] },
    { range: "'Ops Issues'!K7", values: [['']] },
  ]);
  assert.deepEqual(opsRevertWrites(7, []), []);
});

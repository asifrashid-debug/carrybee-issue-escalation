// Seeing an issue does not allow changing it. The edit route checks each field group's rule,
// and re-escalation needs the same visibility as the tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { editFieldsBlock, changesFields, OPS_EDIT_FIELDS } from '../lib/roles.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const admin = { email: 'admin@x', role: 'admin' };
const kam = { email: 'anik@x', role: 'requester', teams: ['KAM'] };
const otherKam = { email: 'jaber@x', role: 'requester', teams: ['KAM'] };
const lead = { email: 'akash@x', role: 'team_lead', teams: ['KAM'] };
const cmMember = { email: 'tanzim@x', role: 'cm_member', teams: ['CM'] };
const cmLead = { email: 'asif@x', role: 'cm_lead', teams: ['CM'] };
const mxRaiser = { email: 'mafi@x', role: 'mx', teams: ['IB'] };

const kamIssue = { issue_id: 'A', email: 'anik@x', channel: 'KAM', issue_pick_time: null, issue_details: 'old', issue_status: 'Open', remarks: null };
const pickedKamIssue = { ...kamIssue, issue_id: 'B', issue_pick_time: '2026-12-09T05:00:00Z' };
const mxIssue = { issue_id: 'C', email: 'mafi@x', channel: 'MX', ops_status: 'Pending', remarks: null };

test('no change means no block (same value, or only feedback / metadata fields)', () => {
  assert.equal(editFieldsBlock(otherKam, kamIssue, null, { issue_details: 'old' }), null);
  assert.equal(editFieldsBlock(otherKam, kamIssue, null, { kam_feedback_status: 'Resolved', actor_email: 'jaber@x', source: 'tracker' }), null);
  assert.equal(changesFields({ remarks: undefined }, kamIssue, OPS_EDIT_FIELDS), false);
});

test('ops fields: CM on MX-raised issues and admin only', () => {
  const body = { ops_status: 'In Progress', remarks: 'checking' };
  assert.equal(editFieldsBlock(cmMember, mxIssue, mxRaiser, body), null);
  assert.equal(editFieldsBlock(cmLead, mxIssue, mxRaiser, body), null);
  assert.equal(editFieldsBlock(admin, kamIssue, kam, body), null);
  assert.equal(editFieldsBlock(cmMember, kamIssue, kam, body)?.status, 403, 'CM on a KAM-raised issue');
  assert.equal(editFieldsBlock(kam, kamIssue, kam, body)?.status, 403, 'raiser cannot change ops fields');
  assert.equal(editFieldsBlock(lead, kamIssue, kam, body)?.status, 403, 'team lead cannot change ops fields');
  assert.equal(editFieldsBlock(lead, kamIssue, kam, { ops_issue_status: 'Picked' })?.status, 403);
});

test('issue details: the raiser before pick, and admin', () => {
  const body = { issue_details: 'new text' };
  assert.equal(editFieldsBlock(kam, kamIssue, null, body), null);
  assert.equal(editFieldsBlock(admin, pickedKamIssue, null, body), null);
  assert.equal(editFieldsBlock(kam, pickedKamIssue, null, body)?.status, 403, 'after pick');
  assert.equal(editFieldsBlock(otherKam, kamIssue, null, body)?.status, 403, 'someone else');
  assert.equal(editFieldsBlock(lead, kamIssue, null, body)?.status, 403, 'team lead');
  assert.equal(editFieldsBlock(cmLead, kamIssue, null, { issue_category: 'Other' })?.status, 403);
});

test('issue status: the raiser and admin', () => {
  const body = { issue_status: 'Closed' };
  assert.equal(editFieldsBlock(kam, pickedKamIssue, null, body), null);
  assert.equal(editFieldsBlock(admin, kamIssue, null, body), null);
  assert.equal(editFieldsBlock(otherKam, kamIssue, null, body)?.status, 403);
  assert.equal(editFieldsBlock(cmMember, mxIssue, mxRaiser, body)?.status, 403);
});

test('edit route runs the field check before any write', () => {
  const src = read('app/api/escalations/[id]/route.js');
  const check = src.indexOf('editFieldsBlock(session, cur, opsRequester, body)');
  assert.ok(check > 0, 'edit route calls editFieldsBlock');
  assert.ok(check < src.indexOf(".from('escalations').update(patch)"), 'check comes before the update');
  assert.ok(check < src.indexOf("pickBlock(session, cur)"), 'check comes before the pick stamp');
});

test('re-escalate requires the same visibility as the tracker', () => {
  const src = read('app/api/escalations/[id]/reescalate/route.js');
  const check = src.indexOf('isVisible(await loadScope(sb, session), parent)');
  assert.ok(check > 0, 're-escalate checks visibility');
  assert.ok(check < src.indexOf('.insert(newRow)'), 'check comes before the new issue is created');
});

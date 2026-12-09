import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTrackerRules, buildTrackerRuleSummary, ruleAttentionRows, RATE_KEYS } from '../lib/analyticsRules.js';
import { isResolutionComplete } from '../lib/categorySla.js';
import { businessPickAt, isKamFeedbackBreach } from '../lib/analyticsRules.js';

const NOW = new Date('2026-06-15T12:00:00Z');
const at = (iso) => new Date(iso);

function evaluate(over = {}, now = NOW) {
  return evaluateTrackerRules({
    issue_id: 'I-1', issue_status: 'Raised', submitted_at: '2026-06-15T10:00:00Z',
    cm_assigned: false, zone: 'Dhaka', issue_category: 'Service', issue_subcategory: null,
    business_pick_time: null, issue_pick_time: '2026-06-15T09:00:00Z', issue_response_datetime: null,
    category_sla_days: 3, pick_due_at: null, feedback_due_at: null, feedback_given_at: null,
    followup_level: 0, followups: [], ...over,
  }, { now, categorySlaDays: 3 });
}

test('Tracker rule rates decide on met, late and overdue only', () => {
  const s = buildTrackerRuleSummary([
    evaluate({ submitted_at: '2026-06-15T09:00:00Z' }),
    evaluate({ submitted_at: '2026-06-15T09:00:00Z', issue_response_datetime: '2026-06-15T10:00:00Z' }),
    evaluate({ submitted_at: '2026-06-15T09:00:00Z', issue_response_datetime: '2026-06-15T12:00:00Z' }),
  ]);
  assert.deepEqual(Object.fromEntries(RATE_KEYS.map((k) => [k, s.firstComment[k]])), { total: 3, met: 1, late: 1, overdue: 1, pending: 0, not_applicable: 0, unknown: 0, closed_without_comment: 0 });
  assert.equal(s.firstComment.onTimePct, 33.3);
});

test('KAM SLA breach: feedback pending past its window, or given after it', () => {
  const raised = '2026-06-13T10:00:00Z';
  const due = '2026-06-14T10:00:00Z';
  // still Pending 26 h after the window ended (2 justifications used, so no grace phase)
  assert.equal(isKamFeedbackBreach(evaluate({ submitted_at: raised, kam_feedback_status: 'Pending', feedback_due_at: due, feedback_justifications: 2 })), true);
  // given late
  assert.equal(isKamFeedbackBreach(evaluate({ submitted_at: raised, kam_feedback_status: 'Resolved', feedback_due_at: due, feedback_given_at: '2026-06-14T12:00:00Z' })), true);
  // given on time
  assert.equal(isKamFeedbackBreach(evaluate({ submitted_at: raised, kam_feedback_status: 'Resolved', feedback_due_at: due, feedback_given_at: '2026-06-14T09:00:00Z' })), false);
  // still inside the window
  assert.equal(isKamFeedbackBreach(evaluate({ kam_feedback_status: 'Pending', feedback_due_at: '2026-06-16T10:00:00Z' })), false);
  // no feedback recorded at all
  assert.equal(isKamFeedbackBreach(evaluate({ kam_feedback_status: null })), false);
});

test('pending and unknown do not manufacture 100% compliance', () => {
  const s = buildTrackerRuleSummary([evaluate({ submitted_at: null }), evaluate()]);
  assert.equal(s.firstComment.unknown, 1);
  assert.equal(s.firstComment.pending, 1);
  assert.equal(s.firstComment.onTimePct, null);
});

test('non-CM issues infer business pick at raise and CM needs a real stamp', () => {
  assert.equal(evaluate().businessPick.bucket, 'met');
  const cm = evaluate({ cm_assigned: true, submitted_at: '2026-06-15T06:00:00Z' });
  assert.equal(cm.businessPick.bucket, 'overdue');
  assert.notEqual(cm.businessPick.bucket, 'met');
});

test('closed rows without a first comment are separated from overdue', () => {
  const r = evaluate({ issue_status: 'Closed', completed_at: '2026-06-15T11:00:00Z' });
  assert.equal(r.firstComment.bucket, 'closed_without_comment');
  assert.equal(r.resolution.bucket, 'met');
});

test('completion recognizes every canonical closed state', () => {
  const base = { issue_status: 'Closed' };
  for (const row of [base, { ...base, issue_status: 'Raised', ops_issue_status: 'Resolved' }, { ...base, issue_status: 'Raised', ops_status: 'Completed' }, { ...base, issue_status: 'Raised', completed_at: '2026-06-15T11:00:00Z' }]) {
    assert.equal(isResolutionComplete(row), true);
  }
  assert.equal(isResolutionComplete({ issue_status: 'Raised', ops_status: 'Pending' }), false);
});

test('businessPickAt is the shared inference used by cards and analytics', () => {
  assert.equal(businessPickAt({ cm_assigned: false, submitted_at: '2026-06-15T10:00:00Z' }), Date.parse('2026-06-15T10:00:00Z'));
  assert.equal(businessPickAt({ cm_assigned: true, submitted_at: '2026-06-15T10:00:00Z' }), null);
  assert.equal(businessPickAt({ submitted_at: '2026-06-15T10:00:00Z' }), null, 'legacy rows with an unknown CM flag are not auto-picked');
});

test('current overdue attention computes actual hours and all rule reasons', () => {
  const rows = ruleAttentionRows([{ issue: { issue_id: 'I-1', zone: 'Dhaka' }, evaluation: evaluate({ submitted_at: '2026-06-15T00:00:00Z', cm_assigned: true }) }], { now: NOW });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].reasons.includes('First comment overdue'));
  assert.ok(rows[0].reasons.includes('Business pick overdue'));
  assert.ok(rows[0].overdueH > 8);
});

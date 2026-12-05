import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  initials, spanText, sla, pickLine, fbText, hubText, PRI_PILL,
  SLA_OPS_LABEL, SLA_KAM_LABEL,
  opsResponseSla, kamFeedbackSla, slaBreaches, slaBreachTags,
  feedbackOutcome, feedbackTag, feedbackFactTone, cardStatus, trackerCardNext,
} from '../lib/trackerCard.mjs';

const NOW = new Date('2026-11-28T06:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();

test('initials use at most two letters and never a full name', () => {
  assert.equal(initials('asif.rashid@carrybee.com'), 'AR');
  assert.equal(initials(''), '?');
  assert.equal(initials(null), '?');
});

test('spanText: hours below a day, days and hours above', () => {
  assert.equal(spanText(5.4), '5h');
  assert.equal(spanText(-3), '0h');
  assert.equal(spanText(50), '2d 2h');
});

test('sla: no comment after 2h is a breach; comment within the limit is on track', () => {
  assert.deepEqual(sla({ submitted_at: hoursAgo(3) }, NOW).state, 'br');
  const ok = sla({ submitted_at: hoursAgo(1), issue_response_datetime: hoursAgo(0.5), business_pick_time: hoursAgo(0.8), resolution_days: 3 }, NOW);
  assert.equal(ok.state, 'ok');
  assert.match(ok.text, /^Resolve in /);
});

test('sla: resolved ops issue shows Resolved', () => {
  assert.deepEqual(sla({ submitted_at: hoursAgo(100), ops_issue_status: 'Resolved' }, NOW), { state: 'ok', text: 'Resolved' });
});

test('sla: a breached resolution is flagged', () => {
  const r = sla({ submitted_at: hoursAgo(100), issue_response_datetime: hoursAgo(99), business_pick_time: hoursAgo(98), resolution_days: 3, resolution_breach: true }, NOW);
  assert.equal(r.state, 'br');
  assert.match(r.text, /^Resolution overdue/);
});

test('pickLine: only for CM-assigned issues', () => {
  assert.equal(pickLine({ cm_assigned: false }, NOW), null);
  assert.deepEqual(pickLine({ cm_assigned: true, business_pick_time: 'x', pick_missed: false }, NOW), { cls: 'sla-ok', text: 'Picked on time' });
  assert.equal(pickLine({ cm_assigned: true, pick_due_at: new Date(NOW.getTime() + 10 * 60e3).toISOString() }, NOW).text, 'Pick due in 10 min');
});

test('fbText: uses the feedback phase from the API', () => {
  assert.equal(fbText({ feedback_phase: 'escalated' }, NOW).text, 'Feedback failure · Team Lead');
  assert.equal(fbText({ kam_feedback_status: 'Resolved' }, NOW).text, 'Closed · KAM feedback Resolved');
  assert.equal(fbText({ kam_feedback_status: 'Pending' }, NOW).text, 'Feedback: Pending');
});

test('hubText: first layer response, shortened to 90 characters', () => {
  assert.equal(hubText({ layer2_response: '  ok  ' }), 'ok');
  assert.equal(hubText({}), '');
  assert.equal(hubText({ layer1_response: 'x'.repeat(120) }).length, 90);
});

test('priority pills match the main tracker', () => {
  assert.deepEqual(PRI_PILL, { P1: 'p-urg', P2: 'p-crit', P3: 'p-reg', P4: 'p-res' });
});


test('Ops response SLA: no response breaches after 2h and keeps the exact ops label', () => {
  const open = { submitted_at: hoursAgo(3) };
  const breach = opsResponseSla(open, NOW);
  assert.equal(breach.breached, true);
  assert.equal(breach.label, SLA_OPS_LABEL);
  assert.match(breach.text, /Layer 1 response overdue/);
  assert.equal(opsResponseSla({ submitted_at: hoursAgo(1) }, NOW).breached, false);
});

test('Ops response SLA follows the layer chain', () => {
  // Layer 1 responded: later layers are not separate overdue requirements.
  assert.equal(opsResponseSla({ submitted_at: hoursAgo(8), layer1_response: 'done' }, NOW).breached, false);
  // Layer 2 cannot clear a missing Layer 1 response.
  const l2 = opsResponseSla({ submitted_at: hoursAgo(5), layer1_response: '', layer2_response: 'cluster replied' }, NOW);
  assert.equal(l2.breached, true);
  assert.deepEqual(l2.lateLayers, ['Layer 1']);
  // All layers blank: every elapsed layer is late.
  const all = opsResponseSla({ submitted_at: hoursAgo(7) }, NOW);
  assert.deepEqual(all.lateLayers, ['Layer 1', 'Layer 2', 'Layer 3']);
  // Legacy rows with the mirrored response timestamp are answered.
  assert.equal(opsResponseSla({ submitted_at: hoursAgo(7), issue_response_datetime: hoursAgo(6) }, NOW).breached, false);
});

test('KAM feedback SLA: pending feedback past its allocated time is a KAM breach', () => {
  const overdue = kamFeedbackSla({ submitted_at: hoursAgo(30), kam_feedback_status: 'Pending', feedback_due_at: hoursAgo(6), feedback_justifications: 0 }, NOW);
  assert.equal(overdue.breached, true);
  assert.equal(overdue.label, SLA_KAM_LABEL);
  assert.equal(overdue.phase, 'justification_due');
  const escalated = kamFeedbackSla({ submitted_at: hoursAgo(80), kam_feedback_status: 'Pending', feedback_due_at: hoursAgo(2), feedback_justifications: 2 }, NOW);
  assert.equal(escalated.breached, true);
  assert.equal(escalated.phase, 'escalated');
  assert.equal(kamFeedbackSla({ submitted_at: hoursAgo(2), kam_feedback_status: 'Pending', feedback_due_at: hoursAgo(-20) }, NOW).breached, false);
  assert.equal(kamFeedbackSla({ submitted_at: hoursAgo(50), kam_feedback_status: 'Not Resolved', feedback_due_at: hoursAgo(26) }, NOW).breached, false);
});

test('cardStatus and tags expose SLA Breached (ops) and SLA Breached (KAM) together', () => {
  const both = { submitted_at: hoursAgo(8), kam_feedback_status: 'Pending', feedback_due_at: hoursAgo(2), feedback_justifications: 0 };
  const s = sla(both, NOW);
  const status = cardStatus(both, s, NOW);
  assert.equal(status.label, SLA_OPS_LABEL);
  const tags = slaBreachTags(both, status, NOW);
  assert.ok(tags.some((tag) => tag.label === SLA_KAM_LABEL));
  assert.deepEqual(slaBreaches(both, NOW).any, true);
  assert.equal(cardStatus({ ...both, layer1_response: 'responded' }, sla({ ...both, layer1_response: 'responded' }, NOW), NOW).label, SLA_KAM_LABEL);
});

test('KAM Not Resolved and Improper Remarks are visible on the card', () => {
  for (const outcome of ['Not Resolved', 'Improper Remarks']) {
    const e = { submitted_at: hoursAgo(2), kam_feedback_status: outcome, feedback_phase: 'provided', issue_response_datetime: hoursAgo(1), business_pick_time: hoursAgo(1) };
    const display = feedbackOutcome(e);
    assert.equal(display.status, outcome);
    assert.equal(feedbackTag(e).label, `KAM: ${outcome}`);
    assert.equal(fbText(e, NOW).text, `Feedback: ${outcome}`);
    const next = trackerCardNext(e, sla(e, NOW), pickLine(e, NOW), fbText(e, NOW), NOW);
    assert.equal(next.title, `KAM: ${outcome}`);
    assert.notEqual(feedbackFactTone(e), 'sla-ok');
  }
});

test('KAM Resolved keeps its existing closed card state', () => {
  const e = { submitted_at: hoursAgo(5), kam_feedback_status: 'Resolved', feedback_phase: 'provided', issue_status: 'Closed', issue_response_datetime: hoursAgo(4), business_pick_time: hoursAgo(4) };
  assert.equal(feedbackTag(e).label, 'Closed from KAM');
  assert.equal(cardStatus(e, sla(e, NOW), NOW).label, 'Resolved');
  assert.equal(trackerCardNext(e, sla(e, NOW), pickLine(e, NOW), fbText(e, NOW), NOW).title, 'Issue resolved');
});

test('Auto Resolved (HUB No Response) and Not executed as requested are visible on the card', () => {
  const auto = {
    submitted_at: hoursAgo(5), kam_feedback_status: 'Auto Resolved (HUB No Response)',
    feedback_phase: 'provided', issue_status: 'Closed', issue_response_datetime: hoursAgo(4), business_pick_time: hoursAgo(4),
  };
  assert.equal(feedbackOutcome(auto).status, 'Auto Resolved (HUB No Response)');
  assert.equal(feedbackTag(auto).label, 'Auto Resolved (HUB No Response)');
  assert.match(fbText(auto, NOW).text, /Auto Resolved \(HUB No Response\)/);
  assert.equal(feedbackFactTone(auto), 'sla-ok');
  assert.equal(cardStatus(auto, sla(auto, NOW), NOW).label, 'Auto Resolved (HUB No Response)');
  assert.match(trackerCardNext(auto, sla(auto, NOW), pickLine(auto, NOW), fbText(auto, NOW), NOW).title, /Auto Resolved/);

  const notExecuted = {
    submitted_at: hoursAgo(2), kam_feedback_status: 'Not executed as requested',
    feedback_phase: 'provided', issue_response_datetime: hoursAgo(1), business_pick_time: hoursAgo(1),
  };
  assert.equal(feedbackOutcome(notExecuted).status, 'Not executed as requested');
  assert.equal(feedbackTag(notExecuted).label, 'KAM: Not executed as requested');
  assert.match(fbText(notExecuted, NOW).text, /Not executed as requested/);
  assert.equal(feedbackFactTone(notExecuted), 'sla-bad');
  assert.equal(cardStatus(notExecuted, sla(notExecuted, NOW), NOW).label, 'Not executed as requested');
  assert.match(trackerCardNext(notExecuted, sla(notExecuted, NOW), pickLine(notExecuted, NOW), fbText(notExecuted, NOW), NOW).title, /Not executed as requested/);
});

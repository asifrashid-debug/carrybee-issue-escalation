// One rulebook for every Tracker analytics surface.
//
// The date range selects the cohort (issues raised/submitted in the selected Dhaka
// days). These functions only evaluate that cohort; they never change visibility.
// A rate is always shown with its denominator:
//   on-time % = met / (met + late + overdue)
// Pending, not-applicable, unknown and closed-without-comment rows are reported
// separately and never silently improve or worsen the rate.

import { resolutionSla, isResolutionComplete } from './categorySla.js';
import { FOLLOWUP_RULES, followupPlan } from './sla.js';
import { feedbackPhase, FEEDBACK_PENDING, FEEDBACK_WINDOW_HOURS } from './feedback.js';
import { pickDeadline, pickPhase, PICK_SLA_MINUTES } from './pickSla.js';

export const TRACKER_PICK_HOURS = 4;
export const BUCKET_KEYS = ['met', 'late', 'overdue', 'pending', 'not_applicable', 'unknown', 'closed_without_comment'];
export const RATE_KEYS = ['total', 'met', 'late', 'overdue', 'pending', 'not_applicable', 'unknown', 'closed_without_comment'];

export const RULE_DEFINITIONS = [
  { key: 'firstComment', label: 'First comment', target: 'Within 2 hours of raise', source: 'lib/sla.js' },
  { key: 'businessPick', label: 'Business pick', target: 'Within 4 hours of raise', source: 'lib/trackerCard.mjs' },
  { key: 'resolution', label: 'Resolution', target: 'Category SLA days by zone; 3 days when unset', source: 'lib/categorySla.js' },
  { key: 'feedback', label: 'KAM feedback', target: 'Within 24 hours; up to 2 justifications', source: 'lib/feedback.js' },
  { key: 'cmPick', label: 'CM pick', target: 'P1 10 min · P2 15 min · P3/P4 20 min', source: 'lib/pickSla.js' },
];

const HOUR = 3600e3;
const MIN = 60e3;
const ts = (value) => {
  if (value == null || value === '') return null;
  const n = new Date(value).getTime();
  return Number.isFinite(n) ? n : null;
};
const iso = (n) => n == null ? null : new Date(n).toISOString();
const round1 = (n) => n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : null;

export function emptyBuckets() {
  return Object.fromEntries(BUCKET_KEYS.map((k) => [k, 0]));
}

function median(values) {
  const xs = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

// Normal issues are picked automatically at raise. CM-assigned issues are the
// only issues that wait for a person to record Business Pick timing.
export function businessPickAt(issue) {
  const recorded = ts(issue?.business_pick_time);
  if (recorded != null) return recorded;
  return issue?.cm_assigned === false ? ts(issue?.submitted_at) : null;
}

export function resolutionCompletionAt(issue) {
  const explicit = ts(issue?.completed_at);
  if (explicit != null) return explicit;
  // Closed/Resolved legacy rows do not always have Completed At. Their last
  // update is the best stored completion evidence and is labelled as estimated.
  return isResolutionComplete(issue) ? ts(issue?.updated_at) : null;
}

function classify({ dueMs, doneMs, open, nowMs, closedWithoutComment = false }) {
  if (dueMs == null) return 'unknown';
  if (doneMs != null) return doneMs <= dueMs ? 'met' : 'late';
  if (!open) return closedWithoutComment ? 'closed_without_comment' : 'unknown';
  return nowMs > dueMs ? 'overdue' : 'pending';
}

function result(bucket, dueMs, doneMs, startedMs, extra = {}) {
  const hours = doneMs != null && startedMs != null ? (doneMs - startedMs) / HOUR : null;
  return { bucket, dueAt: iso(dueMs), doneAt: iso(doneMs), hours: round1(hours), ...extra };
}

function followupResult(planItem, done, dueAt, nowMs, startedMs, { available = true, notRequired = false } = {}) {
  const dueMs = ts(dueAt);
  const doneMs = ts(done);
  if (doneMs != null) return result(classify({ dueMs, doneMs, open: false, nowMs }), dueMs, doneMs, startedMs);
  if (notRequired || !available) return result('not_applicable', dueMs, null, startedMs);
  return result(classify({ dueMs, doneMs: null, open: true, nowMs }), dueMs, null, startedMs);
}

// Evaluate every rule for one escalation. `followups` is the small array from
// the followups table for this issue (level 0..3). No network or database here.
export function evaluateTrackerRules(issue, { now = new Date(), catIndex = new Map(), followups = [] } = {}) {
  const nowMs = now.getTime();
  const raisedMs = ts(issue?.submitted_at);
  const complete = isResolutionComplete(issue);
  const completionMs = resolutionCompletionAt(issue);
  const open = !complete;
  const responseMs = ts(issue?.issue_response_datetime);
  const pickMs = businessPickAt(issue);

  if (raisedMs == null) {
    const unknown = () => result('unknown', null, null, null);
    return {
      open, completed: complete, completionAt: iso(completionMs),
      firstComment: unknown(), businessPick: unknown(), resolution: unknown(),
      feedback: unknown(), cmPick: { ...unknown(), phase: 'n/a' },
      followups: { kam: unknown(), cm1: unknown(), cm2: unknown(), cm3: unknown() },
    };
  }

  const firstCommentDue = raisedMs + FOLLOWUP_RULES.commentHours * HOUR;
  const firstComment = result(
    classify({ dueMs: firstCommentDue, doneMs: responseMs, open, nowMs, closedWithoutComment: !open }),
    firstCommentDue, responseMs, raisedMs,
  );

  const businessPickDue = raisedMs + TRACKER_PICK_HOURS * HOUR;
  const businessPick = result(
    classify({ dueMs: businessPickDue, doneMs: pickMs, open, nowMs }),
    businessPickDue, pickMs, raisedMs,
    { inferred: !issue.business_pick_time && !issue.cm_assigned },
  );

  const resolution = resolutionSla(catIndex, issue);
  const resolutionDue = raisedMs + resolution.hours * HOUR;
  const resolutionRule = result(
    classify({ dueMs: resolutionDue, doneMs: completionMs, open, nowMs }),
    resolutionDue, completionMs, raisedMs,
    { days: resolution.days, source: resolution.source, estimated: !issue.completed_at && completionMs != null },
  );

  const feedbackDue = ts(issue.feedback_due_at) ?? raisedMs + FEEDBACK_WINDOW_HOURS * HOUR;
  const feedbackGiven = ts(issue.feedback_given_at);
  let feedbackBucket;
  let feedbackPhaseName = 'provided';
  if (!issue.kam_feedback_status) {
    feedbackBucket = 'unknown';
    feedbackPhaseName = 'not_recorded';
  } else if (issue.kam_feedback_status !== FEEDBACK_PENDING) {
    feedbackBucket = feedbackGiven == null ? 'unknown' : classify({ dueMs: feedbackDue, doneMs: feedbackGiven, open: false, nowMs });
  } else {
    feedbackPhaseName = feedbackPhase({ ...issue, feedback_due_at: iso(feedbackDue) }, now);
    feedbackBucket = feedbackPhaseName === 'pending' ? 'pending' : 'overdue';
  }
  const feedback = result(feedbackBucket, feedbackDue, feedbackGiven, raisedMs, {
    phase: feedbackPhaseName,
    justifications: Number(issue.feedback_justifications || 0),
    outcome: issue.kam_feedback_status || null,
  });

  let cmPick = result('not_applicable', null, null, raisedMs, { phase: 'n/a', minutesLimit: null });
  if (issue.cm_assigned) {
    const due = ts(issue.pick_due_at) ?? ts(pickDeadline(issue.submitted_at, issue.priority_scale));
    const done = ts(issue.business_pick_time);
    const normalized = { ...issue, pick_due_at: iso(due), business_pick_time: iso(done) };
    cmPick = result(
      classify({ dueMs: due, doneMs: done, open, nowMs }),
      due, done, raisedMs,
      {
        phase: pickPhase(normalized, now),
        minutesLimit: PICK_SLA_MINUTES[issue.priority_scale] ?? null,
        minutes: done != null ? round1((done - raisedMs) / MIN) : null,
        justifications: Number(issue.pick_justifications || 0),
      },
    );
  }

  const normalizedForFollowups = {
    ...issue,
    business_pick_time: issue.business_pick_time,
    issue_status: open ? issue.issue_status : 'Closed',
  };
  const plan = followupPlan(normalizedForFollowups, followups, now);
  const doneLevel = (level) => followups.find((f) => Number(f.level) === level)?.done_at;
  const kam = result('not_applicable', plan.kam.dueAt, null, raisedMs);
  const cm = [1, 2, 3].map((level) => {
    const item = plan.cm.find((x) => x.level === level);
    return item?.unlocked
      ? followupResult(item, doneLevel(level), item.dueAt, nowMs, raisedMs, { available: true })
      : result(doneLevel(level) ? classify({ dueMs: item?.dueAt, doneMs: ts(doneLevel(level)), open: false, nowMs }) : 'not_applicable', item?.dueAt, doneLevel(level), raisedMs);
  });

  return {
    open,
    completed: complete,
    completionAt: iso(completionMs),
    firstComment,
    businessPick,
    resolution: resolutionRule,
    feedback,
    cmPick,
    followups: { kam, cm1: cm[0], cm2: cm[1], cm3: cm[2] },
  };
}

export function summarizeRule(evaluations, key, definition = {}) {
  const buckets = emptyBuckets();
  const durations = [];
  for (const evaluation of evaluations) {
    const rule = key.split('.').reduce((v, k) => v?.[k], evaluation);
    if (!rule || !BUCKET_KEYS.includes(rule.bucket)) buckets.unknown++;
    else buckets[rule.bucket]++;
    if (rule?.hours != null) durations.push(rule.hours);
  }
  const total = evaluations.length;
  const decided = buckets.met + buckets.late + buckets.overdue;
  return {
    ...definition,
    ...buckets,
    total,
    decided,
    onTimePct: pct(buckets.met, decided),
    onTimeFraction: decided ? `${buckets.met}/${decided}` : '—',
    medianHours: round1(median(durations)),
  };
}

export function buildTrackerRuleSummary(evaluations = []) {
  const out = {};
  for (const definition of RULE_DEFINITIONS) out[definition.key] = summarizeRule(evaluations, definition.key, definition);
  out.followups = {
    kam: summarizeRule(evaluations, 'followups.kam', { key: 'kamFollowup', label: 'KAM follow-up (optional)', target: 'Available before 2.5h; not a required SLA' }),
    cm1: summarizeRule(evaluations, 'followups.cm1', { key: 'cmFollowup1', label: 'CM follow-up 1 (CM only)', target: 'CM Pick + 2.5h' }),
    cm2: summarizeRule(evaluations, 'followups.cm2', { key: 'cmFollowup2', label: 'CM follow-up 2', target: 'First due + 2h' }),
    cm3: summarizeRule(evaluations, 'followups.cm3', { key: 'cmFollowup3', label: 'CM follow-up 3', target: 'Second due + 2h' }),
  };
  return out;
}

export function currentBreachReasons(evaluation) {
  const reasons = [];
  for (const definition of RULE_DEFINITIONS) {
    if (evaluation?.[definition.key]?.bucket === 'overdue') reasons.push(`${definition.label} overdue`);
  }
  for (const [key, label] of [['kam', 'KAM follow-up'], ['cm1', 'CM follow-up 1'], ['cm2', 'CM follow-up 2'], ['cm3', 'CM follow-up 3']]) {
    if (evaluation?.followups?.[key]?.bucket === 'overdue') reasons.push(label);
  }
  return reasons;
}

// KAM SLA breach (tracker filter): the KAM feedback rule is overdue now (still Pending past its
// 24 h window) or was met late (feedback given after the window).
export function isKamFeedbackBreach(evaluation) {
  return ['overdue', 'late'].includes(evaluation?.feedback?.bucket);
}

export function hasCurrentBreach(evaluation) {
  return currentBreachReasons(evaluation).length > 0;
}

export function ruleAttentionRows(evaluations, { now = new Date(), limit = 20 } = {}) {
  const nowMs = now.getTime();
  return evaluations
    .filter(({ evaluation }) => hasCurrentBreach(evaluation))
    .map(({ issue, evaluation }) => {
      const overdueRules = [
        evaluation.firstComment, evaluation.businessPick, evaluation.resolution,
        evaluation.feedback, evaluation.cmPick, evaluation.followups?.kam,
        evaluation.followups?.cm1, evaluation.followups?.cm2, evaluation.followups?.cm3,
      ].filter((rule) => rule?.bucket === 'overdue' && rule.dueAt);
      const overdueH = overdueRules.length
        ? round1(Math.max(...overdueRules.map((rule) => (nowMs - new Date(rule.dueAt).getTime()) / HOUR)))
        : null;
      return {
        issue_id: issue.issue_id,
        zone: issue.zone || null,
        concern_hub: issue.concern_hub || issue.hub_name || null,
        issue_category: issue.issue_category || null,
        priority_scale: issue.priority_scale || null,
        reasons: currentBreachReasons(evaluation),
        overdueH,
      };
    })
    .slice(0, limit);
}

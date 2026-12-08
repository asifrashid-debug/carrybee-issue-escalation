// OPS-KAM analytics for one source tab (HUB, IR, Sort, TNL) or all sources.
// Pure rules, no network/database. Pick and close outcomes use the same
// dueState() predicate as the OPS-KAM list; feedback coverage respects the
// pick-first rule (Raised issues are locked, not missing feedback).
import { dueState, CLOSED_STATUSES, STATUSES, VALIDATIONS, PICK_WINDOW_MIN, RESOLVE_WINDOW_H } from './opsLifecycle.mjs';
import { OPS_SOURCE_TABS } from './opsIssues.mjs';
import { dhakaDay, rangeDays } from './dateRange.js';

const HOUR = 3600e3;
const NOT_SET = 'Not set';
const round1 = (n) => n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : null;
const ts = (v) => v == null || v === '' ? null : new Date(v).getTime();

export const SOURCE_LABEL = Object.fromEntries(OPS_SOURCE_TABS.map((t) => [t.key, t.label.replace(' Issues', '')]));

function emptySla() {
  return { met: 0, late: 0, overdue: 0, pending: 0, not_applicable: 0, unknown: 0 };
}

function summarize(buckets, label, target) {
  const total = Object.values(buckets).reduce((n, v) => n + v, 0);
  const decided = buckets.met + buckets.late + buckets.overdue;
  return {
    label, target, ...buckets, total, decided,
    onTimePct: pct(buckets.met, decided),
    onTimeFraction: decided ? `${buckets.met}/${decided}` : '—',
  };
}

function pickBucket(row, due) {
  if (due.pick === 'picked_on_time') return 'met';
  if (due.pick === 'picked_late') return 'late';
  if (due.pick === 'pick_overdue') return 'overdue';
  if (due.pick === 'pick_due') return 'pending';
  if (due.pick === 'n/a') return row.issue_status && row.issue_status !== 'Raised' ? 'unknown' : 'not_applicable';
  return 'unknown';
}

function resolveBucket(row, due) {
  if (CLOSED_STATUSES.includes(row.issue_status) && !ts(row.closed_at)) return 'unknown';
  if (due.resolve === 'closed_on_time') return 'met';
  if (due.resolve === 'closed_late') return 'late';
  if (due.resolve === 'resolve_overdue') return 'overdue';
  if (due.resolve === 'resolve_due') return 'pending';
  return 'unknown';
}

function median(values) {
  const xs = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}

function addGroup(map, key, item) {
  const label = key || NOT_SET;
  if (!map.has(label)) map.set(label, []);
  map.get(label).push(item);
}

function groups(map, limit = null) {
  let out = [...map.entries()].map(([label, items]) => {
    const pick = emptySla(); const resolve = emptySla();
    for (const item of items) { pick[item.pickBucket]++; resolve[item.resolveBucket]++; }
    return {
      label,
      total: items.length,
      open: items.filter((x) => x.open).length,
      closed: items.filter((x) => !x.open).length,
      late: items.filter((x) => x.overdue).length,
      feedback_added: items.filter((x) => x.feedback && x.feedbackEligible).length,
      feedback_eligible: items.filter((x) => x.feedbackEligible).length,
      feedback_coverage_pct: pct(items.filter((x) => x.feedback && x.feedbackEligible).length, items.filter((x) => x.feedbackEligible).length),
      rules: {
        pick: summarize(pick, 'Pick SLA', `Within ${PICK_WINDOW_MIN} minutes`),
        resolve: summarize(resolve, 'Close SLA', `Within ${RESOLVE_WINDOW_H} hours`),
      },
    };
  }).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  if (limit) out = out.slice(0, limit);
  return out;
}

// Per-KAM average pick and close times for the dashboard's Ops-KAM block (metric #2).
// Pure: rows are already visibility- and range-filtered by the caller. Pick is in
// minutes (30-min window), close in hours (24h window) — same units as the source analytics.
export function buildKamOpsPerformance(rows = []) {
  const groups = new Map();
  let pickSum = 0; let pickN = 0;
  let closeSum = 0; let closeN = 0;
  for (const r of rows) {
    const key = r.kam_name || NOT_SET;
    if (!groups.has(key)) groups.set(key, { kam: key, issues: 0, picked: 0, pickSum: 0, pickN: 0, closed: 0, closeSum: 0, closeN: 0 });
    const g = groups.get(key);
    g.issues++;
    const raised = ts(r.raised_at);
    const picked = ts(r.picked_at);
    const closed = ts(r.closed_at);
    if (raised != null && picked != null && picked >= raised) {
      const mins = (picked - raised) / 60000;
      g.picked++; g.pickSum += mins; g.pickN++;
      pickSum += mins; pickN++;
    }
    if (raised != null && closed != null && closed >= raised) {
      const hrs = (closed - raised) / HOUR;
      g.closed++; g.closeSum += hrs; g.closeN++;
      closeSum += hrs; closeN++;
    }
  }
  const kams = [...groups.values()]
    .map((g) => ({
      kam: g.kam,
      issues: g.issues,
      picked: g.picked,
      avgPickMins: g.pickN ? round1(g.pickSum / g.pickN) : null,
      closed: g.closed,
      avgCloseHours: g.closeN ? round1(g.closeSum / g.closeN) : null,
    }))
    .sort((a, b) => b.issues - a.issues || a.kam.localeCompare(b.kam));
  return {
    total: rows.length,
    kams,
    picked: pickN,
    avgPickMins: pickN ? round1(pickSum / pickN) : null,
    closed: closeN,
    avgCloseHours: closeN ? round1(closeSum / closeN) : null,
  };
}

export function buildOpsSourceAnalytics(rows = [], { source, now = new Date(), range = null } = {}) {
  const nowMs = now.getTime();
  const statusCount = Object.fromEntries([...STATUSES, NOT_SET].map((s) => [s, 0]));
  const valCount = Object.fromEntries([...VALIDATIONS, NOT_SET].map((s) => [s, 0]));
  const zones = new Map(); const hubs = new Map(); const cats = new Map(); const subs = new Map(); const kams = new Map(); const sources = new Map();
  const dayCount = new Map(); const closedDayCount = new Map();
  const pick = emptySla(); const resolve = emptySla();
  const pickMins = []; const closeHours = [];
  const items = [];
  let open = 0; let late = 0; let feedback = 0; let feedbackEligible = 0; let feedbackMissingEligible = 0;
  let validationEligible = 0; let validationMissingEligible = 0; let missingDeadlines = 0;

  for (const r of rows) {
    const isOpen = !CLOSED_STATUSES.includes(r.issue_status);
    const due = dueState(r, now);
    const isLate = isOpen && due.overdue;
    const hasFeedback = String(r.kam_feedback ?? '').trim() !== '';
    const eligible = Boolean(r.issue_status) && r.issue_status !== 'Raised';
    const hasValidation = String(r.validation ?? '').trim() !== '';
    if (isOpen) open++;
    if (isLate) late++;
    if (hasFeedback && eligible) feedback++;
    if (eligible) {
      feedbackEligible++;
      if (!hasFeedback) feedbackMissingEligible++;
      validationEligible++;
      if (!hasValidation) validationMissingEligible++;
    }
    if (!ts(r.pick_due_at) || !ts(r.resolve_due_at)) missingDeadlines++;

    const pb = pickBucket(r, due); const rb = resolveBucket(r, due);
    pick[pb]++; resolve[rb]++;
    const picked = ts(r.picked_at); const closed = ts(r.closed_at); const raised = ts(r.raised_at);
    if (picked != null && raised != null && (pb === 'met' || pb === 'late')) pickMins.push((picked - raised) / 60000);
    if (closed != null && raised != null && (rb === 'met' || rb === 'late')) closeHours.push((closed - raised) / HOUR);

    const st = r.issue_status || NOT_SET;
    statusCount[st] = (statusCount[st] || 0) + 1;
    const val = r.validation || NOT_SET;
    valCount[val] = (valCount[val] || 0) + 1;

    const item = { issue: r, open: isOpen, overdue: isLate, feedback: hasFeedback, feedbackEligible: eligible, pickBucket: pb, resolveBucket: rb };
    items.push(item);
    addGroup(zones, r.zone, item);
    addGroup(hubs, r.hub_name, item);
    addGroup(cats, r.issue_category, item);
    addGroup(subs, r.issue_sub_category, item);
    addGroup(kams, r.kam_name, item);
    addGroup(sources, r.source || source, item);

    if (raised != null) {
      const day = dhakaDay(new Date(raised));
      dayCount.set(day, (dayCount.get(day) || 0) + 1);
    }
    if (closed != null) {
      const day = dhakaDay(new Date(closed));
      closedDayCount.set(day, (closedDayCount.get(day) || 0) + 1);
    }
  }

  const days = rangeDays(range, nowMs);
  const end = range?.to || dhakaDay(now);
  const endMs = Date.parse(`${end}T00:00:00+06:00`);
  const labels = []; const values = []; const closedValues = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = dhakaDay(new Date(endMs - i * 86400000 + 12 * HOUR));
    labels.push(key.slice(5));
    values.push(dayCount.get(key) || 0);
    closedValues.push(closedDayCount.get(key) || 0);
  }

  const kamRows = [...kams.entries()].map(([label, list]) => {
    const pickSummary = emptySla(); const resolveSummary = emptySla();
    for (const item of list) { pickSummary[item.pickBucket]++; resolveSummary[item.resolveBucket]++; }
    const eligible = list.filter((x) => x.feedbackEligible).length;
    const added = list.filter((x) => x.feedback && x.feedbackEligible).length;
    return {
      label, total: list.length, open: list.filter((x) => x.open).length,
      late: list.filter((x) => x.overdue).length,
      feedback_added: added, feedback_eligible: eligible,
      feedback_coverage_pct: pct(added, eligible),
      rules: {
        pick: summarize(pickSummary, 'Pick SLA', `Within ${PICK_WINDOW_MIN} minutes`),
        resolve: summarize(resolveSummary, 'Close SLA', `Within ${RESOLVE_WINDOW_H} hours`),
      },
    };
  }).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));

  return {
    source,
    label: SOURCE_LABEL[source] || source,
    total: rows.length,
    open,
    closed: rows.length - open,
    late,
    feedback_added: feedback,
    feedback_eligible: feedbackEligible,
    feedback_missing_eligible: feedbackMissingEligible,
    feedback_coverage_pct: pct(feedback, feedbackEligible),
    validation_eligible: validationEligible,
    validation_missing_eligible: validationMissingEligible,
    validation_coverage_pct: pct(validationEligible - validationMissingEligible, validationEligible),
    pick_window_min: PICK_WINDOW_MIN,
    resolve_window_h: RESOLVE_WINDOW_H,
    median_pick_minutes: round1(median(pickMins)),
    median_close_hours: round1(median(closeHours)),
    rules: {
      pick: summarize(pick, 'Pick SLA', `Within ${PICK_WINDOW_MIN} minutes of raise`),
      resolve: summarize(resolve, 'Close SLA', `Within ${RESOLVE_WINDOW_H} hours of raise`),
    },
    sla: { closed: rows.length - open, pending: open - late, breached: late },
    status: [...STATUSES, NOT_SET].map((s) => ({ label: s, value: statusCount[s] || 0 })),
    validation: [...VALIDATIONS, NOT_SET].map((s) => ({ label: s, value: valCount[s] || 0 })),
    zones: groups(zones),
    hubs: groups(hubs, 10),
    categories: groups(cats, 8),
    sub_categories: groups(subs, 8),
    kams: kamRows,
    source_groups: groups(sources),
    attention: items.filter((x) => x.overdue).slice(0, 20).map((x) => ({
      issue_id: x.issue.issue_id, hub_name: x.issue.hub_name || null, zone: x.issue.zone || null,
      issue_status: x.issue.issue_status || null, kam_name: x.issue.kam_name || null,
      reasons: [x.pickBucket === 'overdue' ? 'Pick overdue' : null, x.resolveBucket === 'overdue' ? 'Close overdue' : null].filter(Boolean),
    })),
    dataQuality: { missing_deadlines: missingDeadlines, closed_time_missing: resolve.unknown },
    trend: { labels, values, closed: closedValues },
  };
}

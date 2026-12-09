// Pure OPS-KAM report maths (Admin → Ops-KAM Report). No I/O; unit-tested in tests/opsKamReport.test.mjs.
//
// Buckets (approved "closed vs open" split, never overlap):
//   closed = issue_status in CLOSED_STATUSES (Resolved, Not Resolved — both close the issue);
//   open   = everything else, with Raised / Picked / In progress shown as detail lines.
// Times: pick = raised_at → picked_at in minutes (30-min window); close = raised_at → closed_at
// in hours (24h window) — timestamps decide the times, statuses decide the buckets.
// Coverage: eligible = a status is set and is not 'Raised' (pick-first rule, same as the
// OPS-KAM analytics); given = a non-empty value among eligible.
// Validation: the structured KAM verdict (column K), blank lands in 'Not set'.
// No KAM: an issue with a blank kam_name (its merchant has no KAM in business_master) is not shown in
// any KAM's list, so no KAM can pick it. buildOpsKamReport leaves these out of every number and
// reports how many it left out as `noKam`.
import { CLOSED_STATUSES, VALIDATIONS, PICK_WINDOW_MIN, RESOLVE_WINDOW_H } from './opsLifecycle.mjs';

export const REPORT_ZONES = ['ISD', 'CTG', 'OSD'];
// Same qualification idea as the hub league: 5+ issues before a KAM is ranked.
export const KAM_LEAGUE_MIN = 5;
export const NOT_SET = 'Not set';

const MIN = 60000;
const HOUR = 3600000;
const r1 = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10) / 10);
const pct = (n, d) => (d ? r1((n / d) * 100) : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const withPct = (count, total) => ({ count, pct: pct(count, total) });

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const ts = (v) => (v == null || v === '' ? null : new Date(v).getTime());
function duration(from, to, unitMs) {
  const a = ts(from);
  const b = ts(to);
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / unitMs;
}

const isClosed = (r) => CLOSED_STATUSES.includes(r.issue_status);
const isPicked = (r) => duration(r.raised_at, r.picked_at, MIN) != null;
const isEligible = (r) => Boolean(r.issue_status) && r.issue_status !== 'Raised';
const hasText = (v) => String(v ?? '').trim() !== '';
// True when the issue has a KAM, i.e. it counts in the report.
export const hasKam = (r) => hasText(r?.kam_name);

// Aggregates for one scope (a zone, the whole report, or one KAM).
export function scopeStats(rows) {
  const total = rows.length;
  const pickMins = rows.map((r) => duration(r.raised_at, r.picked_at, MIN)).filter((v) => v != null);
  const closeHours = rows.map((r) => duration(r.raised_at, r.closed_at, HOUR)).filter((v) => v != null);
  const closed = rows.filter(isClosed).length;
  const openRows = rows.filter((r) => !isClosed(r));
  return {
    total,
    picked: withPct(rows.filter(isPicked).length, total),
    avgPickMins: r1(mean(pickMins)),
    medianPickMins: r1(median(pickMins)),
    closed: withPct(closed, total),
    open: withPct(total - closed, total),
    // The two closed outcomes, and how many timed picks / closes landed inside their windows.
    resolved: rows.filter((r) => r.issue_status === 'Resolved').length,
    notResolved: rows.filter((r) => r.issue_status === 'Not Resolved').length,
    pickOnTime: withPct(pickMins.filter((m) => m <= PICK_WINDOW_MIN).length, pickMins.length),
    closeOnTime: withPct(closeHours.filter((h) => h <= RESOLVE_WINDOW_H).length, closeHours.length),
    // Detail lines over the open rows; a blank status counts as Raised (never picked).
    detail: {
      raised: openRows.filter((r) => !r.issue_status || r.issue_status === 'Raised').length,
      picked: openRows.filter((r) => r.issue_status === 'Picked').length,
      inProgress: openRows.filter((r) => r.issue_status === 'In Progress').length,
    },
    avgCloseHours: r1(mean(closeHours)),
    medianCloseHours: r1(median(closeHours)),
  };
}

// Validation verdict split: VALIDATIONS order, blank → 'Not set'.
export function validationBreakdown(rows) {
  const labels = [...VALIDATIONS, NOT_SET];
  const counts = new Map(labels.map((l) => [l, 0]));
  for (const r of rows) {
    const v = hasText(r.validation) ? r.validation : NOT_SET;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return labels.map((label) => ({ label, ...withPct(counts.get(label), rows.length) }));
}

// Feedback / validation coverage among pick-first-eligible issues.
export function coverageStats(rows) {
  const eligibleRows = rows.filter(isEligible);
  const eligible = eligibleRows.length;
  const feedbackGiven = eligibleRows.filter((r) => hasText(r.kam_feedback)).length;
  const validationGiven = eligibleRows.filter((r) => hasText(r.validation)).length;
  return {
    eligible,
    feedback: { given: feedbackGiven, pct: pct(feedbackGiven, eligible) },
    validation: { given: validationGiven, pct: pct(validationGiven, eligible) },
  };
}

// One row per KAM (blank names group under 'Not set').
export function kamRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = hasText(r.kam_name) ? String(r.kam_name).trim() : NOT_SET;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([kam, list]) => ({
    kam,
    ...scopeStats(list),
    coverage: coverageStats(list),
  })).sort((a, b) => b.total - a.total || a.kam.localeCompare(b.kam));
}

// Rank KAMs by median time-to-pick (minutes): fastest first (best), slowest first (worst).
// Only KAMs with at least minVolume issues and a pick time are qualified.
export function rankKams(kams = [], { minVolume = KAM_LEAGUE_MIN } = {}) {
  const qualified = kams.filter((k) => k.total >= minVolume && k.medianPickMins != null);
  const byTotal = (a, b) => b.total - a.total || a.kam.localeCompare(b.kam);
  return {
    minVolume,
    qualified: qualified.length,
    top: [...qualified].sort((a, b) => a.medianPickMins - b.medianPickMins || byTotal(a, b)).slice(0, 10),
    bottom: [...qualified].sort((a, b) => b.medianPickMins - a.medianPickMins || byTotal(a, b)).slice(0, 10),
  };
}

// The full report. `rows` must already be range-filtered (on raised_at) by the caller;
// each row may carry `zone` (attached from hub_master by the route). `range` is echoed back.
// Issues with no KAM are left out of every number; `noKam` says how many.
export function buildOpsKamReport({ rows: allRows = [], range = null, now = new Date() }) {
  const rows = allRows.filter(hasKam);
  const zoneScopes = REPORT_ZONES.map((zone) => {
    const zr = rows.filter((r) => r.zone === zone);
    return {
      zone,
      ...scopeStats(zr),
      validation: validationBreakdown(zr),
      coverage: coverageStats(zr),
    };
  });
  return {
    generatedAt: now.toISOString(),
    range,
    total: rows.length,
    noKam: allRows.length - rows.length,
    overall: {
      ...scopeStats(rows),
      validation: validationBreakdown(rows),
      coverage: coverageStats(rows),
    },
    zones: zoneScopes,
    kams: kamRows(rows),
  };
}

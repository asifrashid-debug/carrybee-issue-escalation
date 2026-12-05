// IR analytics: pure rules (no network, no database). Used by GET /api/ir/analytics.
// Pick and resolve clocks match lib/irEscalation.mjs exactly: both start at the
// raised time; pick stops at the first Picked stamp; resolve stops at Resolved.
import { irResolveHours, irTargetsFromEnv, IR_MEMBERS, IR_STATUSES } from './irEscalation.mjs';
import { IR_KAM_STATUSES } from './irKamStatus.mjs';
import { dhakaDay, rangeDays } from './dateRange.js';

const HOUR = 3600e3;
const NOT_SET = 'Not set';
const NOT_ASSIGNED = 'Not assigned';
const hoursBetween = (fromIso, toMs) => (toMs - new Date(fromIso).getTime()) / HOUR;
const round1 = (n) => n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10;
const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : null;

export function classifyIrSla({ raisedIso, doneIso, targetHours, status, nowMs }) {
  if (doneIso) {
    if (targetHours == null) return 'none';
    return hoursBetween(raisedIso, new Date(doneIso).getTime()) <= targetHours ? 'within' : 'breached';
  }
  if (targetHours == null) return 'none';
  if (status && status !== 'Open') return 'skipped';
  return hoursBetween(raisedIso, nowMs) > targetHours ? 'overdue' : 'pending';
}

const LATE = new Set(['breached', 'overdue']);
const emptySla = () => ({ within: 0, breached: 0, overdue: 0, pending: 0, skipped: 0, none: 0 });
const bucketMap = { within: 'met', breached: 'late', overdue: 'overdue', pending: 'pending', skipped: 'not_applicable', none: 'unknown' };

function median(values) {
  const xs = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}

function summarize(bucket, label, target) {
  const summary = { label, target, total: 0, met: 0, late: 0, overdue: 0, pending: 0, not_applicable: 0, unknown: 0 };
  for (const [key, count] of Object.entries(bucket)) summary[bucketMap[key]] += count;
  summary.total = Object.values(bucket).reduce((n, v) => n + v, 0);
  summary.decided = summary.met + summary.late + summary.overdue;
  summary.onTimePct = pct(summary.met, summary.decided);
  summary.onTimeFraction = summary.decided ? `${summary.met}/${summary.decided}` : '—';
  return summary;
}

function groupRows(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row) || NOT_SET;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return [...map.entries()].map(([label, list]) => ({ label, list })).sort((a, b) => b.list.length - a.list.length || a.label.localeCompare(b.label));
}

export function buildIrAnalytics(rows = [], { now = new Date(), range = null, env = process.env } = {}) {
  const nowMs = now.getTime();
  const { pickHours, resolveHours: envResolveHours } = irTargetsFromEnv(env);
  const pick = emptySla();
  const resolve = emptySla();
  const irStatusCount = Object.fromEntries(IR_STATUSES.map((s) => [s, 0]));
  const kamCount = Object.fromEntries([...IR_KAM_STATUSES, NOT_SET].map((s) => [s, 0]));
  const members = Object.fromEntries([...IR_MEMBERS, NOT_ASSIGNED].map((m) => [m, { name: m, assigned: 0, resolved: 0, open: 0, late: 0, currentLate: 0, rows: [] }]));
  const cats = new Map();
  const dayCount = new Map();
  const resolvedDayCount = new Map();
  const pickHrs = [];
  const resolveHrs = [];
  const evaluated = [];
  let open = 0;
  let resolved = 0;
  let lateIssues = 0;
  let currentLateIssues = 0;

  for (const r of rows) {
    const status = r.ir_status || 'Open';
    const isResolved = status === 'Resolved';
    if (isResolved) resolved++; else open++;
    irStatusCount[status] = (irStatusCount[status] || 0) + 1;
    kamCount[r.ir_kam_status || NOT_SET] = (kamCount[r.ir_kam_status || NOT_SET] || 0) + 1;

    const targetHours = irResolveHours(r, env);
    const pickBucket = classifyIrSla({ raisedIso: r.submitted_at, doneIso: r.ir_picked_at, targetHours: pickHours, status, nowMs });
    const resolveBucket = classifyIrSla({ raisedIso: r.submitted_at, doneIso: r.ir_resolved_at, targetHours, status: null, nowMs });
    pick[pickBucket]++;
    resolve[resolveBucket]++;
    if (r.ir_picked_at) pickHrs.push(hoursBetween(r.submitted_at, new Date(r.ir_picked_at).getTime()));
    if (r.ir_resolved_at) resolveHrs.push(hoursBetween(r.submitted_at, new Date(r.ir_resolved_at).getTime()));

    const m = members[r.ir_assigned_member] || members[NOT_ASSIGNED];
    m.assigned++;
    if (isResolved) m.resolved++; else m.open++;
    const isLate = LATE.has(pickBucket) || LATE.has(resolveBucket);
    const isCurrentLate = pickBucket === 'overdue' || resolveBucket === 'overdue';
    if (isLate) { m.late++; lateIssues++; }
    if (isCurrentLate) { m.currentLate++; currentLateIssues++; }
    m.rows.push({ issue: r, pickBucket, resolveBucket, targetHours });

    cats.set(r.issue_category || NOT_SET, (cats.get(r.issue_category || NOT_SET) || 0) + 1);
    const day = dhakaDay(new Date(r.submitted_at));
    dayCount.set(day, (dayCount.get(day) || 0) + 1);
    if (r.ir_resolved_at) {
      const resolvedDay = dhakaDay(new Date(r.ir_resolved_at));
      resolvedDayCount.set(resolvedDay, (resolvedDayCount.get(resolvedDay) || 0) + 1);
    }
    evaluated.push({ issue: r, pickBucket, resolveBucket, targetHours, isLate, isCurrentLate });
  }

  const avg = (xs) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const days = rangeDays(range, nowMs);
  const end = range?.to || dhakaDay(now);
  const endMs = Date.parse(`${end}T00:00:00+06:00`);
  const labels = [];
  const values = [];
  const resolvedValues = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = dhakaDay(new Date(endMs - i * 86400000 + 12 * HOUR));
    labels.push(key.slice(5));
    values.push(dayCount.get(key) || 0);
    resolvedValues.push(resolvedDayCount.get(key) || 0);
  }

  const memberRows = Object.values(members)
    .filter((m) => m.name !== NOT_ASSIGNED || m.assigned > 0)
    .map((m) => {
      const mp = emptySla(); const mr = emptySla();
      for (const row of m.rows) { mp[row.pickBucket]++; mr[row.resolveBucket]++; }
      return {
        name: m.name, assigned: m.assigned, open: m.open, resolved: m.resolved, late: m.late, currentLate: m.currentLate,
        rules: { pick: summarize(mp, 'IR pick', `Within ${pickHours} hours`), resolve: summarize(mr, 'IR resolve', 'Category SLA days') },
      };
    });

  const zoneGroups = groupRows(rows, (r) => r.zone).map(({ label, list }) => {
    const ids = new Set(list.map((r) => r.issue_id));
    const group = evaluated.filter((x) => ids.has(x.issue.issue_id));
    const gp = emptySla(); const gr = emptySla();
    for (const x of group) { gp[x.pickBucket]++; gr[x.resolveBucket]++; }
    return {
      label, total: list.length,
      open: group.filter((x) => x.issue.ir_status !== 'Resolved').length,
      late: group.filter((x) => x.isCurrentLate).length,
      rules: { pick: summarize(gp, 'IR pick', `Within ${pickHours} hours`), resolve: summarize(gr, 'IR resolve', 'Category SLA days') },
    };
  });
  const hubGroups = groupRows(rows, (r) => r.concern_hub).slice(0, 10).map(({ label, list }) => {
    const ids = new Set(list.map((r) => r.issue_id));
    const group = evaluated.filter((x) => ids.has(x.issue.issue_id));
    const gp = emptySla(); const gr = emptySla();
    for (const x of group) { gp[x.pickBucket]++; gr[x.resolveBucket]++; }
    return { label, total: list.length, late: group.filter((x) => x.isCurrentLate).length, rules: { pick: summarize(gp, 'IR pick', `Within ${pickHours} hours`), resolve: summarize(gr, 'IR resolve', 'Category SLA days') } };
  });

  const attention = evaluated.filter((x) => x.isCurrentLate).map((x) => {
    const reasons = [];
    if (x.pickBucket === 'overdue') reasons.push('IR pick overdue');
    if (x.resolveBucket === 'overdue') reasons.push('IR resolve overdue');
    return {
      issue_id: x.issue.issue_id, zone: x.issue.zone || null, concern_hub: x.issue.concern_hub || null,
      issue_category: x.issue.issue_category || null, priority_scale: x.issue.priority_scale || null,
      assigned: x.issue.ir_assigned_member || NOT_ASSIGNED, reasons,
    };
  }).slice(0, 20);

  return {
    total: rows.length,
    open,
    resolved,
    pick_target_hours: pickHours,
    resolve_target_hours: envResolveHours,
    pick,
    resolve,
    rules: {
      pick: summarize(pick, 'IR pick', `Within ${pickHours} hours of raise`),
      resolve: summarize(resolve, 'IR resolve', 'Category SLA days from raise; no target when unset'),
    },
    late: lateIssues,
    current_late: currentLateIssues,
    avg_pick_hours: avg(pickHrs),
    avg_resolve_hours: avg(resolveHrs),
    median_pick_hours: round1(median(pickHrs)),
    median_resolve_hours: round1(median(resolveHrs)),
    ir_status: IR_STATUSES.map((s) => ({ label: s, value: irStatusCount[s] || 0 })),
    kam_status: [...IR_KAM_STATUSES, NOT_SET].map((s) => ({ label: s, value: kamCount[s] || 0 })),
    members: memberRows,
    categories: [...cats.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8),
    zones: zoneGroups,
    hubs: hubGroups,
    attention,
    trend: { labels, values, resolved: resolvedValues },
  };
}

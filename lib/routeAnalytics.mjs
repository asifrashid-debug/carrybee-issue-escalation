// Central Sort and TNL analytics: pure rules (no network, no database).
// Route membership and viewer scope are applied by the API. Every operational
// KPI uses the shared Tracker rulebook; sheet-row coverage remains route-specific.
import { dhakaDay, rangeDays } from './dateRange.js';
import { evaluateTrackerRules, buildTrackerRuleSummary, hasCurrentBreach, currentBreachReasons } from './analyticsRules.js';

const HOUR = 3600e3;
const NOT_SET = 'Not set';
export const ROUTE_LABEL = { central_sort: 'Central Sort', tnl: 'TNL' };
export const ROUTE_SHEET_ROW = { central_sort: 'central_sort_sheet_row', tnl: 'tnl_sheet_row' };
export const OPS_STATUSES = ['New', 'Picked', 'In Progress', 'On Hold', 'Resolved', 'Unresolved'];

function bump(map, key, item) {
  const label = key || NOT_SET;
  if (!map.has(label)) map.set(label, []);
  map.get(label).push(item);
}

function group(map, sort = true) {
  const out = [...map.entries()].map(([label, items]) => {
    const rules = buildTrackerRuleSummary(items.map((x) => x.evaluation));
    return {
      label,
      total: items.length,
      open: items.filter((x) => x.evaluation.open).length,
      closed: items.filter((x) => x.evaluation.completed).length,
      late: rules.resolution.overdue,
      breaches: items.filter((x) => hasCurrentBreach(x.evaluation)).length,
      rules,
    };
  });
  if (sort) out.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  return out;
}

export function buildRouteAnalytics(rows = [], { route, now = new Date(), range = null, catIndex = new Map(), followupsByIssue = new Map() } = {}) {
  const nowMs = now.getTime();
  const sheetCol = ROUTE_SHEET_ROW[route];
  const opsCount = Object.fromEntries([...OPS_STATUSES, NOT_SET].map((s) => [s, 0]));
  const valCount = new Map();
  const zones = new Map();
  const hubs = new Map();
  const cats = new Map();
  const dayCount = new Map();
  const resolvedDayCount = new Map();
  const items = [];
  let notOnSheet = 0;

  for (const r of rows) {
    const followups = followupsByIssue instanceof Map ? (followupsByIssue.get(r.issue_id) || []) : (followupsByIssue[r.issue_id] || r.followups || []);
    const evaluation = evaluateTrackerRules(r, { now, catIndex, followups });
    const item = { issue: r, evaluation };
    items.push(item);
    if (sheetCol && !r[sheetCol]) notOnSheet++;

    const ops = r.ops_status || r.ops_issue_status || NOT_SET;
    opsCount[ops] = (opsCount[ops] || 0) + 1;
    const val = r.validation || NOT_SET;
    valCount.set(val, (valCount.get(val) || 0) + 1);

    bump(zones, r.zone, item);
    bump(hubs, r.concern_hub, item);
    bump(cats, r.issue_category, item);
    const day = dhakaDay(new Date(r.submitted_at));
    dayCount.set(day, (dayCount.get(day) || 0) + 1);
    if (evaluation.completionAt) {
      const resolvedDay = dhakaDay(new Date(evaluation.completionAt));
      resolvedDayCount.set(resolvedDay, (resolvedDayCount.get(resolvedDay) || 0) + 1);
    }
  }

  const rules = buildTrackerRuleSummary(items.map((item) => item.evaluation));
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

  const open = items.filter((x) => x.evaluation.open).length;
  const closed = items.length - open;
  const attention = items.filter((x) => hasCurrentBreach(x.evaluation)).map((x) => ({
    issue_id: x.issue.issue_id,
    zone: x.issue.zone || null,
    concern_hub: x.issue.concern_hub || null,
    issue_category: x.issue.issue_category || null,
    priority_scale: x.issue.priority_scale || null,
    reasons: currentBreachReasons(x.evaluation),
  })).slice(0, 20);

  return {
    route,
    label: ROUTE_LABEL[route] || route,
    total: items.length,
    open,
    closed,
    late: rules.resolution.overdue,
    not_on_sheet: notOnSheet,
    sla: { closed, pending: open - rules.resolution.overdue, breached: rules.resolution.overdue },
    rules,
    ops_status: [...OPS_STATUSES, NOT_SET].map((s) => ({ label: s, value: opsCount[s] || 0 })),
    validation: [...valCount.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
    zones: group(zones),
    hubs: group(hubs).slice(0, 10),
    categories: group(cats).slice(0, 8),
    attention,
    trend: { labels, values, resolved: resolvedValues },
  };
}

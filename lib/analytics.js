// Pure analytics for Dashboard / Analytics / HUB Performance / Team Performance.
// Input: escalation rows, users_roles rows, hub_master rows and category_master rows.
// Every SLA number comes from lib/analyticsRules.js, the same rulebook used by
// the Tracker cards and the team-specific analytics pages.

import { indexCategories, resolutionSla, isResolutionComplete } from './categorySla.js';
import { FEEDBACK_OUTCOMES } from './feedback.js';
import { HEAT_DIVISIONS } from './bgdDivisionMap.js';
import {
  evaluateTrackerRules, buildTrackerRuleSummary, hasCurrentBreach,
  currentBreachReasons, TRACKER_PICK_HOURS,
} from './analyticsRules.js';

// Legacy informational settings kept for API compatibility. The rendered
// analytics use the canonical constants in analyticsRules.js.
export const SLA = { pickHours: TRACKER_PICK_HOURS, responseHours: 2, resolutionHours: 72 };
const TZ = 'Asia/Dhaka';
const ZONES = ['ISD', 'OSD', 'CTG'];
export { HEAT_DIVISIONS };

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const ms = (x) => (typeof x === 'string' ? Date.parse(x) : new Date(x).getTime());
// Hours from a to b. Missing timestamps must stay missing: `new Date(null)` is
// epoch 0 (1970-01-01), which would otherwise read an empty cell as a date ~49
// years before `submitted_at` and drag every average to around -430,000h.
// Inverted pairs (end before start) are dropped for the same reason.
const hoursBetween = (a, b) => {
  if (a == null || b == null || a === '' || b === '') return null;
  const from = ms(a); const to = ms(b);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const h = (to - from) / HOUR;
  return h < 0 ? null : h;
};
const round1 = (n) => n == null || Number.isNaN(n) ? null : Math.round(n * 10) / 10;
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
// Durations in hours between two timestamps, counted only when both parse and
// the end is not before the start. Keeps bad or missing rows out of the
// averages instead of poisoning them with epoch-0 or negative values.
const durationHours = hoursBetween;

// Dashboard segment switcher: KAM/MX follow the issue channel, CM is CM ownership.
export const SEGMENTS = ['all', 'kam', 'mx', 'cm'];
export function matchesSegment(issue, segment) {
  if (segment === 'kam') return issue.channel === 'KAM';
  if (segment === 'mx') return issue.channel === 'MX';
  if (segment === 'cm') return Boolean(issue.cm_assigned);
  return true;
}

// A hub needs at least this many issues in the range to qualify for the league.
export const HUB_LEAGUE_MIN = 5;

export function median(xs) {
  const s = xs.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function isoWeekKey(date) {
  const d = new Date(new Date(date).getTime() + 6 * HOUR);
  const day = (d.getUTCDay() + 6) % 7;
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const doy = Math.floor((thu - Date.UTC(thu.getUTCFullYear(), 0, 1)) / DAY) + 1;
  return `${thu.getUTCFullYear()} W${String(Math.ceil(doy / 7)).padStart(2, '0')}`;
}

const DHAKA_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export function dhakaDay(date) {
  return DHAKA_DAY.format(new Date(date));
}

function countBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || 'Unspecified';
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

function completionAtForHistory(e) {
  // `ms(null)` is epoch 0, so an empty completed_at must not count as a real
  // completion time — fall through to Updated At for status-completed rows.
  if (e.completed_at != null && e.completed_at !== '') {
    const explicit = ms(e.completed_at);
    if (Number.isFinite(explicit)) return explicit;
  }
  return isResolutionComplete(e) && e.updated_at ? ms(e.updated_at) : NaN;
}

// Breach count as it stood at time `at`, using the same first-comment and
// resolution rules as the live count. Status history is approximated from
// Completed At / Updated At, as in the original Tracker trend.
export function breachesAt(rows, catIndex, at) {
  const t = new Date(at).getTime();
  let n = 0;
  for (const e of rows) {
    const raised = new Date(e.submitted_at).getTime();
    if (!(raised <= t)) continue;
    const completed = completionAtForHistory(e);
    const issueOpen = !Number.isFinite(completed) || completed > t;
    const commented = !!e.issue_response_datetime && new Date(e.issue_response_datetime).getTime() <= t;
    const commentBreach = issueOpen && !commented && (t - raised) / HOUR > SLA.responseHours;
    const dueMs = raised + resolutionSla(catIndex, e).hours * HOUR;
    const resBreach = issueOpen && t > dueMs;
    if (commentBreach || resBreach) n++;
  }
  return n;
}

function prepBreach(rows, catIndex) {
  return rows.map((e) => {
    const raised = new Date(e.submitted_at).getTime();
    return {
      raised,
      completed: completionAtForHistory(e),
      responded: e.issue_response_datetime ? new Date(e.issue_response_datetime).getTime() : Infinity,
      dueMs: raised + resolutionSla(catIndex, e).hours * HOUR,
    };
  });
}

function countBreachesAt(pre, t) {
  let n = 0;
  for (const p of pre) {
    if (!(p.raised <= t)) continue;
    const issueOpen = !Number.isFinite(p.completed) || p.completed > t;
    const commented = p.responded <= t;
    const commentBreach = issueOpen && !commented && (t - p.raised) / HOUR > SLA.responseHours;
    const resBreach = issueOpen && t > p.dueMs;
    if (commentBreach || resBreach) n++;
  }
  return n;
}

export function breachTrend(rows, catIndex, now, days = 14) {
  const nowMs = new Date(now).getTime();
  const pre = prepBreach(rows, catIndex);
  const nowCount = countBreachesAt(pre, nowMs);
  const lastWeek = countBreachesAt(pre, nowMs - 7 * DAY);
  const daily = [];
  for (let k = days - 1; k >= 0; k--) daily.push(countBreachesAt(pre, nowMs - k * DAY));
  return { now: nowCount, lastWeek, delta: nowCount - lastWeek, daily };
}

function rulesFor(items) {
  return buildTrackerRuleSummary(items.map((x) => x.evaluation));
}

function overdueHours(rule, nowMs) {
  if (rule?.bucket !== 'overdue' || !rule.dueAt) return 0;
  return Math.max(0, (nowMs - new Date(rule.dueAt).getTime()) / HOUR);
}

function primaryBreach(evaluation) {
  return evaluation.firstComment.bucket === 'overdue' ? ['firstComment', 'No comment']
    : evaluation.businessPick.bucket === 'overdue' ? ['businessPick', 'Business pick overdue']
    : evaluation.resolution.bucket === 'overdue' ? ['resolution', 'Resolution overdue']
    : evaluation.feedback.bucket === 'overdue' ? ['feedback', 'KAM feedback overdue']
    : evaluation.cmPick.bucket === 'overdue' ? ['cmPick', 'CM pick overdue']
    : evaluation.followups.kam.bucket === 'overdue' ? ['followups.kam', 'KAM follow-up overdue']
    : evaluation.followups.cm1.bucket === 'overdue' ? ['followups.cm1', 'CM follow-up 1 overdue']
    : evaluation.followups.cm2.bucket === 'overdue' ? ['followups.cm2', 'CM follow-up 2 overdue']
    : ['followups.cm3', 'CM follow-up 3 overdue'];
}

function nextActionFor(key, issue) {
  if (key === 'firstComment') return issue.business_pick_time || !issue.cm_assigned ? 'Add the first comment' : 'Pick the issue and add a comment';
  if (key === 'businessPick' || key === 'cmPick') return 'Pick the issue';
  if (key === 'resolution') return 'Complete the Ops resolution';
  if (key === 'feedback') return 'Give KAM feedback or submit the due justification';
  return 'Complete the due follow-up';
}

export function computeAnalytics({ escalations = [], users = [], hubs = [], categories = [], followupsByIssue = new Map(), now = new Date(), days = 14, sla = SLA }) {
  const nowMs = new Date(now).getTime();
  const allRows = escalations.filter((e) => !e.is_archived);
  const rows = allRows.filter((e) => Number.isFinite(new Date(e.submitted_at).getTime()));
  const invalidRows = allRows.length - rows.length;
  const catIndex = indexCategories(categories);
  const items = rows.map((issue) => {
    const followups = followupsByIssue instanceof Map
      ? (followupsByIssue.get(issue.issue_id) || [])
      : (followupsByIssue[issue.issue_id] || issue.followups || []);
    return { issue, evaluation: evaluateTrackerRules(issue, { now, catIndex, followups }) };
  });
  const ruleSummary = rulesFor(items);
  const isOpen = ({ evaluation }) => evaluation.open;
  const isResolved = ({ evaluation }) => evaluation.completed;
  const hubInfo = new Map(hubs.map((h) => [h.hub_name, h]));

  const kpi = {
    total: items.length,
    open: items.filter(isOpen).length,
    unpicked: items.filter(({ evaluation }) => ['pending', 'overdue'].includes(evaluation.businessPick.bucket)).length,
    awaitingResponse: items.filter(({ evaluation }) => evaluation.open && ['pending', 'overdue'].includes(evaluation.firstComment.bucket)).length,
    resolved: items.filter(isResolved).length,
    funnelResolved: items.filter(isResolved).length,
    closed: items.filter(({ issue }) => issue.issue_status === 'Closed').length,
    p1Open: items.filter(({ issue, evaluation }) => issue.priority_scale === 'P1' && evaluation.open).length,
    p2Open: items.filter(({ issue, evaluation }) => issue.priority_scale === 'P2' && evaluation.open).length,
    breaches: items.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
    commentBreaches: ruleSummary.firstComment.overdue,
    resolutionBreaches: ruleSummary.resolution.overdue,
    feedbackBreaches: ruleSummary.feedback.overdue,
    cmPickBreaches: ruleSummary.cmPick.overdue,
    followupBreaches: Object.values(ruleSummary.followups).reduce((n, r) => n + r.overdue, 0),
    lateCompleted: items.filter(({ evaluation }) => ['firstComment', 'businessPick', 'resolution', 'feedback', 'cmPick'].some((k) => evaluation[k].bucket === 'late')).length,
    resolvedPct: pct(items.filter(isResolved).length, items.length),
    medianPickHours: ruleSummary.businessPick.medianHours,
    pickSlaPct: ruleSummary.businessPick.onTimePct,
    medianResponseHours: ruleSummary.firstComment.medianHours,
    responseSlaPct: ruleSummary.firstComment.onTimePct,
    picked: ruleSummary.businessPick.met + ruleSummary.businessPick.late,
    responded: ruleSummary.firstComment.met + ruleSummary.firstComment.late,
    olderThan2d: items.filter(({ issue, evaluation }) => evaluation.open && hoursBetween(issue.submitted_at, nowMs) > 48).length,
  };

  const zones = ZONES.map((zone) => {
    const zr = items.filter(({ issue }) => issue.zone === zone);
    const zrRules = rulesFor(zr);
    return {
      zone, total: zr.length, open: zr.filter(isOpen).length, resolved: zr.filter(isResolved).length,
      p1Open: zr.filter(({ issue, evaluation }) => issue.priority_scale === 'P1' && evaluation.open).length,
      breaches: zr.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
      resolutionBreaches: zrRules.resolution.overdue,
      responseSlaPct: zrRules.firstComment.onTimePct,
      medianResponseHours: zrRules.firstComment.medianHours,
      rules: zrRules,
    };
  });

  const solvedItems = items.filter(isResolved);
  const unresolvedItems = items.filter(isOpen);
  const catOf = (issue) => issue.issue_category;
  const topCats = (list, n = 5) => countBy(list.map((x) => x.issue), catOf).slice(0, n).map((c) => ({ ...c, pct: pct(c.count, list.length) }));
  const heatDivisions = HEAT_DIVISIONS.map((division) => {
    const dr = items.filter(({ issue }) => issue.division === division);
    const ds = dr.filter(isResolved);
    const du = dr.filter(isOpen);
    return {
      division, raised: dr.length, solved: ds.length, unresolved: du.length,
      solvedPct: pct(ds.length, dr.length),
      topRaised: countBy(dr.map((x) => x.issue), catOf)[0] || null,
      topSolved: countBy(ds.map((x) => x.issue), catOf)[0] || null,
      topUnresolved: countBy(du.map((x) => x.issue), catOf)[0] || null,
    };
  });
  const zoneRanking = zones.filter((z) => z.total > 0)
    .map((z) => ({ zone: z.zone, total: z.total, resolved: z.resolved, solvedPct: pct(z.resolved, z.total) }))
    .sort((a, b) => (b.solvedPct - a.solvedPct) || (b.total - a.total));
  const mappedRaised = heatDivisions.reduce((n, d) => n + d.raised, 0);
  const heatmap = {
    totals: { raised: items.length, solved: solvedItems.length, unresolved: unresolvedItems.length },
    divisions: heatDivisions,
    mappedRaised,
    unmappedRaised: items.length - mappedRaised,
    topRaised: topCats(items),
    topSolved: topCats(solvedItems),
    topUnresolved: topCats(unresolvedItems),
    zoneRanking,
    bestZone: zoneRanking[0] || null,
    worstZone: zoneRanking.length > 1 ? zoneRanking[zoneRanking.length - 1] : null,
  };

  const priorities = ['P1', 'P2', 'P3', 'P4'].map((priority) => ({
    label: priority,
    total: items.filter(({ issue }) => issue.priority_scale === priority).length,
    open: items.filter(({ issue, evaluation }) => issue.priority_scale === priority && evaluation.open).length,
  }));

  // Event-based daily flow. A response or completion is counted on the day it
  // happened, not on the day the issue was raised.
  const trend = [];
  const trendDays = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = dhakaDay(nowMs - i * DAY);
    trendDays.push(day);
    trend.push({ date: day, submitted: 0, picked: 0, responded: 0, resolved: 0 });
  }
  const trendIndex = new Map(trendDays.map((d, i) => [d, i]));
  for (const { issue, evaluation } of items) {
    const submitted = trendIndex.get(dhakaDay(issue.submitted_at));
    if (submitted != null) trend[submitted].submitted++;
    for (const [stamp, key] of [[evaluation.businessPick.doneAt, 'picked'], [evaluation.firstComment.doneAt, 'responded'], [evaluation.completionAt, 'resolved']]) {
      if (!stamp) continue;
      const at = trendIndex.get(dhakaDay(stamp));
      if (at != null) trend[at][key]++;
    }
  }

  const hubMap = new Map();
  for (const item of items) {
    const key = item.issue.concern_hub || 'Unspecified';
    if (!hubMap.has(key)) hubMap.set(key, []);
    hubMap.get(key).push(item);
  }
  const hubPerf = [...hubMap.entries()].map(([hub, hr]) => {
    const info = hubInfo.get(hub) || {};
    const hrRules = rulesFor(hr);
    const respDurations = hr
      .filter(({ issue }) => issue.issue_response_datetime)
      .map(({ issue }) => durationHours(issue.submitted_at, issue.issue_response_datetime))
      .filter((v) => v != null);
    const compDurations = hr
      .map(({ issue }) => durationHours(issue.submitted_at, issue.completed_at))
      .filter((v) => v != null);
    return {
      hub,
      zone: info.zone || hr[0]?.issue.zone || null,
      division: info.division || hr[0]?.issue.division || null,
      regionalLead: info.regional_lead || hr[0]?.issue.regional_lead || null,
      total: hr.length,
      open: hr.filter(isOpen).length,
      resolved: hr.filter(isResolved).length,
      resolvedPct: pct(hr.filter(isResolved).length, hr.length),
      p1Open: hr.filter(({ issue, evaluation }) => issue.priority_scale === 'P1' && evaluation.open).length,
      medianResponseHours: hrRules.firstComment.medianHours,
      avgResponseHours: round1(mean(respDurations)),
      responded: respDurations.length,
      avgCompletionHours: round1(mean(compDurations)),
      completed: compDurations.length,
      responseSlaPct: hrRules.firstComment.onTimePct,
      breaches: hr.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
      rules: hrRules,
    };
  }).sort((a, b) => b.total - a.total || a.hub.localeCompare(b.hub));

  // Hub league (metrics #5/#6): qualified hubs ranked by median first-comment
  // response — top10 fastest first, bottom10 slowest first. Volume shown alongside.
  const leagueQualified = hubPerf.filter((h) => h.total >= HUB_LEAGUE_MIN && h.medianResponseHours != null);
  const bestFirst = [...leagueQualified].sort((a, b) => a.medianResponseHours - b.medianResponseHours || b.total - a.total);
  const worstFirst = [...leagueQualified].sort((a, b) => b.medianResponseHours - a.medianResponseHours || b.total - a.total);
  const hubLeague = {
    minVolume: HUB_LEAGUE_MIN,
    qualified: leagueQualified.length,
    top: bestFirst.slice(0, 10),
    bottom: worstFirst.slice(0, 10),
  };

  const weekMemo = new Map();
  const weekOf = (issue) => {
    let w = weekMemo.get(issue);
    if (w === undefined) {
      w = isoWeekKey(issue.submitted_at);
      weekMemo.set(issue, w);
    }
    return w;
  };
  const teamNames = [...new Set(users.flatMap((u) => u.teams || []))].sort();
  const emailTeams = new Map(users.map((u) => [u.email, u.teams || []]));
  const weeks = [isoWeekKey(nowMs - 7 * DAY), isoWeekKey(nowMs)];
  const teams = teamNames.map((team) => {
    const members = users.filter((u) => (u.teams || []).includes(team));
    const memberEmails = new Set(members.map((m) => m.email));
    const tr = items.filter(({ issue }) => memberEmails.has(issue.email));
    const trRules = rulesFor(tr);
    const lead = users.find((u) => u.role === 'team_lead' && (u.teams || []).includes(team));
    const cmLead = users.find((u) => u.role === 'cm_lead' && (u.teams || []).includes(team));
    return {
      team,
      lead: (lead || cmLead)?.display_name || null,
      members: members.length,
      issues: tr.length,
      open: tr.filter(isOpen).length,
      resolved: tr.filter(isResolved).length,
      resolvedPct: pct(tr.filter(isResolved).length, tr.length),
      p1Open: tr.filter(({ issue, evaluation }) => issue.priority_scale === 'P1' && evaluation.open).length,
      medianResponseHours: trRules.firstComment.medianHours,
      responseSlaPct: trRules.firstComment.onTimePct,
      breaches: tr.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
      unpicked: tr.filter(({ evaluation }) => ['pending', 'overdue'].includes(evaluation.businessPick.bucket)).length,
      issuesPerMember: members.length ? round1(tr.length / members.length) : null,
      weekly: weeks.map((w) => tr.filter(({ issue }) => weekOf(issue) === w).length),
      weeklyDetail: weeks.map((w) => {
        const wr = tr.filter(({ issue }) => weekOf(issue) === w);
        const wrRules = rulesFor(wr);
        return {
          week: w, issues: wr.length, resolved: wr.filter(isResolved).length,
          resolvedPct: pct(wr.filter(isResolved).length, wr.length),
          responseSlaPct: wrRules.firstComment.onTimePct,
        };
      }),
      rules: trRules,
      people: members.map((m) => {
        const mr = tr.filter(({ issue }) => issue.email === m.email);
        const mrRules = rulesFor(mr);
        const res = mr.filter(isResolved).length;
        return {
          email: m.email, name: m.display_name || m.email, role: m.role,
          issues: mr.length, open: mr.filter(isOpen).length, resolved: res, resolvedPct: pct(res, mr.length),
          responseSlaPct: mrRules.firstComment.onTimePct, breaches: mr.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
          p1Open: mr.filter(({ issue, evaluation }) => issue.priority_scale === 'P1' && evaluation.open).length,
          unpicked: mr.filter(({ evaluation }) => ['pending', 'overdue'].includes(evaluation.businessPick.bucket)).length,
          rules: mrRules,
        };
      }).sort((a, b) => b.issues - a.issues || a.name.localeCompare(b.name)),
    };
  }).sort((a, b) => b.issues - a.issues);
  const unmapped = items.filter(({ issue }) => !emailTeams.has(issue.email)).length;

  const PRI = { P1: 0, P2: 1, P3: 2, P4: 3 };
  const attentionAll = items.filter(({ evaluation }) => hasCurrentBreach(evaluation)).map(({ issue, evaluation }) => {
    const [key, kind] = primaryBreach(evaluation);
    const rule = key.split('.').reduce((v, k) => v[k], evaluation);
    return {
      issue_id: issue.issue_id, zone: issue.zone, concern_hub: issue.concern_hub, issue_category: issue.issue_category,
      priority_scale: issue.priority_scale || null, channel: issue.channel || null,
      kind,
      reasons: currentBreachReasons(evaluation),
      ageH: round1(hoursBetween(issue.submitted_at, nowMs)),
      overdueH: round1(overdueHours(rule, nowMs)),
      slaDays: evaluation.resolution.days,
      nextAction: nextActionFor(key, issue),
    };
  }).sort((a, b) => (PRI[a.priority_scale] ?? 9) - (PRI[b.priority_scale] ?? 9) || b.overdueH - a.overdueH);
  const attention = attentionAll.slice(0, 8);

  const recent = [...items]
    .sort((a, b) => ms(b.issue.submitted_at) - ms(a.issue.submitted_at))
    .slice(0, 10)
    .map(({ issue, evaluation }) => ({
      issue_id: issue.issue_id, submitted_at: issue.submitted_at, zone: issue.zone, concern_hub: issue.concern_hub,
      issue_category: issue.issue_category, priority_scale: issue.priority_scale, issue_status: issue.issue_status,
      ops_issue_status: issue.ops_issue_status, ops_status: issue.ops_status, channel: issue.channel,
      completed: evaluation.completed,
    }));

  const openDays = (issue) => Math.floor(hoursBetween(issue.submitted_at, nowMs) / 24);
  const ageing = [
    { label: '0–1 day', count: items.filter(({ issue, evaluation }) => evaluation.open && openDays(issue) < 2).length },
    { label: '2–4 days', count: items.filter(({ issue, evaluation }) => evaluation.open && openDays(issue) >= 2 && openDays(issue) < 5).length },
    { label: '5+ days', count: items.filter(({ issue, evaluation }) => evaluation.open && openDays(issue) >= 5).length },
  ];

  // Every issue in the cohort, not only Closed ones: the tracker closes an issue only on
  // Resolved / Auto Resolved, so a Closed-only base can never show the other outcomes.
  const fbCount = (label) => items.filter(({ issue }) => (label === 'No feedback yet' ? !FEEDBACK_OUTCOMES.includes(issue.kam_feedback_status) : issue.kam_feedback_status === label)).length;
  const feedbackOutcomes = {
    total: items.length,
    given: items.length - fbCount('No feedback yet'),
    items: [...FEEDBACK_OUTCOMES, 'No feedback yet'].map((label) => ({ label, count: fbCount(label), pct: pct(fbCount(label), items.length) })),
  };

  const closedList = items.filter(({ evaluation }) => !evaluation.open);
  const closeH = closedList.filter(({ issue }) => issue.updated_at).map(({ issue }) => hoursBetween(issue.submitted_at, issue.updated_at));
  const resH = items.filter(({ issue, evaluation }) => evaluation.completed && issue.updated_at).map(({ issue }) => hoursBetween(issue.submitted_at, issue.updated_at));
  const resolvedNotClosed = items.filter(({ evaluation }) => evaluation.completed && evaluation.open).length;
  const reescalatedCount = items.filter(({ issue }) => (issue.times_issue_escalated || 0) > 0 || !!issue.reference_issue_id).length;
  const lifecycle = {
    responseRatePct: kpi.responseSlaPct,
    medianResponseHours: kpi.medianResponseHours,
    pickRatePct: kpi.pickSlaPct,
    medianPickHours: kpi.medianPickHours,
    resolutionRatePct: kpi.resolvedPct,
    medianResolutionHours: round1(median(resH)),
    closingRatePct: pct(closedList.length, items.length),
    medianCloseHours: round1(median(closeH)),
    resolvedNotClosed,
    reescalatedCount,
    reescalatedPct: pct(reescalatedCount, items.length),
  };

  // Per-KAM performance (grouped by raiser email, matched with users_roles display_name).
  // Metric #1: avg time for the KAM to resolve — feedback_given_at minus submitted_at
  // (end-to-end), with the KAM's own lag after Ops completion as the secondary number.
  const userMap = new Map(users.map((u) => [u.email, u]));
  const kamGroups = new Map();
  for (const item of items) {
    const key = item.issue.email || 'Unknown';
    if (!kamGroups.has(key)) kamGroups.set(key, []);
    kamGroups.get(key).push(item);
  }
  const resolveDurations = [];
  const lagDurations = [];
  for (const { issue } of items) {
    const resolvedH = durationHours(issue.submitted_at, issue.feedback_given_at);
    if (resolvedH != null) {
      resolveDurations.push(resolvedH);
      const lagH = durationHours(issue.completed_at, issue.feedback_given_at);
      if (lagH != null) lagDurations.push(lagH);
    }
  }
  const resolutionTime = {
    count: resolveDurations.length,
    avgResolveHours: round1(mean(resolveDurations)),
    lagCount: lagDurations.length,
    avgKamLagHours: round1(mean(lagDurations)),
  };
  // Cohort-wide versions of metrics #3 and #4 (per-hub numbers live in hubPerf).
  const responseDurations = items
    .map(({ issue }) => durationHours(issue.submitted_at, issue.issue_response_datetime))
    .filter((v) => v != null);
  const completionDurations = items
    .map(({ issue }) => durationHours(issue.submitted_at, issue.completed_at))
    .filter((v) => v != null);
  const responseTime = { count: responseDurations.length, avgResponseHours: round1(mean(responseDurations)) };
  const completionTime = { count: completionDurations.length, avgCompletionHours: round1(mean(completionDurations)) };

  // CM performance — grouped by the CM owner (escalations.cm_owner_email,
  // round-robin at raise). cm_assigned is only the boolean flag behind the CM
  // segment axis, never an owner address.
  const cmGroups = new Map();
  for (const item of items) {
    const key = typeof item.issue.cm_owner_email === 'string' ? item.issue.cm_owner_email : null;
    if (!key) continue;
    if (!cmGroups.has(key)) cmGroups.set(key, []);
    cmGroups.get(key).push(item);
  }
  const cms = [...cmGroups.entries()]
    .map(([email, list]) => {
      const u = userMap.get(email);
      const rHours = list
        .filter(({ issue }) => issue.issue_response_datetime)
        .map(({ issue }) => hoursBetween(issue.submitted_at, issue.issue_response_datetime));
      const cHours = list.map(({ issue }) => durationHours(issue.submitted_at, issue.completed_at)).filter((v) => v != null);
      const res = list.filter(isResolved).length;
      return {
        email,
        name: u?.display_name || email.split('@')[0] || email,
        total: list.length,
        open: list.filter(isOpen).length,
        resolved: res,
        resolvedPct: pct(res, list.length),
        medianResponseHours: round1(median(rHours)),
        avgCompletionHours: round1(mean(cHours)),
        breaches: list.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const kams = [...kamGroups.entries()]
    .map(([email, list]) => {
      const u = userMap.get(email);
      const closed = list.filter(({ evaluation }) => !evaluation.open);
      const fbDone = closed.filter(({ issue }) => FEEDBACK_OUTCOMES.includes(issue.kam_feedback_status)).length;
      const rHours = list.filter(({ issue }) => issue.issue_response_datetime).map(({ issue }) => hoursBetween(issue.submitted_at, issue.issue_response_datetime));
      const kamResolve = list
        .map(({ issue }) => durationHours(issue.submitted_at, issue.feedback_given_at))
        .filter((v) => v != null);
      const kamLag = list
        .map(({ issue }) => (durationHours(issue.submitted_at, issue.feedback_given_at) != null ? durationHours(issue.completed_at, issue.feedback_given_at) : null))
        .filter((v) => v != null);
      return {
        email,
        name: u?.display_name || email.split('@')[0] || email,
        teams: u?.teams || [],
        total: list.length,
        open: list.filter(isOpen).length,
        responded: list.filter(({ issue }) => issue.issue_response_datetime).length,
        responseRatePct: pct(list.filter(({ issue }) => issue.issue_response_datetime).length, list.length),
        medianResponseHours: round1(median(rHours)),
        resolved: list.filter(isResolved).length,
        resolutionRatePct: pct(list.filter(isResolved).length, list.length),
        closed: closed.length,
        closingRatePct: pct(closed.length, list.length),
        breaches: list.filter(({ evaluation }) => hasCurrentBreach(evaluation)).length,
        feedbackDone: fbDone,
        feedbackRatePct: pct(fbDone, closed.length),
        avgResolveHours: round1(mean(kamResolve)),
        avgKamLagHours: round1(mean(kamLag)),
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  return {
    generatedAt: new Date(nowMs).toISOString(),
    sla,
    kpi,
    rules: ruleSummary,
    lifecycle,
    kams,
    cms,
    resolutionTime,
    responseTime,
    completionTime,
    breachTrend: breachTrend(rows, catIndex, nowMs, days),
    zones,
    heatmap,
    channels: countBy(items.map((x) => x.issue), (e) => e.channel),
    statuses: countBy(items.map((x) => x.issue), (e) => e.ops_issue_status || e.ops_status || 'New'),
    categories: countBy(items.map((x) => x.issue), (e) => e.issue_category).slice(0, 8),
    priorities,
    weeks,
    trend,
    ageing,
    feedbackOutcomes,
    hubs: hubPerf,
    hubLeague,
    hubCount: { active: hubs.length, withIssues: hubPerf.length },
    teams,
    unmappedRaisers: unmapped,
    attention,
    attentionTotal: attentionAll.length,
    recent,
    dataQuality: {
      invalidRows,
      cmPickMissing: items.filter(({ issue, evaluation }) => issue.cm_assigned && evaluation.cmPick.bucket === 'unknown').length,
      completionTimeMissing: items.filter(({ evaluation }) => evaluation.completed && evaluation.resolution.bucket === 'unknown').length,
      feedbackTimeMissing: ruleSummary.feedback.unknown,
    },
    meta: { rows: items.length, users: users.length },
  };
}

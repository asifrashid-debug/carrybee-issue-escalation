// Pure analytics for Dashboard / Analytics / HUB Performance / Team Performance.
// Input: escalation rows, users_roles rows, hub_master rows. No I/O here.

import { indexCategories, resolutionCheck, resolutionSla, DEFAULT_RESOLUTION_HOURS } from './categorySla.js';
import { FEEDBACK_OUTCOMES } from './feedback.js';
import { HEAT_DIVISIONS } from './bgdDivisionMap.js';

// Spec: first comment within 2h of being raised (breach past 2h). Pick 4h kept as an informational metric.
// Resolution: per category, sub category and zone (days, see lib/categorySla.js). 72h is the default when none is set.
export const SLA = { pickHours: 4, responseHours: 2, resolutionHours: DEFAULT_RESOLUTION_HOURS };
const TZ = 'Asia/Dhaka';
const ZONES = ['ISD', 'OSD', 'CTG'];
export { HEAT_DIVISIONS }; // Bangladesh divisions, as hub_master.division spells them (lib/bgdDivisionMap.js)

// Milliseconds for a timestamp. Strings use Date.parse (same result as new Date(x).getTime(), no allocation).
const ms = (x) => (typeof x === 'string' ? Date.parse(x) : new Date(x).getTime());
const hoursBetween = (a, b) => (ms(b) - ms(a)) / 3600000;
const round1 = (n) => (n == null || Number.isNaN(n) ? null : Math.round(n * 10) / 10);
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ISO-8601 week label such as "2026 W46", using the Dhaka wall clock (fixed +06:00).
export function isoWeekKey(date) {
  const d = new Date(new Date(date).getTime() + 6 * 3600000);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const doy = Math.floor((thu - Date.UTC(thu.getUTCFullYear(), 0, 1)) / 86400000) + 1;
  return `${thu.getUTCFullYear()} W${String(Math.ceil(doy / 7)).padStart(2, '0')}`;
}

// Built once: constructing Intl.DateTimeFormat per call was the main cost of computeAnalytics.
const DHAKA_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export function dhakaDay(date) {
  // en-CA gives YYYY-MM-DD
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

// Breach count as it stood at time `at`, using the same rules as the live breach count.
// Open at that time: not closed by then. An issue closed since is treated as closed at its last update (updated_at),
// so it still counts as open before that update. Commented by then: first comment on or before that time.
export function breachesAt(rows, catIndex, at) {
  const t = new Date(at).getTime();
  let n = 0;
  for (const e of rows) {
    const raised = new Date(e.submitted_at).getTime();
    if (!(raised <= t)) continue;
    const updated = e.updated_at ? new Date(e.updated_at).getTime() : raised;
    const issueOpen = e.issue_status !== 'Closed' || updated > t;
    const resolvedByT = e.ops_issue_status === 'Resolved' && updated <= t;
    const commented = !!e.issue_response_datetime && new Date(e.issue_response_datetime).getTime() <= t;
    const commentBreach = issueOpen && !commented && (t - raised) / 3600000 > SLA.responseHours;
    const dueMs = raised + resolutionSla(catIndex, e).hours * 3600000;
    const resBreach = issueOpen && !resolvedByT && t > dueMs;
    if (commentBreach || resBreach) n++;
  }
  return n;
}

// Past SLA trend: breaches now, a week ago (delta), and one point per day for the last `days` days (the last point is now).
// Same rules as breachesAt, with the dates parsed once per row instead of once per time point.
// A missing or invalid response time is Infinity, so it never counts as commented (same as the original check).
function prepBreach(rows, catIndex) {
  return rows.map((e) => {
    const raised = new Date(e.submitted_at).getTime();
    return {
      raised,
      updated: e.updated_at ? new Date(e.updated_at).getTime() : raised,
      closed: e.issue_status === 'Closed',
      opsResolved: e.ops_issue_status === 'Resolved',
      responded: e.issue_response_datetime ? new Date(e.issue_response_datetime).getTime() : Infinity,
      dueMs: raised + resolutionSla(catIndex, e).hours * 3600000,
    };
  });
}

function countBreachesAt(pre, t) {
  let n = 0;
  for (const p of pre) {
    if (!(p.raised <= t)) continue;
    const issueOpen = !p.closed || p.updated > t;
    const resolvedByT = p.opsResolved && p.updated <= t;
    const commented = p.responded <= t;
    const commentBreach = issueOpen && !commented && (t - p.raised) / 3600000 > SLA.responseHours;
    const resBreach = issueOpen && !resolvedByT && t > p.dueMs;
    if (commentBreach || resBreach) n++;
  }
  return n;
}

export function breachTrend(rows, catIndex, now, days = 14) {
  const nowMs = new Date(now).getTime();
  const DAY = 24 * 3600000;
  const pre = prepBreach(rows, catIndex);
  const nowCount = countBreachesAt(pre, nowMs);
  const lastWeek = countBreachesAt(pre, nowMs - 7 * DAY);
  const daily = [];
  for (let k = days - 1; k >= 0; k--) daily.push(countBreachesAt(pre, nowMs - k * DAY));
  return { now: nowCount, lastWeek, delta: nowCount - lastWeek, daily };
}

export function computeAnalytics({ escalations = [], users = [], hubs = [], categories = [], now = new Date(), days = 14, sla = SLA }) {
  const rows = escalations.filter((e) => !e.is_archived);
  const nowMs = new Date(now).getTime();
  const isOpen = (e) => e.issue_status !== 'Closed';
  const isResolved = (e) => e.ops_issue_status === 'Resolved';
  const hubInfo = new Map(hubs.map((h) => [h.hub_name, h]));
  const pickH = rows.filter((e) => e.issue_pick_time).map((e) => hoursBetween(e.submitted_at, e.issue_pick_time));
  const respH = rows.filter((e) => e.issue_response_datetime).map((e) => hoursBetween(e.submitted_at, e.issue_response_datetime));
  // Spec SLA breach: open issue with no first comment (issue_response_datetime) more than 2h after being raised.
  const breachRowMemo = new Map();
  const breachRow = (e) => {
    let v = breachRowMemo.get(e);
    if (v === undefined) {
      v = isOpen(e) && !e.issue_response_datetime && hoursBetween(e.submitted_at, nowMs) > sla.responseHours;
      breachRowMemo.set(e, v);
    }
    return v;
  };
  // Resolution breach: open past the category SLA days for the issue's zone (lib/categorySla.js).
  const catIndex = indexCategories(categories);
  const resMemo = new Map();
  const resCheck = (e) => {
    let r = resMemo.get(e);
    if (r === undefined) {
      r = resolutionCheck(e, catIndex, nowMs);
      resMemo.set(e, r);
    }
    return r;
  };
  const resBreach = (e) => resCheck(e).breach;
  // Any breach counts everywhere: no first comment in time, or resolution past the category SLA.
  const anyBreach = (e) => breachRow(e) || resBreach(e);

  // First-comment SLA share. Denominator = issues that have a first comment + open breaches
  // (raised more than responseHours ago with no comment). Awaiting issues still inside the window are excluded.
  const responseShare = (list) => {
    const responded = list.filter((e) => e.issue_response_datetime);
    const ok = responded.filter((e) => hoursBetween(e.submitted_at, e.issue_response_datetime) <= sla.responseHours).length;
    return pct(ok, responded.length + list.filter(breachRow).length);
  };

  const kpi = {
    total: rows.length,
    open: rows.filter(isOpen).length,
    unpicked: rows.filter((e) => !e.issue_pick_time).length,
    awaitingResponse: rows.filter((e) => isOpen(e) && !e.issue_response_datetime).length,
    resolved: rows.filter(isResolved).length,
    // Funnel Resolved stage: ops Resolved, or Closed (a Closed issue counts as resolved).
    funnelResolved: rows.filter((e) => isResolved(e) || e.issue_status === 'Closed').length,
    p1Open: rows.filter((e) => e.priority_scale === 'P1' && isOpen(e)).length,
    breaches: rows.filter(anyBreach).length,
    commentBreaches: rows.filter(breachRow).length,
    resolutionBreaches: rows.filter(resBreach).length,
    resolvedPct: pct(rows.filter(isResolved).length, rows.length),
    medianPickHours: round1(median(pickH)),
    pickSlaPct: pct(pickH.filter((h) => h <= sla.pickHours).length, pickH.length),
    medianResponseHours: round1(median(respH)),
    responseSlaPct: responseShare(rows),
    picked: rows.filter((e) => e.issue_pick_time).length,
    responded: rows.filter((e) => e.issue_response_datetime).length,
    closed: rows.filter((e) => e.issue_status === 'Closed').length,
    olderThan2d: rows.filter((e) => isOpen(e) && hoursBetween(e.submitted_at, nowMs) > 48).length,
    p2Open: rows.filter((e) => e.priority_scale === 'P2' && isOpen(e)).length,
  };

  const zones = ZONES.map((z) => {
    const zr = rows.filter((e) => e.zone === z);
    const zrh = zr.filter((e) => e.issue_response_datetime).map((e) => hoursBetween(e.submitted_at, e.issue_response_datetime));
    return {
      zone: z, total: zr.length, open: zr.filter(isOpen).length, resolved: zr.filter(isResolved).length,
      p1Open: zr.filter((e) => e.priority_scale === 'P1' && isOpen(e)).length,
      breaches: zr.filter(anyBreach).length,
      resolutionBreaches: zr.filter(resBreach).length,
      responseSlaPct: responseShare(zr),
      medianResponseHours: round1(median(zrh)),
    };
  });

  // Division heat map. Raised = every issue in the range. Solved = ops Resolved (same as the Resolved KPI).
  // Unresolved = everything not Resolved. Top lists are by issue category.
  const catOf = (e) => e.issue_category;
  const solvedRows = rows.filter(isResolved);
  const unresolvedRows = rows.filter((e) => !isResolved(e));
  const topCats = (rs, n = 5) => countBy(rs, catOf).slice(0, n).map((c) => ({ ...c, pct: pct(c.count, rs.length) }));
  const heatDivisions = HEAT_DIVISIONS.map((d) => {
    const dr = rows.filter((e) => e.division === d);
    const ds = dr.filter(isResolved);
    const du = dr.filter((e) => !isResolved(e));
    return {
      division: d, raised: dr.length, solved: ds.length, unresolved: du.length,
      solvedPct: pct(ds.length, dr.length),
      topRaised: countBy(dr, catOf)[0] || null,
      topSolved: countBy(ds, catOf)[0] || null,
      topUnresolved: countBy(du, catOf)[0] || null,
    };
  });
  // Best and worst zone: share of the zone's issues that are Resolved (zones with no issues are left out).
  const zoneRanking = zones.filter((z) => z.total > 0)
    .map((z) => ({ zone: z.zone, total: z.total, resolved: z.resolved, solvedPct: pct(z.resolved, z.total) }))
    .sort((a, b) => (b.solvedPct - a.solvedPct) || (b.total - a.total));
  const heatmap = {
    totals: { raised: rows.length, solved: solvedRows.length, unresolved: unresolvedRows.length },
    divisions: heatDivisions,
    mappedRaised: heatDivisions.reduce((n, d) => n + d.raised, 0),
    unmappedRaised: rows.length - heatDivisions.reduce((n, d) => n + d.raised, 0),
    topRaised: topCats(rows),
    topSolved: topCats(solvedRows),
    topUnresolved: topCats(unresolvedRows),
    zoneRanking,
    bestZone: zoneRanking[0] || null,
    worstZone: zoneRanking.length > 1 ? zoneRanking[zoneRanking.length - 1] : null,
  };

  // Priority mix: all issues and open issues per priority scale (P1 to P4).
  const priorities = ['P1', 'P2', 'P3', 'P4'].map((p) => ({
    label: p,
    total: rows.filter((e) => e.priority_scale === p).length,
    open: rows.filter((e) => e.priority_scale === p && isOpen(e)).length,
  }));

  // Daily trend (Dhaka days), last `days` days ending today.
  const trend = [];
  const todayMs = nowMs;
  // Group rows by Dhaka day once, instead of re-filtering every row for every day.
  const rowsByDay = new Map();
  for (const e of rows) {
    const k = dhakaDay(e.submitted_at);
    if (!rowsByDay.has(k)) rowsByDay.set(k, []);
    rowsByDay.get(k).push(e);
  }
  for (let i = days - 1; i >= 0; i--) {
    const day = dhakaDay(todayMs - i * 86400000);
    const dayRows = rowsByDay.get(day) || [];
    trend.push({
      date: day,
      submitted: dayRows.length,
      picked: dayRows.filter((e) => e.issue_pick_time).length,
      responded: dayRows.filter((e) => e.issue_response_datetime).length,
    });
  }

  // Hub performance
  const hubMap = new Map();
  for (const e of rows) {
    const key = e.concern_hub || 'Unspecified';
    if (!hubMap.has(key)) hubMap.set(key, []);
    hubMap.get(key).push(e);
  }
  const hubPerf = [...hubMap.entries()].map(([hub, hr]) => {
    const info = hubInfo.get(hub) || {};
    const rh = hr.filter((e) => e.issue_response_datetime).map((e) => hoursBetween(e.submitted_at, e.issue_response_datetime));
    return {
      hub,
      zone: info.zone || hr[0]?.zone || null,
      division: info.division || hr[0]?.division || null,
      regionalLead: info.regional_lead || hr[0]?.regional_lead || null,
      total: hr.length,
      open: hr.filter(isOpen).length,
      resolved: hr.filter(isResolved).length,
      resolvedPct: pct(hr.filter(isResolved).length, hr.length),
      p1Open: hr.filter((e) => e.priority_scale === 'P1' && isOpen(e)).length,
      medianResponseHours: round1(median(rh)),
      responseSlaPct: responseShare(hr),
      breaches: hr.filter(anyBreach).length,
    };
  }).sort((a, b) => b.total - a.total || a.hub.localeCompare(b.hub));

  // Team performance: a team's issues = issues raised by members whose users_roles.teams includes it.
  const weekMemo = new Map();
  const weekOf = (e) => {
    let w = weekMemo.get(e);
    if (w === undefined) {
      w = isoWeekKey(e.submitted_at);
      weekMemo.set(e, w);
    }
    return w;
  };
  const teamNames = [...new Set(users.flatMap((u) => u.teams || []))].sort();
  const emailTeams = new Map(users.map((u) => [u.email, u.teams || []]));
  // Weekly submissions for the last two ISO weeks (previous week, current week), Dhaka time.
  const weeks = [isoWeekKey(nowMs - 7 * 86400000), isoWeekKey(nowMs)];
  const teams = teamNames.map((t) => {
    const members = users.filter((u) => (u.teams || []).includes(t));
    const memberEmails = new Set(members.map((m) => m.email));
    const tr = rows.filter((e) => memberEmails.has(e.email));
    const weekly = weeks.map((w) => tr.filter((e) => weekOf(e) === w).length);
    const rh = tr.filter((e) => e.issue_response_datetime).map((e) => hoursBetween(e.submitted_at, e.issue_response_datetime));
    const lead = users.find((u) => u.role === 'team_lead' && (u.teams || []).includes(t));
    const cmLead = users.find((u) => u.role === 'cm_lead' && (u.teams || []).includes(t));
    return {
      team: t,
      lead: (lead || cmLead)?.display_name || null,
      members: members.length,
      issues: tr.length,
      open: tr.filter(isOpen).length,
      resolved: tr.filter(isResolved).length,
      resolvedPct: pct(tr.filter(isResolved).length, tr.length),
      p1Open: tr.filter((e) => e.priority_scale === 'P1' && isOpen(e)).length,
      medianResponseHours: round1(median(rh)),
      responseSlaPct: responseShare(tr),
      breaches: tr.filter(anyBreach).length,
      unpicked: tr.filter((e) => isOpen(e) && !e.issue_pick_time).length,
      issuesPerMember: members.length ? round1(tr.length / members.length) : null,
      weekly,
      // Per ISO week (previous, current): volume, resolved and first-comment share. Used for improving/lagging.
      weeklyDetail: weeks.map((w) => {
        const wr = tr.filter((e) => weekOf(e) === w);
        return { week: w, issues: wr.length, resolved: wr.filter(isResolved).length, resolvedPct: pct(wr.filter(isResolved).length, wr.length), responseSlaPct: responseShare(wr) };
      }),
      // Individual performance: issues each member raised (by raiser email), most issues first.
      people: members.map((m) => {
        const mr = tr.filter((e) => e.email === m.email);
        const res = mr.filter(isResolved).length;
        return {
          email: m.email, name: m.display_name || m.email, role: m.role,
          issues: mr.length, open: mr.filter(isOpen).length, resolved: res, resolvedPct: pct(res, mr.length),
          responseSlaPct: responseShare(mr), breaches: mr.filter(anyBreach).length,
          p1Open: mr.filter((e) => e.priority_scale === 'P1' && isOpen(e)).length,
          unpicked: mr.filter((e) => isOpen(e) && !e.issue_pick_time).length,
        };
      }).sort((a, b) => b.issues - a.issues || a.name.localeCompare(b.name)),
    };
  }).sort((a, b) => b.issues - a.issues);
  const unmapped = rows.filter((e) => !emailTeams.has(e.email)).length;

  // Exception list: open issues past pick or response SLA, most urgent first (P1 before P4, then most overdue).
  const PRI = { P1: 0, P2: 1, P3: 2, P4: 3 };
  const attentionAll = rows.filter(anyBreach).map((e) => {
    const ageH = hoursBetween(e.submitted_at, nowMs);
    const picked = !!e.issue_pick_time;
    const comment = breachRow(e);
    const res = resCheck(e);
    return {
      issue_id: e.issue_id, zone: e.zone, concern_hub: e.concern_hub, issue_category: e.issue_category,
      priority_scale: e.priority_scale || null, channel: e.channel || null,
      kind: comment ? 'No comment' : 'Resolution overdue',
      ageH: round1(ageH), overdueH: round1(comment ? ageH - sla.responseHours : res.overdueH),
      slaDays: res.days,
      nextAction: comment ? (picked ? 'CM followup due' : 'Hub incharge to pick and comment') : 'Resolve or update ops status',
    };
  }).sort((a, b) => (PRI[a.priority_scale] ?? 9) - (PRI[b.priority_scale] ?? 9) || b.overdueH - a.overdueH);
  const attention = attentionAll.slice(0, 8);
  const attentionTotal = attentionAll.length;

  const subMemo = new Map();
  const subMs = (e) => {
    let t = subMemo.get(e);
    if (t === undefined) {
      t = new Date(e.submitted_at).getTime();
      subMemo.set(e, t);
    }
    return t;
  };
  const recent = [...rows]
    .sort((a, b) => subMs(b) - subMs(a))
    .slice(0, 10)
    .map((e) => ({ issue_id: e.issue_id, submitted_at: e.submitted_at, zone: e.zone, concern_hub: e.concern_hub, issue_category: e.issue_category, priority_scale: e.priority_scale, issue_status: e.issue_status, ops_issue_status: e.ops_issue_status, channel: e.channel }));

  // Ageing of open cases: whole days since submission. 0–1 day = under 2 days; 2–4 days = 2 to under 5; 5+ days = 5 or more.
  const openDays = (e) => Math.floor(hoursBetween(e.submitted_at, nowMs) / 24);
  const ageing = [
    { label: '0–1 day', count: rows.filter((e) => isOpen(e) && openDays(e) < 2).length },
    { label: '2–4 days', count: rows.filter((e) => isOpen(e) && openDays(e) >= 2 && openDays(e) < 5).length },
    { label: '5+ days', count: rows.filter((e) => isOpen(e) && openDays(e) >= 5).length },
  ];

  // Feedback outcomes: share of closed cases by KAM feedback result. Anything not in the outcome list counts as no feedback yet.
  const closedRows = rows.filter((e) => e.issue_status === 'Closed');
  const fbCount = (label) =>
    closedRows.filter((e) => (label === 'No feedback yet' ? !FEEDBACK_OUTCOMES.includes(e.kam_feedback_status) : e.kam_feedback_status === label)).length;
  const feedbackOutcomes = {
    closed: closedRows.length,
    items: [...FEEDBACK_OUTCOMES, 'No feedback yet'].map((label) => ({ label, count: fbCount(label), pct: pct(fbCount(label), closedRows.length) })),
  };

  const closedList = rows.filter((e) => !isOpen(e));
  const closeH = closedList.filter((e) => e.updated_at).map((e) => hoursBetween(e.submitted_at, e.updated_at));
  const resH = rows.filter((e) => isResolved(e) && e.updated_at).map((e) => hoursBetween(e.submitted_at, e.updated_at));
  const resolvedNotClosed = rows.filter((e) => isResolved(e) && isOpen(e)).length;
  const reescalatedCount = rows.filter((e) => (e.times_issue_escalated || 0) > 0 || !!e.reference_issue_id).length;
  const lifecycle = {
    responseRatePct: kpi.responseSlaPct,
    medianResponseHours: kpi.medianResponseHours,
    pickRatePct: kpi.pickSlaPct,
    medianPickHours: kpi.medianPickHours,
    resolutionRatePct: kpi.resolvedPct,
    medianResolutionHours: round1(median(resH)),
    closingRatePct: pct(closedList.length, rows.length),
    medianCloseHours: round1(median(closeH)),
    resolvedNotClosed,
    reescalatedCount,
    reescalatedPct: pct(reescalatedCount, rows.length),
  };

  // Per-KAM performance (grouped by raiser email, matched with users_roles display_name).
  const userMap = new Map(users.map((u) => [u.email, u]));
  const kamGroups = new Map();
  for (const e of rows) {
    const key = e.email || 'Unknown';
    if (!kamGroups.has(key)) kamGroups.set(key, []);
    kamGroups.get(key).push(e);
  }
  const kams = [...kamGroups.entries()]
    .map(([email, list]) => {
      const u = userMap.get(email);
      const closed = list.filter((e) => !isOpen(e));
      const fbDone = closed.filter((e) => FEEDBACK_OUTCOMES.includes(e.kam_feedback_status)).length;
      const rHours = list.filter((e) => e.issue_response_datetime).map((e) => hoursBetween(e.submitted_at, e.issue_response_datetime));
      return {
        email,
        name: u?.display_name || email.split('@')[0] || email,
        teams: u?.teams || [],
        total: list.length,
        open: list.filter(isOpen).length,
        responded: list.filter((e) => e.issue_response_datetime).length,
        responseRatePct: responseShare(list),
        medianResponseHours: round1(median(rHours)),
        resolved: list.filter(isResolved).length,
        resolutionRatePct: pct(list.filter(isResolved).length, list.length),
        closed: closed.length,
        closingRatePct: pct(closed.length, list.length),
        breaches: list.filter(anyBreach).length,
        feedbackDone: fbDone,
        feedbackRatePct: pct(fbDone, closed.length),
      };
    })
    .sort((a, b) => b.total - a.total);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    sla,
    kpi,
    lifecycle,
    kams,
    breachTrend: breachTrend(rows, catIndex, nowMs, days),
    zones,
    heatmap,
    channels: countBy(rows, (e) => e.channel),
    statuses: countBy(rows, (e) => e.ops_issue_status || 'New'),
    categories: countBy(rows, (e) => e.issue_category).slice(0, 8),
    priorities,
    weeks,
    trend,
    ageing,
    feedbackOutcomes,
    hubs: hubPerf,
    hubCount: { active: hubs.length, withIssues: hubPerf.length },
    teams,
    unmappedRaisers: unmapped,
    attention,
    attentionTotal,
    recent,
    meta: { rows: rows.length, users: users.length },
  };
}

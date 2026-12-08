import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { computeAnalytics, matchesSegment, SEGMENTS } from '../../../lib/analytics';
import { teamPerformanceView } from '../../../lib/teamScope';
import { requireUser } from '../../../lib/session';
import { loadScope, isVisible } from '../../../lib/visibility';
import { resolveRange, rangeBounds, rangeDays } from '../../../lib/dateRange';
import { fetchAllEscalations } from '../../../lib/escalationsPaging';
import { visibleOpsIssues, withHubZone } from '../../../lib/opsIssues.mjs';
import { buildKamOpsPerformance } from '../../../lib/opsSourceAnalytics.mjs';

export const dynamic = 'force-dynamic';

// Ops-KAM (Ops Issues) columns for the Ops-KAM section. The lifecycle columns need migration 021.

const COLS = 'issue_id,cm_assigned,cm_owner_email,submitted_at,email,channel,zone,concern_hub,division,regional_lead,issue_status,kam_feedback_status,feedback_due_at,feedback_justifications,feedback_given_at,feedback_escalated_at,issue_category,issue_sub_category,priority_scale,issue_pick_time,business_pick_time,pick_due_at,pick_missed,pick_justifications,pick_justify_due_at,pick_escalated_at,issue_response_datetime,ops_issue_status,ops_status,completed_at,is_archived,updated_at';

// Follow-ups are read only for the visible, in-range cohort. Chunking keeps the
// query below PostgREST URL limits while preserving the list's viewer scope.
async function readFollowups(sb, issueIds) {
  const map = new Map();
  const ids = [...new Set(issueIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const { data, error } = await sb.from('followups').select('issue_id,level,done_at').in('issue_id', part);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (!map.has(row.issue_id)) map.set(row.issue_id, []);
      map.get(row.issue_id).push({ level: row.level, done_at: row.done_at });
    }
  }
  return map;
}

// Only the rows inside the chosen date range are read: the route filters to that range anyway (below), and so do
// the Ops-KAM numbers. The read is padded by one day each side, so it can only be looser than the exact filter.
// The list is the same for every viewer (visibility is applied per request), so each window is kept for 30 seconds
// per instance, and at most ESC_CACHE_MAX windows are kept, instead of paging the whole table on every poll.
const ESC_TTL = 30000;
const ESC_CACHE_MAX = 8;
const DAY_MS = 86400000;
const escCache = new Map(); // window key -> { at, rows }

async function readEscalations(sb, win, key) {
  const hit = escCache.get(key);
  if (hit && Date.now() - hit.at < ESC_TTL) return { rows: hit.rows };
  // Pages are requested in parallel after the first page (see lib/escalationsPaging.js).
  const paged = await fetchAllEscalations(sb, COLS, win);
  if (paged.error) return { error: paged.error };
  for (const [k, v] of escCache) if (Date.now() - v.at >= ESC_TTL) escCache.delete(k);
  if (!escCache.has(key) && escCache.size >= ESC_CACHE_MAX) escCache.delete(escCache.keys().next().value);
  escCache.set(key, { at: Date.now(), rows: paged.rows });
  return { rows: paged.rows };
}

// Ops-KAM rows for the dashboard's per-KAM pick/close block (metric #2). The raw
// list is the same for every viewer (visibleOpsIssues runs per request), so one
// 30s window is shared instead of re-reading ops_issues on every poll.
const OPS_TTL = 30000;
const OPS_COLS = 'issue_id,kam_name,hub_name,raised_at,picked_at,closed_at,issue_status';
let opsCache = { at: 0, rows: null };
async function readOpsIssues(sb) {
  if (opsCache.rows && Date.now() - opsCache.at < OPS_TTL) return opsCache.rows;
  const { data, error } = await sb.from('ops_issues').select(OPS_COLS).not('kam_name', 'is', null).order('issue_id');
  if (error) throw new Error(error.message);
  opsCache = { at: Date.now(), rows: data || [] };
  return opsCache.rows;
}

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const now = new Date();
  try {
    const sb = supabaseAdmin();
    // Date range from the calendar (Dhaka days). The trend and ageing end at the range end, or now.
    const qs = new URL(req.url).searchParams;
    const segment = qs.get('segment') || 'all';
    if (!SEGMENTS.includes(segment)) return NextResponse.json({ error: 'segment must be all, kam, mx or cm' }, { status: 400 });
    const range = resolveRange({ key: 'custom', from: qs.get('from'), to: qs.get('to') });
    const rb = rangeBounds(range);
    const win = rb ? { start: rb.start != null ? rb.start - DAY_MS : null, end: rb.end != null ? rb.end + DAY_MS : null } : null;
    const winKey = rb ? `${rb.start ?? ''}|${rb.end ?? ''}` : 'all';
    const esc = await readEscalations(sb, win, winKey);
    if (esc.error) return NextResponse.json({ error: esc.error }, { status: 500 });
    const escalations = esc.rows;
    const [{ data: users, error: uErr }, { data: hubs, error: hErr }, { data: cats, error: cErr }] = await Promise.all([
      sb.from('users_roles').select('email, display_name, role, teams').eq('is_active', true),
      sb.from('hub_master').select('hub_name, zone, division, regional_lead, cluster_lead').eq('is_active', true),
      sb.from('category_master').select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg').eq('side', 'requester').eq('is_active', true),
    ]);
    if (uErr || hErr || cErr) return NextResponse.json({ error: (uErr || hErr || cErr).message }, { status: 500 });
    // Team Performance and HUB Performance show only the issues this viewer can see (same rules as the tracker)
    const scope = await loadScope(sb, session);
    const visible = escalations.filter((e) => isVisible(scope, e));
    const inRange = rb ? visible.filter((e) => { const t = Date.parse(e.submitted_at); return (rb.start == null || t >= rb.start) && (rb.end == null || t < rb.end); }) : visible;
    // Segment switcher (KAM / MX / CM): one filter in front of every aggregate so all panels stay consistent.
    const scoped = segment === 'all' ? inRange : inRange.filter((e) => matchesSegment(e, segment));
    const calcNow = rb?.end != null ? new Date(Math.min(now.getTime(), rb.end)) : now;
    const days = rangeDays(range, calcNow.getTime());
    const followupsByIssue = await readFollowups(sb, scoped.map((e) => e.issue_id));
    // Ops-KAM per-KAM pick/close averages (metric #2). Ops-KAM work is KAM work,
    // so the block is shown for 'all' and 'kam' segments only.
    const view = new URL(req.url).searchParams.get('view');
    // Tracker page (?view=summary): only the KPI tiles, zone/priority bars and the breach trend.
    // The full payload is ~476 KB; this one is a few KB, and it skips the Ops-KAM read entirely.
    if (view === 'summary') {
      const { kpi, zones, priorities, breachTrend } = computeAnalytics({ escalations: scoped, users: users || [], hubs: hubs || [], categories: cats || [], followupsByIssue, now: calcNow, days });
      return NextResponse.json({ mode: 'live', segment, view: 'summary', kpi, zones, priorities, breachTrend });
    }
    let kamOps = null;
    if (segment === 'all' || segment === 'kam') {
      try {
        const opsRows = await readOpsIssues(sb);
        const visibleOps = visibleOpsIssues(session, withHubZone(opsRows, hubs || []));
        const inRangeOps = rb ? visibleOps.filter((i) => {
          const t = Date.parse(i.raised_at);
          return Number.isFinite(t) && (rb.start == null || t >= rb.start) && (rb.end == null || t < rb.end);
        }) : visibleOps;
        kamOps = buildKamOpsPerformance(inRangeOps);
      } catch (e) {
        // The six dashboard metrics stay usable if ops_issues is unreachable.
        console.error('kamOps block failed:', e.message || e);
        kamOps = { total: 0, kams: [], picked: 0, avgPickMins: null, closed: 0, avgCloseHours: null, unavailable: true };
      }
    }
    // Team Performance (?view=teams): each role sees only its own teams / own figures (lib/teamScope.js)
    if (view === 'teams') {
      return NextResponse.json({ mode: 'live', segment, kamOps, ...teamPerformanceView({ session, users: users || [], escalations: scoped, hubs: hubs || [], categories: cats || [], followupsByIssue, now: calcNow, days }) });
    }
    const result = computeAnalytics({ escalations: scoped, users: users || [], hubs: hubs || [], categories: cats || [], followupsByIssue, now: calcNow, days });
    // Team leads and CM leads see only their own team(s) in Team Performance (members and admin keep the full list)
    if (['team_lead', 'cm_lead'].includes(session.role)) {
      const mine = new Set(session.teams || []);
      result.teams = result.teams.filter((t) => mine.has(t.team));
    }
    return NextResponse.json({ mode: 'live', segment, kamOps, ...result });
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 500 });
  }
}

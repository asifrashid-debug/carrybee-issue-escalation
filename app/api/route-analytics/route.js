import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { requireUser } from '../../../lib/session';
import { loadScope, scopeFilter } from '../../../lib/visibility';
import { resolveRange, rangeBounds } from '../../../lib/dateRange';
import { routeListFilter } from '../../../lib/irEscalation.mjs';
import { buildRouteAnalytics, ROUTE_SHEET_ROW } from '../../../lib/routeAnalytics.mjs';
import { indexCategories } from '../../../lib/categorySla.js';
import { mapInBatches, pagesAfterFirst } from '../../../lib/pagination.mjs';

export const dynamic = 'force-dynamic';

const COLUMNS = 'issue_id, email, channel, priority_scale, zone, concern_hub, issue_category, issue_sub_category, submitted_at, issue_status, kam_feedback_status, feedback_due_at, feedback_justifications, feedback_given_at, issue_response_datetime, business_pick_time, cm_assigned, pick_due_at, pick_missed, pick_justifications, pick_justify_due_at, ops_issue_status, ops_status, completed_at, updated_at, validation, route_central_sort, route_tnl, central_sort_sheet_row, tnl_sheet_row';
const PAGE = 1000;

async function readFollowups(sb, issueIds) {
  const map = new Map();
  const ids = [...new Set(issueIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await sb.from('followups').select('issue_id,level,done_at').in('issue_id', ids.slice(i, i + 500));
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (!map.has(row.issue_id)) map.set(row.issue_id, []);
      map.get(row.issue_id).push({ level: row.level, done_at: row.done_at });
    }
  }
  return map;
}

// GET /api/route-analytics?route=central_sort|tnl&range=7d&zone=ISD  (or &from=YYYY-MM-DD&to=YYYY-MM-DD)
// Analytics over every issue ticked for the route that the viewer may see (same visibility and date rules as the list).
// Reads all matching rows in pages, so counts are not capped at the list page size.
export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const { searchParams } = new URL(req.url);
  const route = searchParams.get('route');
  if (!ROUTE_SHEET_ROW[route]) return NextResponse.json({ error: 'route must be central_sort or tnl' }, { status: 400 });

  const sb = supabaseAdmin();
  const from = searchParams.get('from') || '';
  const to = searchParams.get('to') || '';
  const range = resolveRange(from || to ? { key: 'custom', from, to } : { key: searchParams.get('range') || 'all' });
  const rb = rangeBounds(range);
  const listRoute = routeListFilter(route);
  const scope = await loadScope(sb, session);
  const zone = searchParams.get('zone');

  const queryPage = (start, withCount = false, head = false) => {
    let q = sb.from('escalations').select(COLUMNS, withCount ? { count: 'exact', head } : undefined).order('issue_id', { ascending: true });
    if (!head) q = q.range(start, start + PAGE - 1);
    q = q.eq(listRoute.column, listRoute.value);
    if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
    if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
    if (zone) q = q.eq('zone', zone);
    if (!scope.all) q = q.or(scopeFilter(scope));
    return q;
  };
  let rows;
  try {
    const first = await queryPage(0);
    if (first.error) return NextResponse.json({ error: first.error.message }, { status: 500 });
    const firstRows = first.data || [];
    let total = firstRows.length;
    let fetchedPages = [];
    if (firstRows.length === PAGE) {
      // Count only once page 1 proves there may be more; overlap the head count with page 2.
      const [counted, secondPage] = await Promise.all([
        queryPage(0, true, true),
        queryPage(PAGE),
      ]);
      if (counted.error) return NextResponse.json({ error: counted.error.message }, { status: 500 });
      if (secondPage.error) return NextResponse.json({ error: secondPage.error.message }, { status: 500 });
      total = counted.count ?? firstRows.length;
      fetchedPages = [secondPage];
    }
    const pages = pagesAfterFirst(total, PAGE).filter((page) => page > 2);
    const rest = await mapInBatches(pages, 4, (page) => queryPage((page - 1) * PAGE));
    const failed = rest.find((result) => result.error);
    if (failed) return NextResponse.json({ error: failed.error.message }, { status: 500 });
    rows = [...firstRows, ...fetchedPages.flatMap((result) => result.data || []), ...rest.flatMap((result) => result.data || [])];
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 500 });
  }

  // Category SLA targets, same source and filter as the list (category_master, requester side, active rows)
  const { data: cats } = await sb.from('category_master').select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg').eq('side', 'requester').eq('is_active', true);
  const now = new Date();
  const followupsByIssue = await readFollowups(sb, rows.map((r) => r.issue_id));
  return NextResponse.json({
    ...buildRouteAnalytics(rows, { route, now, range, catIndex: indexCategories(cats || []), followupsByIssue }),
    range: { key: range.key, from: range.from || '', to: range.to || '' },
    zone: zone || null,
    generated_at: now.toISOString(),
  });
}

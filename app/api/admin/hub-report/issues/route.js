import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../../lib/session';
import { resolveRange, rangeBounds } from '../../../../../lib/dateRange';
import { readAllPages } from '../../../../../lib/pagination.mjs';
import { REPORT_ZONES, UNSPECIFIED_HUB } from '../../../../../lib/hubReport.mjs';
import { buildHubIssuesCsv } from '../../../../../lib/hubDetail.mjs';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Admin & Masters → Hub report → "Issues CSV" (super admin only, same as the report).
// GET ?from&to (Dhaka days; both empty = all time) &zone (All Zones | ISD | CTG | OSD) &hub (optional, one hub).
// Same filters as /api/admin/hub-report: live, non-archived issues raised in the range.
// Returns a CSV with one row per issue, grouped hub-wise, for sharing with the Operations team
// (lib/hubDetail.mjs → buildHubIssuesCsv).
const COLS = 'issue_id,submitted_at,zone,concern_hub,division,regional_lead,consignment_id,merchant_name,kam_name,priority_scale,issue_category,issue_sub_category,issue_details,issue_status,ops_status,kam_feedback_status,final_response,issue_response_datetime,layer1_response,layer1_response_time,layer2_response,layer2_response_time,layer3_response,layer3_response_time,times_issue_escalated,reference_issue_id';

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'hub';

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const hub = String(searchParams.get('hub') || '').trim() || null;
  const zone = String(searchParams.get('zone') || 'All Zones').trim();
  if (zone !== 'All Zones' && !REPORT_ZONES.includes(zone)) {
    return NextResponse.json({ error: 'Pick a zone: All Zones, ISD, CTG or OSD.' }, { status: 400 });
  }
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  if ((from && !to) || (!from && to)) {
    return NextResponse.json({ error: 'Pick both dates or leave both empty (empty = all time).' }, { status: 400 });
  }
  let rb = null;
  if (from && to) {
    rb = rangeBounds(resolveRange({ key: 'custom', from, to }));
    if (!rb) return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
  }
  const sb = supabaseAdmin();
  try {
    const { rows } = await readAllPages((s, e) => {
      let q = sb.from('escalations').select(COLS)
        .eq('is_archived', false)
        .order('issue_id', { ascending: true })
        .range(s, e);
      if (hub) q = hub === UNSPECIFIED_HUB ? q.is('concern_hub', null) : q.eq('concern_hub', hub);
      if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
      if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
      return q;
    });
    const { data: hubInfo, error: hubError } = await sb.from('hub_master')
      .select('hub_name, zone, division, regional_lead');
    if (hubError) throw new Error(hubError.message);
    // A single hub keeps all its issues whatever zone chip is on.
    const { csv, hubs, issues } = buildHubIssuesCsv({ rows, hubInfo: hubInfo || [], zone: hub ? 'All Zones' : zone, hub });
    const scope = hub ? slug(hub) : slug(zone);
    const name = `hub-issues_${from || 'all'}_${to || 'all'}_${scope}.csv`;
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
        'X-Hub-Count': String(hubs),
        'X-Issue-Count': String(issues),
      },
    });
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

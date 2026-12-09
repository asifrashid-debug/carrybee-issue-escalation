import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { resolveRange, rangeBounds } from '../../../../lib/dateRange';
import { readAllPages } from '../../../../lib/pagination.mjs';
import { buildHubReport } from '../../../../lib/hubReport.mjs';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Admin & Masters → Hub Report (super admin only).
// Reads the live, non-archived issues (optionally a submitted_at Dhaka-day range) and returns
// the count/percentage report: zone-wise response and status, ops partition, KAM feedback split,
// per-hub rows, hub-wise blank-layer no-response counts and hub-wise re-escalated counts.
// The pure maths lives in lib/hubReport.mjs.
const COLS = 'issue_id,submitted_at,zone,concern_hub,division,regional_lead,issue_status,ops_status,kam_feedback_status,issue_response_datetime,layer1_response,layer1_response_time,layer2_response,layer3_response,times_issue_escalated,reference_issue_id';

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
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
  try {
    const { rows } = await readAllPages((s, e) => {
      let q = sb.from('escalations').select(COLS)
        .eq('is_archived', false)
        .order('issue_id', { ascending: true })
        .range(s, e);
      if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
      if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
      return q;
    });
    const { data: hubInfo, error: hubError } = await sb.from('hub_master')
      .select('hub_name, zone, division, regional_lead');
    if (hubError) throw new Error(hubError.message);
    const report = buildHubReport({
      rows,
      hubInfo: hubInfo || [],
      range: from && to ? { from, to } : null,
    });
    return NextResponse.json(report);
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

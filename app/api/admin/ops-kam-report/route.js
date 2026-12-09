import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { resolveRange, rangeBounds } from '../../../../lib/dateRange';
import { readAllPages } from '../../../../lib/pagination.mjs';
import { buildOpsKamReport, hasKam } from '../../../../lib/opsKamReport.mjs';
import { withOpsSource, inOpsSourceTab, OPS_SOURCE_TABS } from '../../../../lib/opsIssues.mjs';
import { sourceIds } from '../../../../lib/opsIssueSync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Admin & Masters → Ops-KAM Report (super admin only).
// Reads every ops_issue (optionally a raised_at Dhaka-day range), attaches the zone from
// hub_master and returns the count/percentage report: zone-wise pick/close, closed-vs-open
// buckets, validation split, feedback/validation coverage and per-KAM rows with the
// top/bottom 10 by median time-to-pick. Pure maths: lib/opsKamReport.mjs.
// sheet_spreadsheet_id (the source sheet) decides the HUB / IR / Sort / TNL tab. In this database the
// column is sheet_spreadsheet_id; source_spreadsheet_id exists only in the separate OSD project.
const COLS = 'issue_id,raised_at,picked_at,closed_at,issue_status,validation,kam_feedback,kam_name,hub_name,sheet_spreadsheet_id';
const SOURCES = OPS_SOURCE_TABS.map((t) => t.key); // all, hub, ir, sort, tnl

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  // ?source= limits the report to one source tab (HUB, IR, Sort or TNL); anything else means all.
  const source = SOURCES.includes(searchParams.get('source')) ? searchParams.get('source') : 'all';
  if ((from && !to) || (!from && to)) {
    return NextResponse.json({ error: 'Pick both dates or leave both empty (empty = all time).' }, { status: 400 });
  }
  let rb = null;
  if (from && to) {
    rb = rangeBounds(resolveRange({ key: 'custom', from, to }));
    if (!rb) return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
  }
  try {
    const { rows } = await readAllPages((s, e) => sb.from('ops_issues').select(COLS)
      .order('issue_id', { ascending: true })
      .range(s, e));
    const { data: hubInfo, error: hubError } = await sb.from('hub_master').select('hub_name, zone');
    if (hubError) throw new Error(hubError.message);
    const zoneByHub = new Map((hubInfo || []).map((h) => [h.hub_name, h.zone]));
    const inRange = rows.filter((r) => {
      if (!rb) return true;
      const t = Date.parse(r.raised_at);
      if (Number.isNaN(t)) return false;
      return (rb.start == null || t >= rb.start) && (rb.end == null || t < rb.end);
    });
    const withSource = withOpsSource(inRange, sourceIds());
    // Issues per source in the date range, for the source picker. Issues with no KAM are left out,
    // as they are in the report itself.
    const sourceCounts = Object.fromEntries(SOURCES.map((k) => [k, withSource.filter((r) => hasKam(r) && inOpsSourceTab(r, k)).length]));
    const issues = withSource.filter((r) => inOpsSourceTab(r, source))
      .map((r) => ({ ...r, zone: zoneByHub.get(r.hub_name) || null }));
    const report = buildOpsKamReport({
      rows: issues,
      range: from && to ? { from, to } : null,
    });
    return NextResponse.json({ ...report, source, sourceCounts });
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

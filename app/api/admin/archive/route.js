import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { resolveRange, rangeBounds } from '../../../../lib/dateRange';
import { sheetIdForZone } from '../../../../lib/sheets';
import { irSheetId } from '../../../../lib/irSheet';
import { sortTnlSheetId } from '../../../../lib/sortTnlRoutes.mjs';
import { enqueueSheetJob } from '../../../../lib/sheetQueue.mjs';
import { readAllPages } from '../../../../lib/pagination.mjs';

export const dynamic = 'force-dynamic';

// Admin & Masters → Data Archive (super admin only).
// Archiving sets is_archived for every issue submitted in a Dhaka-day range: the tracker, analytics,
// reports and exports all skip archived rows, and the stored sheet rows are queued to be blanked.
// Archived data stays in the database and stays readable here.
const ROW_COLS = 'issue_id,submitted_at,zone,concern_hub,issue_status,ops_issue_status,sheet_row_number,ir_sheet_row,central_sort_sheet_row,tnl_sheet_row';
const SAMPLE = 100;
const CHUNK = 500;

function parseRange(searchParams) {
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  if (!from || !to) return null;
  return rangeBounds(resolveRange({ key: 'custom', from, to }));
}

function inRange(q, rb) {
  if (!rb) return q;
  if (rb.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
  if (rb.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
  return q;
}

// Preview: how many issues in the range are still live, plus a sample of what is already archived.
export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const rb = parseRange(searchParams);
  if (searchParams.get('from') && searchParams.get('to') && !rb) {
    return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
  }
  const [pending, archived, rows] = await Promise.all([
    inRange(sb.from('escalations').select('issue_id', { count: 'exact', head: true }), rb).eq('is_archived', false),
    inRange(sb.from('escalations').select('issue_id', { count: 'exact', head: true }), rb).eq('is_archived', true),
    inRange(sb.from('escalations').select(ROW_COLS).eq('is_archived', true), rb)
      .order('submitted_at', { ascending: false }).limit(SAMPLE),
  ]);
  if (pending.error || archived.error || rows.error) {
    const err = (pending.error || archived.error || rows.error);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
  return NextResponse.json({
    pending_count: pending.count ?? 0,
    archived_count: archived.count ?? 0,
    archived_rows: rows.data || [],
    truncated: (archived.count ?? 0) > SAMPLE,
  });
}

// Archive every issue submitted in the range, then queue its stored sheet rows to be blanked.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const rb = body.from && body.to ? rangeBounds(resolveRange({ key: 'custom', from: body.from, to: body.to })) : null;
  if (!rb || rb.start == null || rb.end == null || rb.end <= rb.start) {
    return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
  }
  const sb = supabaseAdmin();
  let targets;
  try {
    ({ rows: targets } = await readAllPages((from, to) =>
      sb.from('escalations').select(ROW_COLS)
        .eq('is_archived', false)
        .gte('submitted_at', new Date(rb.start).toISOString())
        .lt('submitted_at', new Date(rb.end).toISOString())
        .order('issue_id', { ascending: true })
        .range(from, to)));
  } catch (e) {
    return NextResponse.json({ error: `Read failed: ${e.message}` }, { status: 500 });
  }
  if (!targets.length) return NextResponse.json({ ok: true, archived: 0, blank_jobs: 0 });

  // Flag in chunks (a single UPDATE with thousands of ids would be one oversized request).
  for (let i = 0; i < targets.length; i += CHUNK) {
    const part = targets.slice(i, i + CHUNK);
    const { error } = await sb.from('escalations').update({ is_archived: true }).in('issue_id', part.map((r) => r.issue_id));
    if (error) return NextResponse.json({ error: `Archive write failed: ${error.message}` }, { status: 500 });
  }

  // Queue one blank job per stored sheet row; the cron queue drain clears them row by row.
  let blankJobs = 0;
  for (const e of targets) {
    if (e.sheet_row_number && e.zone && sheetIdForZone(e.zone)) {
      if ((await enqueueSheetJob(sb, e, sheetIdForZone(e.zone), 'hub', { blank: true })).queued) blankJobs++;
    }
    if (e.ir_sheet_row && irSheetId()) {
      if ((await enqueueSheetJob(sb, e, irSheetId(), 'ir', { blank: true })).queued) blankJobs++;
    }
    for (const route of ['central_sort', 'tnl']) {
      const col = `${route}_sheet_row`;
      if (e[col] && sortTnlSheetId(route)) {
        if ((await enqueueSheetJob(sb, e, sortTnlSheetId(route), route, { blank: true })).queued) blankJobs++;
      }
    }
  }
  return NextResponse.json({ ok: true, archived: targets.length, blank_jobs: blankJobs });
}

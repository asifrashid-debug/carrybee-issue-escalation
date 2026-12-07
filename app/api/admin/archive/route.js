import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { resolveRange, rangeBounds } from '../../../../lib/dateRange';
import { sheetIdForZone } from '../../../../lib/sheets';
import { irSheetId } from '../../../../lib/irSheet';
import { sortTnlSheetId } from '../../../../lib/sortTnlRoutes.mjs';
import { divisionSheetId } from '../../../../lib/divisionRows.mjs';
import { enqueueSheetJob } from '../../../../lib/sheetQueue.mjs';
import { readAllPages } from '../../../../lib/pagination.mjs';

export const dynamic = 'force-dynamic';

// Admin & Masters → Data Archive (super admin only).
// Archiving sets is_archived for every issue submitted in a Dhaka-day range: the tracker, analytics,
// reports and exports all skip archived rows, and the issue's rows are queued for DELETION on every
// sheet that shows it (hub, division, IR, Central Sort, TNL). DB rows are kept, flagged is_archived,
// so Unarchive can restore them.
const ROW_COLS = 'issue_id,submitted_at,zone,division,concern_hub,issue_status,ops_issue_status,sheet_row_number,ir_sheet_row,central_sort_sheet_row,tnl_sheet_row';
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

// Unarchive: the stop/archive-undo path. Clears is_archived for every archived issue in the range
// (or all archived rows when no dates are given), cancels their still-queued blank jobs, and queues
// a normal sheet write for every blank that already executed — the write re-creates the cleared row.
// Idempotent: the restore set comes from executed blank jobs, not from the archive flag.
async function unarchive(sb, rb) {
  // 1. Which (issue, target) sheet blanks actually executed — those rows are gone from the sheets.
  const blanked = await readAllPages((from, to) =>
    sb.from('sync_log').select('issue_id, payload')
      .eq('status', 'success')
      .eq('payload->>blank', 'true')
      .order('id', { ascending: true })
      .range(from, to));
  const pairs = (blanked.rows || [])
    .map((j) => ({ issue_id: j.issue_id, target: j.payload?.target }))
    .filter((p) => p.issue_id && p.target);
  const blankedIds = [...new Set(pairs.map((p) => p.issue_id))];

  // 2. Rows to unarchive: everything still flagged in the range.
  const archived = await readAllPages((from, to) => {
    let q = sb.from('escalations').select('issue_id').eq('is_archived', true).order('issue_id', { ascending: true }).range(from, to);
    if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
    if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
    return q;
  });
  const archivedIds = (archived.rows || []).map((r) => r.issue_id);

  // 3. Cancel queued blanks for those rows so a later drain cannot re-clear them.
  let cancelled = 0;
  for (let i = 0; i < archivedIds.length; i += CHUNK) {
    const part = archivedIds.slice(i, i + CHUNK);
    const { data, error } = await sb.from('sync_log').delete()
      .eq('status', 'queued')
      .eq('payload->>blank', 'true')
      .in('issue_id', part)
      .select('id');
    if (error) throw new Error(`Cancel queued blanks failed: ${error.message}`);
    cancelled += (data || []).length;
  }

  // 4. Clear the flags.
  let unarchived = 0;
  for (let i = 0; i < archivedIds.length; i += CHUNK) {
    const part = archivedIds.slice(i, i + CHUNK);
    const { error } = await sb.from('escalations').update({ is_archived: false }).in('issue_id', part);
    if (error) throw new Error(`Unarchive write failed: ${error.message}`);
    unarchived += part.length;
  }

  // 5. Re-queue a normal write for every executed blank (in range, when a range is given).
  //    The write path upserts: a still-present row updates in place, a cleared row is re-appended.
  const rowsById = new Map();
  for (let i = 0; i < blankedIds.length; i += CHUNK) {
    const part = blankedIds.slice(i, i + CHUNK);
    let q = sb.from('escalations').select(ROW_COLS).in('issue_id', part);
    if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
    if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
    const { data, error } = await q;
    if (error) throw new Error(`Restore read failed: ${error.message}`);
    for (const row of data || []) rowsById.set(row.issue_id, row);
  }
  let restoreJobs = 0;
  for (const p of pairs) {
    const row = rowsById.get(p.issue_id);
    if (!row) continue;
    const sid = p.target === 'hub' ? sheetIdForZone(row.zone)
      : p.target === 'ir' ? irSheetId()
      : p.target === 'division' ? divisionSheetId(row.division)
      : sortTnlSheetId(p.target);
    if (!sid) continue;
    if ((await enqueueSheetJob(sb, row, sid, p.target)).queued) restoreJobs++;
  }
  return { unarchived, restore_jobs: restoreJobs, blank_jobs_cancelled: cancelled, restored_pairs: pairs.length };
}

// Archive every issue submitted in the range, then queue its stored sheet rows to be blanked.
// action: 'archive' (default) or 'unarchive' (stop/undo — range optional, empty = everything archived).
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const sb = supabaseAdmin();
  const action = body.action || 'archive';
  if (action === 'unarchive') {
    const rb = body.from && body.to ? rangeBounds(resolveRange({ key: 'custom', from: body.from, to: body.to })) : null;
    if (body.from && body.to && (!rb || rb.start == null || rb.end == null || rb.end <= rb.start)) {
      return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
    }
    try {
      const result = await unarchive(sb, rb);
      return NextResponse.json({ ok: true, action: 'unarchive', ...result });
    } catch (e) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
  }
  const rb = body.from && body.to ? rangeBounds(resolveRange({ key: 'custom', from: body.from, to: body.to })) : null;
  if (!rb || rb.start == null || rb.end == null || rb.end <= rb.start) {
    return NextResponse.json({ error: 'Pick a valid from/to date range.' }, { status: 400 });
  }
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

  // Queue one delete job per stored sheet row; the cron queue drain removes them row by row.
  // Rows are located by Issue ID at write time, so no stored row number has to be current.
  let blankJobs = 0;
  for (const e of targets) {
    if (e.zone && sheetIdForZone(e.zone) && e.route_hub !== false) {
      if ((await enqueueSheetJob(sb, e, sheetIdForZone(e.zone), 'hub', { blank: true })).queued) blankJobs++;
    }
    if (e.zone === 'OSD' && e.division && divisionSheetId(e.division)) {
      if ((await enqueueSheetJob(sb, e, divisionSheetId(e.division), 'division', { blank: true })).queued) blankJobs++;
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

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { sheetIdForZone } from '../../../../lib/sheets';
import { readAllPages } from '../../../../lib/pagination.mjs';
import { parseCsv } from '../../../../lib/businessUpload';
import { FEEDBACK_OUTCOMES, FEEDBACK_PENDING } from '../../../../lib/feedback';
import { BOM, EXPORT_DB_COLUMNS, pendingFeedbackCsv, uploadRecords, idsToLoad, planFeedbackUpload, confirmText, applyMessage } from '../../../../lib/kamFeedbackCsv.mjs';
import { applyFeedbackUpload, ID_CHUNK } from '../../../../lib/kamFeedbackApply.mjs';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Admin & Masters → KAM Feedback (admin only). Rules: lib/kamFeedbackCsv.mjs, write: lib/kamFeedbackApply.mjs.
//   GET            → CSV of every live issue whose KAM feedback is Pending
//   GET ?count=1   → { pending, accepted } for the panel
//   POST form-data → mode 'preview' (default) or 'apply', file = the filled-in CSV
// Apply writes the database in this request and queues one hub-sheet write per changed issue;
// the sheet queue cron (app/api/cron/drain-sheet-queue) writes the rows over the next minutes.
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const SAMPLE = 50;
const PLAN_COLS = 'issue_id,kam_feedback_status,issue_status,row_version,is_archived,zone,route_hub';

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const sb = supabaseAdmin();
  if (new URL(req.url).searchParams.get('count')) {
    const { count, error } = await sb.from('escalations').select('issue_id', { count: 'exact', head: true })
      .eq('kam_feedback_status', FEEDBACK_PENDING).eq('is_archived', false);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ pending: count ?? 0, accepted: FEEDBACK_OUTCOMES });
  }
  let rows;
  try {
    ({ rows } = await readAllPages((from, to) =>
      sb.from('escalations').select(EXPORT_DB_COLUMNS)
        .eq('kam_feedback_status', FEEDBACK_PENDING).eq('is_archived', false)
        .order('submitted_at', { ascending: true }).order('issue_id', { ascending: true }).range(from, to)));
  } catch (e) {
    return NextResponse.json({ error: `Export failed: ${e.message}` }, { status: 500 });
  }
  const stamp = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return new NextResponse(pendingFeedbackCsv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename=pending-kam-feedback-${stamp}.csv`,
      'X-Row-Count': String(rows.length),
      'Cache-Control': 'no-store',
    },
  });
}

export async function POST(request) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const user = auth.user;
  const denied = requireRole(user, ['admin']); if (denied) return denied;

  let form;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: 'Send the upload as form data.' }, { status: 400 }); }
  const mode = form.get('mode') === 'apply' ? 'apply' : 'preview';
  const file = form.get('file');
  if (!file || typeof file === 'string') return NextResponse.json({ error: 'Choose a CSV file.' }, { status: 400 });
  if (file.size > MAX_FILE_BYTES) return NextResponse.json({ error: 'The CSV is larger than 5 MB.' }, { status: 400 });

  let records;
  try {
    const text = await file.text();
    records = uploadRecords(parseCsv(text.startsWith(BOM) ? text.slice(1) : text));
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 400 });
  }

  const sb = supabaseAdmin();
  const ids = idsToLoad(records);
  const current = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await sb.from('escalations').select(PLAN_COLS).in('issue_id', ids.slice(i, i + ID_CHUNK));
    if (error) return NextResponse.json({ error: `Could not read the issues: ${error.message}` }, { status: 500 });
    current.push(...(data || []));
  }
  const plan = planFeedbackUpload(records, current);
  const base = { file: file.name || 'upload.csv', summary: plan.counts, skipped: plan.skipped.slice(0, SAMPLE), skipped_total: plan.skipped.length };
  if (mode === 'preview') return NextResponse.json({ mode: 'preview', ...base, confirm: confirmText(plan.counts) });
  if (!plan.updates.length) {
    return NextResponse.json({ error: 'Nothing to update. Fill in the New KAM Feedback column for the issues you want to change.', ...base }, { status: 400 });
  }

  const out = await applyFeedbackUpload(sb, plan.updates, { actorEmail: user.email, sheetIdForZone });
  const ok = !out.failed.length && !out.audit_error && !out.queue_error;
  return NextResponse.json({ mode: 'apply', ...base, ...out, ok, message: applyMessage(out), failed: out.failed.slice(0, SAMPLE), failed_total: out.failed.length });
}

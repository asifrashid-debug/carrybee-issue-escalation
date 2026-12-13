import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser, requireRole } from '../../../../lib/session';
import { readSheetTab } from '../../../../lib/sheets';
import {
  parseCsv, tableToRecords, normalizeRecords, planReplace, blockReason, sheetIdFromInput,
} from '../../../../lib/businessUpload';
import { loadBusinessMaster, applyBusinessPlan } from '../../../../lib/kamFunnelRefresh.mjs';

export const dynamic = 'force-dynamic';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_TAB = 'Unique Merchants';
const SAMPLE = 40;

// Recent uploads for the admin history list.
export async function GET() {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const denied = requireRole(auth.user, ['admin']); if (denied) return denied;
  const { data, error } = await supabaseAdmin().from('business_upload_log')
    .select('id, uploaded_by, source, source_ref, status, rows_in_file, usable, duplicate_ids, no_kam, added, kam_changed, deactivated, error, created_at, finished_at')
    .order('created_at', { ascending: false }).limit(10);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ uploads: data || [] });
}

// Preview (default) or apply. Form fields:
//   mode: 'preview' | 'apply'
//   source: 'csv' | 'sheet'
//   file: CSV file (source=csv)
//   sheet: Google Sheets link or ID, tab (source=sheet, tab defaults to 'Unique Merchants')
//   confirm_large: 'true' to allow deactivating more than half of the active list
export async function POST(request) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const user = auth.user;
  const denied = requireRole(user, ['admin']); if (denied) return denied;

  let form;
  try { form = await request.formData(); } catch { return NextResponse.json({ error: 'Send the upload as form data.' }, { status: 400 }); }
  const mode = form.get('mode') === 'apply' ? 'apply' : 'preview';
  const source = form.get('source') === 'sheet' ? 'sheet' : 'csv';
  const confirmLarge = form.get('confirm_large') === 'true';

  // 1) Read the source into rows.
  let sourceRef, table;
  try {
    if (source === 'csv') {
      const file = form.get('file');
      if (!file || typeof file === 'string') return NextResponse.json({ error: 'Choose a CSV file.' }, { status: 400 });
      if (file.size > MAX_FILE_BYTES) return NextResponse.json({ error: 'The CSV is larger than 5 MB.' }, { status: 400 });
      sourceRef = file.name || 'upload.csv';
      table = parseCsv((await file.text()).replace(/^\uFEFF/, ''));
    } else {
      const sid = sheetIdFromInput(form.get('sheet'));
      if (!sid) return NextResponse.json({ error: 'Paste a Google Sheets link or spreadsheet ID.' }, { status: 400 });
      const tab = String(form.get('tab') || DEFAULT_TAB).trim() || DEFAULT_TAB;
      sourceRef = `https://docs.google.com/spreadsheets/d/${sid}/edit · tab "${tab}"`;
      try { table = await readSheetTab(sid, tab); }
      catch (e) {
        return NextResponse.json({ error: `Google could not read that sheet or tab (${String(e.message || e).slice(0, 160)}). Check the link, the tab name, and that the connected Google account can open the sheet.` }, { status: 502 });
      }
    }
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 400 });
  }

  // 2) Clean and plan against the current table.
  let norm, plan;
  try {
    const { records } = tableToRecords(table);
    norm = normalizeRecords(records);
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 400 });
  }
  const sb = supabaseAdmin();
  try {
    const current = await loadBusinessMaster(sb);
    plan = planReplace(current, norm.rows);
  } catch (e) {
    return NextResponse.json({ error: `Could not read business_master: ${e.message}` }, { status: 500 });
  }
  const blocked = blockReason(plan, { confirmLarge });
  const summary = { source, source_ref: sourceRef, ...norm.stats, ...plan.counts };
  const sample = plan.changes.slice(0, SAMPLE);

  if (mode === 'preview' || blocked) {
    // can_override: only the "more than half deactivated" rule can be confirmed. Empty uploads cannot.
    const can_override = !!blocked && norm.stats.usable > 0;
    return NextResponse.json({ mode: 'preview', blocked, can_override, summary, sample, total_changes: plan.changes.length });
  }

  // 3) Apply: log the run, write merchants, then write the change log (shared with the hourly refresh).
  let uploadId;
  try {
    ({ uploadId } = await applyBusinessPlan(sb, { plan, stats: norm.stats, uploadedBy: user.email, source, sourceRef }));
  } catch (e) {
    if (!e.uploadId) return NextResponse.json({ error: e.message }, { status: 500 });
    return NextResponse.json({ error: `Upload stopped part-way: ${e.message}. The run is logged as failed (id ${e.uploadId}). Run it again to finish.` }, { status: 500 });
  }
  return NextResponse.json({ mode: 'apply', upload_id: uploadId, summary, sample, total_changes: plan.changes.length });
}

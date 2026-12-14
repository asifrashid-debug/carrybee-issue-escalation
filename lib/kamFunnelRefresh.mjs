// KAM funnel -> business_master: the shared apply step, and the scheduled refresh
// (daily at 10:00 AM Dhaka = 04:00 UTC, vercel.json crons; Vercel schedules run in UTC).
//
// Why: business_master only changed when an admin ran the KAM funnel upload by hand. Merchants onboarded
// after the last upload had no KAM, so their Ops Issues rows (ISD, CTG, OSD and every division sheet)
// kept a blank KAM Name and never reached a KAM's Ops-KAM queue (seen 13 Dec 2026: last upload was 28 Nov).
//
// The refresh reads the same sheet and tab as the admin upload, plans with the same rules
// (lib/businessUpload.js: first row wins, blank KAM = CM, missing merchants deactivated), and applies only when:
//   - the plan changes something (no change = no log row, so the ops sync keeps its cached KAM index), and
//   - it deactivates at most AUTO_MAX_DEACTIVATE_SHARE of the active list. A bigger drop usually means a
//     broken or half-filled sheet, so it is left for an admin to review in the manual upload (which has its
//     own confirm step).
// The database client and the sheet reader are passed in, so the rules can be tested without I/O.

import { tableToRecords, normalizeRecords, planReplace, sheetIdFromInput } from './businessUpload.js';

export const AUTO_UPLOADER = 'system:kam-funnel-refresh';
export const AUTO_MAX_DEACTIVATE_SHARE = 0.10;
export const DEFAULT_FUNNEL_TAB = 'Unique Merchants';

// The upload route stores source_ref as: https://docs.google.com/spreadsheets/d/<id>/edit · tab "<tab>"
export function parseSourceRef(ref) {
  const s = String(ref || '');
  const sid = sheetIdFromInput(s);
  if (!sid) return null;
  const m = s.match(/tab "([^"]+)"/);
  return { sid, tab: m ? m[1] : DEFAULT_FUNNEL_TAB };
}

export function sourceRefFor(sid, tab) {
  return `https://docs.google.com/spreadsheets/d/${sid}/edit · tab "${tab}"`;
}

// Returns null when the automatic run may apply the plan, otherwise the reason it must wait for an admin.
export function autoBlockReason(plan) {
  if (plan.counts.activeAfter === 0) return 'the funnel tab has no usable merchants';
  const { deactivated, activeBefore } = plan.counts;
  if (activeBefore > 0 && deactivated / activeBefore > AUTO_MAX_DEACTIVATE_SHARE) {
    return `it would deactivate ${deactivated} of ${activeBefore} active merchants (over ${Math.round(AUTO_MAX_DEACTIVATE_SHARE * 100)}%); run the upload by hand to review it`;
  }
  return null;
}

// business_master, read in pages ordered by ID so every row is seen.
export async function loadBusinessMaster(sb, page = 1000) {
  const out = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await sb.from('business_master')
      .select('business_id, business_name, kam_name, is_active')
      .order('business_id').range(from, from + page - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < page) break;
  }
  return out;
}

// Logs the run, writes the merchants, then the change log. Shared by the admin upload and the refresh.
// Returns { uploadId }. On a write failure the run is marked failed and the error carries uploadId.
export async function applyBusinessPlan(sb, { plan, stats, uploadedBy, source, sourceRef }) {
  const { data: log, error: logErr } = await sb.from('business_upload_log').insert({
    uploaded_by: uploadedBy, source, source_ref: sourceRef, status: 'running',
    rows_in_file: stats.rowsInFile, usable: stats.usable,
    duplicate_ids: stats.duplicateIds, no_kam: stats.noKam,
  }).select('id').single();
  if (logErr) throw Object.assign(new Error(`Could not start the upload log: ${logErr.message}`), { uploadId: null });

  const now = new Date().toISOString();
  try {
    for (let i = 0; i < plan.upserts.length; i += 500) {
      const batch = plan.upserts.slice(i, i + 500).map((r) => ({ ...r, updated_at: now }));
      const { error } = await sb.from('business_master').upsert(batch, { onConflict: 'business_id' });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < plan.changes.length; i += 1000) {
      const batch = plan.changes.slice(i, i + 1000).map((c) => ({ ...c, upload_id: log.id }));
      const { error } = await sb.from('business_master_changes').insert(batch);
      if (error) throw new Error(error.message);
    }
    await sb.from('business_upload_log').update({
      status: 'done', added: plan.counts.added, kam_changed: plan.counts.kamChanged,
      deactivated: plan.counts.deactivated, finished_at: new Date().toISOString(),
    }).eq('id', log.id);
  } catch (e) {
    await sb.from('business_upload_log').update({ status: 'failed', error: String(e.message || e).slice(0, 500), finished_at: new Date().toISOString() }).eq('id', log.id);
    throw Object.assign(new Error(String(e.message || e)), { uploadId: log.id });
  }
  return { uploadId: log.id };
}

// Where the funnel lives: KAM_FUNNEL_SHEET (link or ID) and KAM_FUNNEL_TAB when set, otherwise the sheet
// and tab of the latest successful admin sheet upload.
export async function funnelSource(sb, env = process.env) {
  const fromEnv = sheetIdFromInput(env.KAM_FUNNEL_SHEET);
  if (fromEnv) return { sid: fromEnv, tab: String(env.KAM_FUNNEL_TAB || '').trim() || DEFAULT_FUNNEL_TAB };
  const { data, error } = await sb.from('business_upload_log')
    .select('source_ref').eq('source', 'sheet').eq('status', 'done')
    .order('id', { ascending: false }).limit(1);
  if (error) throw new Error(`Could not read the upload log: ${error.message}`);
  return parseSourceRef(data?.[0]?.source_ref);
}

// One refresh run. readTab(sid, tab) -> rows (first row = header).
// Returns { status, ... }: status is 'skipped', 'blocked', 'unchanged', 'would_apply' (dry run) or 'applied'.
export async function refreshKamFunnel({ sb, readTab, dryRun = false, env = process.env }) {
  const src = await funnelSource(sb, env);
  if (!src) return { status: 'skipped', reason: 'no funnel sheet: set KAM_FUNNEL_SHEET or run one sheet upload as admin' };
  const sourceRef = sourceRefFor(src.sid, src.tab);
  const table = await readTab(src.sid, src.tab);
  const { records } = tableToRecords(table);
  const norm = normalizeRecords(records);
  const current = await loadBusinessMaster(sb);
  const plan = planReplace(current, norm.rows);
  const summary = { source_ref: sourceRef, ...norm.stats, ...plan.counts };
  const blocked = autoBlockReason(plan);
  if (blocked) return { status: 'blocked', reason: blocked, summary };
  if (plan.upserts.length === 0) return { status: 'unchanged', summary };
  if (dryRun) return { status: 'would_apply', summary, sample: plan.changes.slice(0, 20) };
  const { uploadId } = await applyBusinessPlan(sb, { plan, stats: norm.stats, uploadedBy: AUTO_UPLOADER, source: 'sheet', sourceRef });
  return { status: 'applied', uploadId, summary };
}

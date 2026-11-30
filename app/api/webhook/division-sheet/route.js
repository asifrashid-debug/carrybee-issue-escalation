import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { DIVISIONS, divisionSheetEnv, hubsForDivision, fmtDhaka } from '../../../../lib/divisionRows.mjs';
import { planPullRow, baselineStampData, dhakaStampMinutes, IDX_LAST_SYNCED } from '../../../../lib/divisionPull.mjs';
import { loadIssueFieldChanges } from '../../../../lib/divisionConflicts.mjs';
import { applyRowChanges } from '../../../../lib/divisionApply.mjs';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { pushFields } from '../../../../lib/sheets';

// Division sheet -> DB, fired by the Apps Script on-edit trigger in apps-script/division-sync.gs.
// This is the event-driven half of the division sync; /api/sync/divisions is the polling half.
//
// POST { secret, division, row, values: [39 cells of the Active row] }
// The script sends the whole row (not just the edited cell) so a multi-cell paste is planned in one pass,
// by the same planPullRow() the polling path uses.
//
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the body (matches apps-script/division-sync.gs).
// Writes: escalations (guarded), audit_log, sync_log, notifications, then AD/AE back to the sheet.

export const dynamic = 'force-dynamic';

const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });

export async function POST(req) {
  const secret = process.env.DIVISION_SYNC_SECRET;
  let body;
  try { body = await req.json(); } catch { return bad('invalid json'); }
  const headerOk = !!secret && req.headers.get('authorization') === `Bearer ${secret}`;
  const bodyOk = !!secret && typeof body.secret === 'string' && body.secret === secret;
  if (!headerOk && !bodyOk) return bad('unauthorized', 401);

  const division = String(body.division || '').trim();
  const sheetRow = Number(body.row) || 0;
  const values = Array.isArray(body.values) ? body.values.map((v) => (v === null || v === undefined ? '' : v)) : null;

  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  if (!sheetRow) return bad('row (1-based sheet row) required');
  if (!values || !values.length) return bad('values (the Active row) required');

  const sid = process.env[divisionSheetEnv(division)];
  if (!sid) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: `${divisionSheetEnv(division)} not set` });

  const issueId = String(values[0] ?? '').trim();
  if (!issueId) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: 'no_issue_id' });

  const sb = supabaseAdmin();
  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubErr) return bad(`hub_master: ${hubErr.message}`, 500);
  const hubs = hubsForDivision(hubRows, division);

  const { data: dbRow, error: dbErr } = await sb.from('escalations').select('*').eq('issue_id', issueId).single();
  if (dbErr || !dbRow) return NextResponse.json({ ok: true, division, row: sheetRow, issue_id: issueId, skipped: 'unknown_issue' });

  // Field-level history prevents an unrelated DB edit from blocking a division response.
  // If the audit lookup fails, planPullRow safely falls back to the row-level rule.
  let dbChangedFields = null;
  const baselineMinutes = dhakaStampMinutes(values[IDX_LAST_SYNCED]);
  if (baselineMinutes !== null) {
    try {
      dbChangedFields = await loadIssueFieldChanges(
        sb, issueId, new Date(baselineMinutes * 60000).toISOString(),
      );
    } catch { /* conservative fallback in planPullRow */ }
  }

  const plan = planPullRow(values, dbRow, { division, hubs, dbChangedFields });
  if (plan.action === 'skip') {
    return NextResponse.json({ ok: true, division, row: sheetRow, issue_id: issueId, skipped: plan.reason });
  }

  const out = {
    ok: true, division, row: sheetRow, issue_id: issueId,
    conflicts: plan.conflicts.length, conflict_detail: plan.conflicts,
  };

  if (!plan.changes.length) {
    // A resolved conflict can leave the sheet and DB equal while AE is still old.
    // Refresh AE on that clean no-op edit so the next response is not blocked by
    // audit entries from the earlier partial apply. Unresolved conflicts keep AE.
    if (!plan.conflicts.length) {
      try {
        await withRetry(() => sheetsClient().spreadsheets.values.batchUpdate({
          spreadsheetId: sid,
          requestBody: {
            valueInputOption: 'RAW',
            data: baselineStampData(sheetRow, {
              version: dbRow.row_version,
              stamp: fmtDhaka(new Date().toISOString()),
              applied: false,
            }),
          },
        }));
        out.stamped = true;
      } catch (e) {
        out.stamped = false;
        out.stamp_error = String(e?.message || e).slice(0, 200);
      }
    }
    return NextResponse.json(out);
  }

  const res = await applyRowChanges(sb, { division, issueId, dbRow, changes: plan.changes, sid });
  if (res.status === 'error') return bad(`escalations: ${res.error}`, 500);
  if (res.status === 'raced') {
    // The DB row changed while we were planning. Nothing was written; the next edit picks it up.
    return NextResponse.json({ ...out, applied: 0, raced: true });
  }

  // DB -> OSD Active: the same cells the web app writes when someone edits the row there (pushFields in lib/sheets.js).
  // The field names match the OSD column layout (checked in tests/divisionOsdPush.test.mjs).
  // A failure here does not undo the DB write.
  let osdSyncError = null;
  try {
    await pushFields(res.updated, plan.changes.map((c) => c.field));
  } catch (e) {
    osdSyncError = String(e?.message || e);
  }

  // Baseline for the next edit. AD always advances after a successful apply. AE advances
  // only when no conflicts remain; otherwise the old AE is kept so unresolved field-level
  // conflicts stay visible on the next edit instead of being hidden by a fresh timestamp.
  const stampData = baselineStampData(sheetRow, {
    version: res.version,
    stamp: res.stamp,
    conflicts: plan.conflicts.length,
  });
  try {
    await withRetry(() => sheetsClient().spreadsheets.values.batchUpdate({
      spreadsheetId: sid,
      requestBody: {
        valueInputOption: 'RAW',
        data: stampData,
      },
    }));
    out.stamped = true;
  } catch (e) {
    // The DB is already updated. A missing stamp only makes the next edit re-check this row; it is not a data loss.
    out.stamped = false;
    out.stamp_error = String(e.message || e).slice(0, 200);
  }

  out.applied = 1;
  out.changes = plan.changes.length;
  out.change_detail = plan.changes;
  if (osdSyncError) out.osd_sync_error = osdSyncError;
  return NextResponse.json(out);
}

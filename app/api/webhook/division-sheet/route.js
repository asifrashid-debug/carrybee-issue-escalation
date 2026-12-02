import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';
import { DIVISIONS, divisionSheetEnv, divisionSheetId, hubsForDivision, fmtDhaka } from '../../../../lib/divisionRows.mjs';
import { planPullRow, baselineStampData, dhakaStampMinutes, IDX_LAST_SYNCED } from '../../../../lib/divisionPull.mjs';
import { loadIssueFieldChanges } from '../../../../lib/divisionConflicts.mjs';
import { applyRowChanges } from '../../../../lib/divisionApply.mjs';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { pushFields } from '../../../../lib/sheets';
import { withDerived } from '../../../../lib/sheets';
import { guardFinalResponse, applyWrites, revertWrite, batchByOption } from '../../../../lib/divisionSheetRules.mjs';

// Division sheet -> DB, fired by the Apps Script on-edit trigger in apps-script/division-sync.gs.
// This is the event-driven half of the division sync; /api/sync/divisions is the polling half.
//
// POST { secret, division, row, values: [39 cells of the Active row], changed: [0-based indexes the edit touched] }
// The script sends the whole row (not just the edited cell) so a multi-cell paste is planned in one pass,
// by the same planPullRow() the polling path uses. `changed` narrows that pass to the cells this edit touched,
// and makes an edited response column (Q/R/S/T/AA/AB) win over a newer DB value.
//
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the body (matches apps-script/division-sync.gs).
// Writes: escalations (guarded), audit_log, sync_log, notifications. Then back to the sheet:
//   - AD:AI (Row Version, Last Synced, Completed At, Issue Pick, Issue Resolution, Overall Validation),
//     where AE (the conflict baseline) advances only when the row has no unresolved conflict,
//   - Y (Issue Response Date & Time) only if that cell is blank.
// Final Response rule (same as OSD /api/webhook/sheet): Ops Status cannot become Completed without Final Response,
// and Final Response cannot be cleared while Ops Status is Completed. A blocked cell is reverted on the sheet.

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
  // The 0-based column indexes the sheet edit touched, sent by apps-script/division-sync.gs. With them, only those
  // cells are written back and an edited response column wins over a newer DB value (lib/divisionPull.mjs).
  const changedIdx = Array.isArray(body.changed) ? body.changed.map(Number).filter(Number.isFinite) : null;

  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  if (!sheetRow) return bad('row (1-based sheet row) required');
  if (!values || !values.length) return bad('values (the Active row) required');

  const sid = divisionSheetId(division);
  if (!sid) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: `${divisionSheetEnv(division)} not set` });

  const issueId = String(values[0] ?? '').trim();
  if (!issueId) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: 'no_issue_id' });

  const sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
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

  const plan = planPullRow(values, dbRow, { division, hubs, dbChangedFields, changedIdx });
  if (plan.action === 'skip') {
    return NextResponse.json({ ok: true, division, row: sheetRow, issue_id: issueId, skipped: plan.reason });
  }

  const out = {
    ok: true, division, row: sheetRow, issue_id: issueId,
    conflicts: plan.conflicts.length, conflict_detail: plan.conflicts,
  };

  // Final Response rule. Blocked fields are logged, reverted on the sheet, and not applied. Other fields still apply.
  const guard = guardFinalResponse(dbRow, plan.changes);
  if (guard.blocked.length) {
    for (const b of guard.blocked) {
      const attempted = plan.changes.find((c) => c.field === b.field);
      await sb.from('audit_log').insert({
        issue_id: issueId,
        field_name: b.field,
        old_value: b.revertTo || null,
        new_value: `REJECTED: ${String(attempted?.to ?? '')}`,
        actor_email: `division:${division}`,
        source: 'sheet',
      });
      await sb.from('sync_log').insert({
        direction: 'sheet_to_db',
        issue_id: issueId,
        spreadsheet_id: sid,
        status: 'failed',
        error_message: b.error.slice(0, 300),
      });
    }
    const reverts = guard.blocked.filter((b) => b.a1).map((b) => revertWrite(sheetRow, b));
    if (reverts.length) {
      try {
        // Stored text (e.g. "Pending") is written RAW, so it cannot be reinterpreted by the sheet.
        await withRetry(() => sheetsClient(BACKGROUND_API_TIMEOUT_MS).spreadsheets.values.batchUpdate({
          spreadsheetId: sid,
          requestBody: { valueInputOption: 'RAW', data: reverts },
        }));
        out.reverted = guard.blocked.map((b) => b.field);
      } catch (e) {
        out.revert_error = String(e.message || e).slice(0, 200);
      }
    }
    out.blocked = guard.blocked.map((b) => ({ field: b.field, error: b.error }));
  }

  const changes = guard.allowed;
  if (!changes.length) {
    if (guard.blocked.length) return NextResponse.json({ ...out, ok: false, applied: 0 }, { status: 422 });
    // A resolved conflict can leave the sheet and DB equal while AE is still old.
    // Refresh AE on that clean no-op edit so the next response is not blocked by
    // audit entries from the earlier partial apply. Unresolved conflicts keep AE.
    if (!plan.conflicts.length) {
      try {
        await withRetry(() => sheetsClient(BACKGROUND_API_TIMEOUT_MS).spreadsheets.values.batchUpdate({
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

  const res = await applyRowChanges(sb, { division, issueId, dbRow, changes, sid });
  if (res.status === 'error') return bad(`escalations: ${res.error}`, 500);
  if (res.status === 'raced') {
    // The DB row changed while we were planning. Nothing was written; the next edit picks it up.
    return NextResponse.json({ ...out, applied: 0, raced: true });
  }

  // DB -> OSD Active: the same cells the OSD web app writes when a row is edited there (pushFields in lib/sheets.js).
  // Only the changed fields are sent (plus AD, AE and AG:AI, which pushFields always refreshes), so U and the
  // OSD-owned cells are not touched. The first response time (Y) goes across when this edit set it.
  // A failure here does not undo the DB write; it is reported as osd_sync_error.
  const osdFields = changes.map((c) => c.field);
  if (!dbRow.issue_response_datetime && res.updated.issue_response_datetime) osdFields.push('issue_response_datetime');
  try {
    await pushFields(res.updated, osdFields, null, { timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    out.osd_pushed = osdFields;
  } catch (e) {
    out.osd_sync_error = String(e?.message || e).slice(0, 200);
  }

  // Sheet write-back after the DB write: AD:AI, and Y only when that cell is blank. Derived values come
  // from the same logic OSD uses (derivedCells via withDerived), so AG:AI match the OSD sheet for the row.
  // Baseline for the next edit: AD always advances after a successful apply, AE advances only when no
  // conflicts remain - otherwise the old AE is kept so unresolved field-level conflicts stay visible on
  // the next edit instead of being hidden by a fresh timestamp.
  try {
    const esc = await withDerived(res.updated);
    const writes = applyWrites(sheetRow, {
      sheetValues: values,
      updated: res.updated,
      derived: esc._derived,
      version: res.version,
      stamp: res.stamp,
      advanceAe: plan.conflicts.length === 0,
    });
    for (const batch of batchByOption(sid, writes)) {
      await withRetry(() => sheetsClient(BACKGROUND_API_TIMEOUT_MS).spreadsheets.values.batchUpdate(batch));
    }
    out.stamped = true;
  } catch (e) {
    // The DB is already updated. A missing stamp only makes the next edit re-check this row; it is not a data loss.
    out.stamped = false;
    out.stamp_error = String(e.message || e).slice(0, 200);
  }

  out.applied = 1;
  out.changes = changes.length;
  out.change_detail = changes;
  return NextResponse.json(out);
}

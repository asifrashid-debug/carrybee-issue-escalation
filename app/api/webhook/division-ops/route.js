import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS } from '../../../../lib/fetchTimeout.mjs';
import { DIVISIONS, divisionSheetEnv, divisionSheetId } from '../../../../lib/divisionRows.mjs';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { planOpsEdit, opsCellsFor, opsDbPatch, opsRevertWrites, IDX_OPS_ISSUE_ID, OPS_TAB } from '../../../../lib/divisionOpsWrite.mjs';
import { loadOpsMirrorRow, applyOpsEdit, logOpsSync, auditOpsChanges } from '../../../../lib/divisionOpsIo';

// Division Ops Issues sheet -> DB, fired by the Apps Script on-edit trigger onDivisionOpsEdit
// (apps-script/division-sync.gs). The Active tab has its own route: /api/webhook/division-sheet.
//
// POST { secret, division, row, values: [13 cells of the Ops Issues row, A first], changed: [0-based indexes] }
// Only the cells the edit touched are considered, so a paste across read-only columns writes nothing.
// Writes: J/K/L/M on the OSD master sheet row, then the osd_ops_issues mirror row (see lib/divisionOpsIo.js),
// plus audit_log and sync_log in the app database. A rejected cell (a status or validation outside the
// dropdown vocabulary, a cleared dropdown, or feedback over the length limit) is reverted on the division sheet.
//
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the body.

export const dynamic = 'force-dynamic';

const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });

// Puts the rejected cells back to the stored values, on the division sheet the team lead typed in.
async function revertBlocked(sid, sheetRow, blocked, out) {
  const reverts = opsRevertWrites(sheetRow, blocked);
  if (!reverts.length) return;
  try {
    // Stored text is written RAW, so a value such as "=..." cannot be reinterpreted as a formula.
    await withRetry(() => sheetsClient(BACKGROUND_API_TIMEOUT_MS).spreadsheets.values.batchUpdate({
      spreadsheetId: sid,
      requestBody: { valueInputOption: 'RAW', data: reverts },
    }));
    out.reverted = blocked.map((b) => b.field);
  } catch (e) {
    out.revert_error = String(e?.message || e).slice(0, 200);
  }
}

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
  const changed = Array.isArray(body.changed) ? body.changed.map(Number).filter(Number.isFinite) : null;

  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  if (!sheetRow) return bad('row (1-based sheet row) required');
  if (!values || !values.length) return bad(`values (the ${OPS_TAB} row) required`);

  const sid = divisionSheetId(division);
  if (!sid) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: `${divisionSheetEnv(division)} not set` });

  const issueId = String(values[IDX_OPS_ISSUE_ID] ?? '').trim();
  if (!issueId) return NextResponse.json({ ok: true, division, row: sheetRow, skipped: 'no_issue_id' });

  const out = { ok: true, division, row: sheetRow, issue_id: issueId, tab: OPS_TAB };

  // The OSD project holds the mirrored Ops Issues rows. Without it there is nowhere to write, and the app
  // database copy is stale by design, so this fails closed instead of writing there.
  let issue;
  try {
    issue = await loadOpsMirrorRow(issueId);
  } catch (e) {
    return bad(String(e?.message || e).slice(0, 200), 503);
  }
  if (!issue) return NextResponse.json({ ...out, skipped: 'unknown_issue' });

  const plan = planOpsEdit(values, issue, { changed });
  if (!plan.changes.length && !plan.blocked.length) return NextResponse.json({ ...out, applied: 0 });

  if (plan.blocked.length) {
    out.blocked = plan.blocked.map((b) => ({ field: b.field, cell: b.a1, error: b.error }));
    await revertBlocked(sid, sheetRow, plan.blocked, out);
    await logOpsSync({
      division, issueId, spreadsheetId: sid, status: 'failed',
      error_message: plan.blocked.map((b) => `${b.a1}: ${b.error}`).join('; '),
    }).catch(() => {});
  }

  if (!plan.changes.length) return NextResponse.json({ ...out, ok: false, applied: 0 }, { status: 422 });

  try {
    const res = await applyOpsEdit(issue, { cells: opsCellsFor(plan.changes), patch: opsDbPatch(plan.changes) });
    out.master_row = res.row;
    // The sheet already holds the new value; the next mirror snapshot reads it back, so this heals by itself.
    if (res.mirror_error) out.mirror_error = String(res.mirror_error).slice(0, 200);
  } catch (e) {
    await logOpsSync({ division, issueId, spreadsheetId: sid, status: 'failed', error_message: e?.message || e }).catch(() => {});
    return NextResponse.json({ ...out, ok: false, applied: 0, error: String(e?.message || e).slice(0, 200) }, { status: e?.status || 502 });
  }

  await auditOpsChanges({ division, issueId, changes: plan.changes });
  await logOpsSync({ division, issueId, spreadsheetId: sid, status: 'success' }).catch(() => {});

  out.applied = plan.changes.length;
  out.changes = plan.changes.map((c) => ({ field: c.field, cell: c.a1, from: c.from, to: c.to }));
  return NextResponse.json(out);
}

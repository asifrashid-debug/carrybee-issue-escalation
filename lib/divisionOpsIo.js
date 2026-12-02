// Division 'Ops Issues' edit -> OSD master sheet cell + osd_ops_issues mirror row. I/O only; the rules are in
// lib/divisionOpsWrite.mjs.
//
// Where the write goes, and why: OSD Ops Issues rows live in the dedicated OSD project (osd_ops_issues), mirrored
// one-way from the OSD master sheet's Ops Issues tab. So a division edit is written to the master sheet cell
// first - that is the mirror's source of truth, and the sheet formulas recalculate the SLA helpers from it - and
// then to the mirror row, so the change shows in the app at once instead of after the next snapshot.
//
// The app database copy (public.ops_issues) is deliberately NOT written: /api/ops-issues excludes OSD-master rows
// there, so writing them would create a second, stale source of truth for the same issue.
//
// audit_log and sync_log stay in the app database, like the division Active webhook.

import { supabaseAdmin } from './supabase';
import { supabaseOsdAdmin } from './supabaseOsd';
import { writeOpsCells } from './opsIssueSync';
import { OPS_TAB } from './divisionOpsWrite.mjs';
import { BACKGROUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';

const MIRROR_COLS = 'issue_id,issue_status,validation,kam_feedback,team_lead_feedback,source_spreadsheet_id,source_row_number,is_deleted';

// The mirror row for one issue, in the shape writeOpsCells() needs (a sheet id plus a row number).
// Returns null when the issue is not mirrored, or its mirror row is deleted.
export async function loadOpsMirrorRow(issueId, { timeoutMs = BACKGROUND_API_TIMEOUT_MS } = {}) {
  const osd = supabaseOsdAdmin({ timeoutMs });
  const { data, error } = await osd.from('osd_ops_issues').select(MIRROR_COLS).eq('issue_id', issueId).maybeSingle();
  if (error) throw new Error(`osd_ops_issues: ${error.message}`);
  if (!data || data.is_deleted) return null;
  return {
    issue_id: data.issue_id,
    issue_status: data.issue_status ?? null,
    validation: data.validation ?? null,
    kam_feedback: data.kam_feedback ?? null,
    team_lead_feedback: data.team_lead_feedback ?? null,
    // writeOpsCells finds the row by Issue ID on this sheet, so a stale source_row_number cannot misplace the write.
    sheet_spreadsheet_id: data.source_spreadsheet_id,
    sheet_row_number: data.source_row_number,
  };
}

// Writes the accepted cells on the OSD master sheet, then the mirror row.
// The sheet write comes first: if it fails, nothing is stored and the caller reports the error. If the mirror
// update fails after the sheet was written, that is reported as mirror_error - the next snapshot reads the same
// value back from the sheet, so the row heals by itself.
export async function applyOpsEdit(issue, { cells, patch, timeoutMs = BACKGROUND_API_TIMEOUT_MS }) {
  const row = await writeOpsCells(issue, cells, { timeoutMs });
  const osd = supabaseOsdAdmin({ timeoutMs });
  const { error } = await osd.from('osd_ops_issues').update(patch).eq('issue_id', issue.issue_id);
  if (error) return { row, mirror_error: error.message };
  return { row, mirror_error: null };
}

// One sync_log row for the edit, in the app database. status: 'success' | 'failed'.
export async function logOpsSync({ division, issueId, spreadsheetId, status, error_message = null, timeoutMs = BACKGROUND_API_TIMEOUT_MS }) {
  const sb = supabaseAdmin({ timeoutMs });
  await sb.from('sync_log').insert({
    direction: 'sheet_to_db',
    issue_id: issueId,
    spreadsheet_id: spreadsheetId || null,
    status,
    error_message: error_message ? String(error_message).slice(0, 300) : null,
    payload: { source: 'division_ops', division, tab: OPS_TAB },
  });
}

// One audit_log row per changed field, so a division Ops edit is traceable like an Active edit.
export async function auditOpsChanges({ division, issueId, changes, timeoutMs = BACKGROUND_API_TIMEOUT_MS }) {
  if (!changes?.length) return 0;
  const sb = supabaseAdmin({ timeoutMs });
  const rows = changes.map((c) => ({
    issue_id: issueId,
    field_name: c.field,
    old_value: c.from === null || c.from === undefined ? null : String(c.from),
    new_value: c.to === null || c.to === undefined ? null : String(c.to),
    actor_email: `division:${division}`,
    source: 'sheet',
  }));
  const { error } = await sb.from('audit_log').insert(rows);
  if (error) throw new Error(`audit_log: ${error.message}`);
  return rows.length;
}

// Writes one queued sheet job. Used by /api/sync/drain. The job's payload.target says which sheet and column.
// Reads the escalation fresh from the DB, so the sheet gets the latest saved values, not the values from the POST.
import { pushToSheet, pushRouteToSheet, pushEscToSheetId, removeIssueRow, sheetIdForZone } from './sheets.js';
import { pushIrRow, irSheetId } from './irSheet.js';
import { sortTnlSheetId } from './sortTnlRoutes.mjs';
import { divisionSheetId } from './divisionRows.mjs';
import { OUTBOUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';

const ROUTE_ROW_COL = { central_sort: 'central_sort_sheet_row', tnl: 'tnl_sheet_row' };
const BLANK_TARGETS = ['hub', 'ir', 'division', ...Object.keys(ROUTE_ROW_COL)];

// The spreadsheet an archive (blank) job acts on for this escalation, or null when the
// escalation never has a row on that target. Rows are always located by Issue ID later,
// so no stored row number is consulted here.
export function blankTargetSheetId(esc, target) {
  if (target === 'hub') return esc.route_hub === false ? null : (sheetIdForZone(esc.zone) || null);
  if (target === 'ir') return irSheetId();
  if (target === 'division') return divisionSheetId(esc.division) || null;
  if (ROUTE_ROW_COL[target]) return sortTnlSheetId(target);
  return null;
}

export async function writeSheetJob(sb, job, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const target = job.payload?.target;
  const { data: esc, error } = await sb.from('escalations').select('*').eq('issue_id', job.issue_id).single();
  if (error || !esc) throw new Error(`escalation ${job.issue_id} not found`);
  const now = new Date().toISOString();
  // Archive cleanup: delete the issue's row from the sheet. The row is found by Issue ID
  // (stored row numbers go stale as soon as any row above is deleted).
  if (job.payload?.blank) {
    if (!BLANK_TARGETS.includes(target)) throw new Error(`unknown sheet job target ${target}`);
    const sid = blankTargetSheetId(esc, target);
    const r = sid ? await removeIssueRow(sid, esc.issue_id, { timeoutMs }) : { row: null, action: 'skipped' };
    if (r.action === 'deleted' || r.action === 'not_found') {
      // The row is gone (or was never there): drop the stored number so no stale value survives.
      const patch = { last_synced_at: now };
      if (target === 'hub') patch.sheet_row_number = null;
      else if (target === 'ir') patch.ir_sheet_row = null;
      else if (ROUTE_ROW_COL[target]) patch[ROUTE_ROW_COL[target]] = null;
      await sb.from('escalations').update(patch).eq('issue_id', job.issue_id);
    }
    return r;
  }
  // Archived issues never write to the sheets again — their row was deleted at archive time.
  if (esc.is_archived) return { row: null, action: 'skipped_archived' };
  if (target === 'hub') {
    const r = await pushToSheet(esc, { timeoutMs });
    await sb.from('escalations').update({ last_synced_at: now, sheet_row_number: r.row }).eq('issue_id', job.issue_id);
    return r;
  }
  if (target === 'ir') {
    const r = await pushIrRow(esc, { timeoutMs });
    await sb.from('escalations').update({ last_synced_at: now, ir_sheet_row: r.row }).eq('issue_id', job.issue_id);
    return r;
  }
  if (target === 'division') {
    // Unarchive restore: re-create the row on the issue's division sheet (find-or-append).
    const sid = divisionSheetId(esc.division);
    if (!sid) return { row: null, action: 'skipped' };
    return pushEscToSheetId(esc, sid, { includeLayerTimes: true, timeoutMs });
  }
  if (ROUTE_ROW_COL[target]) {
    const r = await pushRouteToSheet(esc, target, { timeoutMs });
    await sb.from('escalations').update({ last_synced_at: now, [ROUTE_ROW_COL[target]]: r.row }).eq('issue_id', job.issue_id);
    return r;
  }
  throw new Error(`unknown sheet job target ${target}`);
}

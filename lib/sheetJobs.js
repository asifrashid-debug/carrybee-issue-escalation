// Writes one queued sheet job. Used by /api/sync/drain. The job's payload.target says which sheet and column.
// Reads the escalation fresh from the DB, so the sheet gets the latest saved values, not the values from the POST.
import { pushToSheet, pushRouteToSheet } from './sheets';
import { pushIrRow } from './irSheet';
import { OUTBOUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';

const ROUTE_ROW_COL = { central_sort: 'central_sort_sheet_row', tnl: 'tnl_sheet_row' };

export async function writeSheetJob(sb, job, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const target = job.payload?.target;
  const { data: esc, error } = await sb.from('escalations').select('*').eq('issue_id', job.issue_id).single();
  if (error || !esc) throw new Error(`escalation ${job.issue_id} not found`);
  const now = new Date().toISOString();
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
  if (ROUTE_ROW_COL[target]) {
    const r = await pushRouteToSheet(esc, target, { timeoutMs });
    await sb.from('escalations').update({ last_synced_at: now, [ROUTE_ROW_COL[target]]: r.row }).eq('issue_id', job.issue_id);
    return r;
  }
  throw new Error(`unknown sheet job target ${target}`);
}

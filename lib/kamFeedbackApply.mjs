// Writes a planned KAM feedback upload (lib/kamFeedbackCsv.mjs): the escalations rows, the audit
// log, and one queued hub-sheet write per changed issue. Takes the Supabase client and the
// zone -> spreadsheet lookup as parameters, so it can be tested with a fake client.
import { FEEDBACK_PENDING } from './feedback.js';
import { sheetJobRow } from './sheetQueue.mjs';
import { groupUpdates, auditRows } from './kamFeedbackCsv.mjs';

export const ID_CHUNK = 200;     // issue ids per .in() filter (they travel in the request URL)
export const INSERT_CHUNK = 500;

// updates: plan.updates from planFeedbackUpload.
// Returns { updated, closed, sheet_jobs, no_sheet, failed: [{ issue_id, reason }], audit_error, queue_error }.
export async function applyFeedbackUpload(sb, updates, { actorEmail, nowIso = new Date().toISOString(), sheetIdForZone }) {
  // 1) Database. One UPDATE per group and chunk. The filters make sure a row is changed only if it
  //    is still Pending, still live, and nobody edited it since the plan was made a moment ago.
  const changed = [];
  const failed = [];
  const audits = [];
  let closed = 0;
  for (const g of groupUpdates(updates, nowIso)) {
    for (let i = 0; i < g.ids.length; i += ID_CHUNK) {
      const part = g.ids.slice(i, i + ID_CHUNK);
      let q = sb.from('escalations').update(g.patch).in('issue_id', part)
        .eq('kam_feedback_status', FEEDBACK_PENDING).eq('is_archived', false);
      q = g.oldVersion === null ? q.is('row_version', null) : q.eq('row_version', g.oldVersion);
      q = g.oldStatus === null ? q.is('issue_status', null) : q.eq('issue_status', g.oldStatus);
      const { data, error } = await q.select('issue_id,zone,route_hub');
      if (error) { for (const issue_id of part) failed.push({ issue_id, reason: error.message }); continue; }
      const done = new Set((data || []).map((r) => r.issue_id));
      for (const issue_id of part) if (!done.has(issue_id)) failed.push({ issue_id, reason: 'Changed by someone else during the upload' });
      changed.push(...(data || []));
      audits.push(...auditRows(g, part.filter((id) => done.has(id)), actorEmail));
      if (g.patch.issue_status === 'Closed') closed += done.size;
    }
  }

  // 2) Audit log.
  let auditError = null;
  for (let i = 0; i < audits.length; i += INSERT_CHUNK) {
    const { error } = await sb.from('audit_log').insert(audits.slice(i, i + INSERT_CHUNK));
    if (error) auditError = error.message;
  }

  // 3) Hub sheets: queue one write per changed issue that has a hub-sheet row. The queue cron
  //    reads the issue fresh from the database when it writes, so the sheet gets the saved values.
  const jobs = [];
  let noSheet = 0;
  for (const esc of changed) {
    const sid = esc.route_hub === false ? null : sheetIdForZone(esc.zone);
    if (!sid) { noSheet++; continue; }
    jobs.push({ ...sheetJobRow(esc, sid, 'hub', { bulk: true, source: 'kam_feedback_csv' }), status: 'queued', retries: 0 });
  }
  let queued = 0;
  let queueError = null;
  for (let i = 0; i < jobs.length; i += INSERT_CHUNK) {
    const part = jobs.slice(i, i + INSERT_CHUNK);
    const { error } = await sb.from('sync_log').insert(part);
    if (error) queueError = error.message; else queued += part.length;
  }

  return { updated: changed.length, closed, sheet_jobs: queued, no_sheet: noSheet, failed, audit_error: auditError, queue_error: queueError };
}

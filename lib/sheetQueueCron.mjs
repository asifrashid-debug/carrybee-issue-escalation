// Background drain for the sheet-write queue. The browser drain endpoint is useful for
// immediate feedback, but it cannot be the only worker: a submit can succeed in Supabase
// and the browser can close before /api/sync/drain runs. Vercel Cron calls this every minute.
import { CLAIM_STALE_MS, DRAIN_LIMIT, drainSheetQueue } from './sheetQueue.mjs';

export const CRON_BATCHES_PER_SHEET = 2;
const QUEUED_PAGE_SIZE = 1000;

// A queued job is always eligible. A processing job is eligible only after the same
// stale timeout used by claimNextJob(), so a crashed worker is recovered without
// stealing a job from a healthy worker that is still writing it.
export function queuedSheetIds(rows, nowMs = Date.now(), staleMs = CLAIM_STALE_MS) {
  const staleBefore = nowMs - staleMs;
  const ids = new Set();
  for (const row of rows || []) {
    const id = String(row?.spreadsheet_id || '').trim();
    if (!id) continue;
    if (row.status === 'queued') {
      ids.add(id);
      continue;
    }
    if (row.status !== 'processing') continue;
    const updated = Date.parse(row.updated_at);
    if (!Number.isFinite(updated) || updated < staleBefore) ids.add(id);
  }
  return [...ids];
}

function prioritize(ids, prioritySheetIds) {
  const rank = new Map((prioritySheetIds || []).filter(Boolean).map((id, i) => [id, i]));
  return [...ids].sort((a, b) => (rank.get(a) ?? 1_000) - (rank.get(b) ?? 1_000) || a.localeCompare(b));
}

// Drains a bounded number of jobs for every sheet that has eligible work. The bound
// keeps the cron request inside Vercel's function duration; the next run continues.
export async function drainQueuedSheets({
  sb,
  writeJob,
  holder,
  prioritySheetIds = [],
  batchesPerSheet = CRON_BATCHES_PER_SHEET,
  nowMs = () => Date.now(),
  drain = drainSheetQueue,
}) {
  const { data, error } = await sb.from('sync_log')
    .select('spreadsheet_id, status, updated_at')
    .in('status', ['queued', 'processing'])
    .not('spreadsheet_id', 'is', null)
    .order('spreadsheet_id', { ascending: true })
    .limit(QUEUED_PAGE_SIZE);
  if (error) throw new Error(`sync_log read failed: ${error.message}`);

  const sheetIds = prioritize(queuedSheetIds(data, nowMs()), prioritySheetIds);
  const totals = { sheets: sheetIds.length, busy: false, done: 0, failed: 0, more: false, errors: [] };

  for (const spreadsheetId of sheetIds) {
    for (let batch = 0; batch < batchesPerSheet; batch++) {
      try {
        const result = await drain({
          sb,
          spreadsheetId,
          holder,
          writeJob,
          limit: DRAIN_LIMIT,
          nowMs,
        });
        totals.busy ||= result.busy;
        totals.done += result.done;
        totals.failed += result.failed;
        totals.more ||= result.more;
        if (result.busy || !result.more) break;
      } catch (err) {
        totals.errors.push({ spreadsheetId, error: String(err?.message || err) });
        break;
      }
    }
  }

  return totals;
}

// Single-writer queue for sheet writes: hub (ISD / OSD / CTG), IR, Central Sort and TNL.
//
// Why: the escalation POST used to wait for the sheet write (read column A, write the row, read it back)
// before it answered. Two submits could also pick the same empty row and overwrite each other.
//
// How:
//  - The POST saves the escalation, inserts a sync_log row with status 'queued' and the sheet id, and answers.
//  - drainSheetQueue() runs later (the browser calls /api/sync/drain). It takes a lease on the sheet, so only
//    one drain writes to that sheet at a time, then claims each queued job and writes it.
//  - A job that fails goes back to 'queued' with retries+1, and is dropped to 'failed' after MAX_ATTEMPTS.
//
// Everything here takes the Supabase client as a parameter, so it can be tested with a fake client.

export const LEASE_MS = 120_000; // a drain holds the sheet this long at most
export const CLAIM_STALE_MS = 5 * 60_000; // a 'processing' job older than this is taken back
export const MAX_ATTEMPTS = 3;
export const DRAIN_LIMIT = 10; // jobs per drain call; the caller calls again when there is more
const FREE = 'free';

export function leaseKey(spreadsheetId) {
  return `sheet_writer:${spreadsheetId}`;
}

// Takes the lease for a sheet if it is free or expired. Returns the lease, or null when another drain holds it.
export async function acquireLease(sb, spreadsheetId, holder, nowMs = Date.now(), ttlMs = LEASE_MS) {
  const key = leaseKey(spreadsheetId);
  await sb.from('app_config').upsert(
    { key, value: { holder: FREE, until: null }, description: 'Single-writer lease for a hub sheet (lib/sheetQueue.mjs)' },
    { onConflict: 'key', ignoreDuplicates: true },
  );
  const until = new Date(nowMs + ttlMs).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  // 1. The lease is free.
  let r = await sb.from('app_config').update({ value: { holder, until } }).eq('key', key).eq('value->>holder', FREE).select('key');
  if (!r.error && r.data?.length) return { key, holder, until };
  // 2. Another drain held it, but its lease has run out.
  r = await sb.from('app_config').update({ value: { holder, until } }).eq('key', key).lt('value->>until', nowIso).select('key');
  if (!r.error && r.data?.length) return { key, holder, until };
  return null;
}

export async function releaseLease(sb, lease) {
  if (!lease) return;
  await sb.from('app_config').update({ value: { holder: FREE, until: null } }).eq('key', lease.key).eq('value->>holder', lease.holder);
}

// Claims the oldest queued job for this sheet (or a stale 'processing' one), skipping jobs already tried in this drain.
// The status check on the update means two claimants cannot both win the same job.
export async function claimNextJob(sb, spreadsheetId, skipIds = [], nowMs = Date.now()) {
  const skip = new Set(skipIds);
  const nowIso = new Date(nowMs).toISOString();
  const staleIso = new Date(nowMs - CLAIM_STALE_MS).toISOString();
  const pick = async (status, extra) => {
    let q = sb.from('sync_log').select('id, issue_id, status, retries, payload')
      .eq('spreadsheet_id', spreadsheetId).eq('status', status).order('id', { ascending: true }).limit(skipIds.length + 5);
    if (extra) q = extra(q);
    const { data, error } = await q;
    if (error) throw new Error(`sync_log read failed: ${error.message}`);
    return (data || []).find((j) => !skip.has(j.id)) || null;
  };
  let job = await pick('queued');
  if (!job) job = await pick('processing', (q) => q.lt('updated_at', staleIso));
  if (!job) return null;
  const { data: won, error } = await sb.from('sync_log')
    .update({ status: 'processing', updated_at: nowIso })
    .eq('id', job.id).eq('status', job.status).select('id, issue_id, status, retries, payload');
  if (error) throw new Error(`sync_log claim failed: ${error.message}`);
  if (!won?.length) return claimNextJob(sb, spreadsheetId, [...skipIds, job.id], nowMs); // someone else got it
  return won[0];
}

async function markDone(sb, job, nowMs) {
  await sb.from('sync_log').update({ status: 'success', updated_at: new Date(nowMs).toISOString() }).eq('id', job.id);
}

async function markFailed(sb, job, err, nowMs) {
  const retries = (job.retries || 0) + 1;
  const status = retries < MAX_ATTEMPTS ? 'queued' : 'failed';
  await sb.from('sync_log').update({
    status, retries, error_message: String(err?.message || err), updated_at: new Date(nowMs).toISOString(),
  }).eq('id', job.id);
  return status;
}

// Drains up to `limit` jobs for one sheet. writeJob(job) must write the job and resolve, or throw.
// Returns { busy, done, failed, more }. `more` means the limit was reached, so the caller should drain again.
export async function drainSheetQueue({ sb, spreadsheetId, holder, writeJob, limit = DRAIN_LIMIT, nowMs = () => Date.now() }) {
  const lease = await acquireLease(sb, spreadsheetId, holder, nowMs());
  if (!lease) return { busy: true, done: 0, failed: 0, more: false };
  const out = { busy: false, done: 0, failed: 0, more: false };
  const tried = [];
  try {
    for (let i = 0; i < limit; i++) {
      const job = await claimNextJob(sb, spreadsheetId, tried, nowMs());
      if (!job) break;
      tried.push(job.id);
      try {
        await writeJob(job);
        await markDone(sb, job, nowMs());
        out.done++;
      } catch (e) {
        await markFailed(sb, job, e, nowMs());
        out.failed++;
      }
      if (i === limit - 1) out.more = true;
    }
  } finally {
    await releaseLease(sb, lease);
  }
  return out;
}

// Queues one sheet write for an escalation. target: 'hub' | 'ir' | 'central_sort' | 'tnl'.
// Returns { queued: true } or { queued: false, error }. Never writes to the sheet itself.
// extra lands in the job payload (e.g. { blank: true } for the archive cleanup jobs).
// The sync_log row for one sheet job, without its status. Shared with bulk callers that insert
// many queued jobs in one request (app/api/admin/kam-feedback).
export function sheetJobRow(esc, spreadsheetId, target, extra = {}) {
  return { direction: 'db_to_sheet', issue_id: esc.issue_id, spreadsheet_id: spreadsheetId || null, payload: { target, zone: esc.zone || null, ...extra } };
}

export async function enqueueSheetJob(sb, esc, spreadsheetId, target, extra = {}) {
  const row = sheetJobRow(esc, spreadsheetId, target, extra);
  if (!spreadsheetId) {
    await sb.from('sync_log').insert({ ...row, status: 'failed', error_message: `No sheet for ${target} (${esc.zone || ''})`, retries: 0 });
    return { queued: false, error: `No sheet for ${target} (${esc.zone || ''})` };
  }
  const { error } = await sb.from('sync_log').insert({ ...row, status: 'queued', retries: 0 });
  if (error) return { queued: false, error: error.message };
  return { queued: true };
}

export function enqueueHubWrite(sb, esc, spreadsheetId) {
  return enqueueSheetJob(sb, esc, spreadsheetId, 'hub');
}
export function enqueueIrWrite(sb, esc, spreadsheetId) {
  return enqueueSheetJob(sb, esc, spreadsheetId, 'ir');
}
export function enqueueRouteWrite(sb, esc, route, spreadsheetId) {
  return enqueueSheetJob(sb, esc, spreadsheetId, route);
}

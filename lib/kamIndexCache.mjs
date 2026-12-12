// Merchant -> KAM index for the Ops Issues sync, kept between runs on a warm server instance.
//
// The sync runs every 5 minutes and used to read all of business_master (~11k rows, 11 pages) every
// run — the single biggest consumer of database time. business_master only changes through the KAM
// funnel upload (app/api/business/upload), and every upload writes a business_upload_log row. So the
// index is rebuilt only when the newest upload-log row changes (id, status or finish time), or when it
// is older than MAX_AGE_MS as a safety net for edits made outside the upload (e.g. the SQL editor).
// If the upload log cannot be read, the index is rebuilt (never serve a possibly stale index silently).
import { buildKamIndex } from './opsIssues.mjs';

export const KAM_INDEX_MAX_AGE_MS = 60 * 60 * 1000;

let cache = null; // { at, stamp, index, masterRows }

// Exported for tests.
export function resetKamIndexCache() { cache = null; }

export async function uploadStamp(sb) {
  const { data, error } = await sb.from('business_upload_log').select('id,status,finished_at').order('id', { ascending: false }).limit(1);
  if (error) return null;
  const r = data?.[0];
  return r ? `${r.id}:${r.status}:${r.finished_at || ''}` : 'none';
}

// readMasters: () => Promise<rows[]> — the full paged business_master read (business_name, kam_name, is_active).
export async function loadKamIndex(sb, readMasters, now = Date.now()) {
  const stamp = await uploadStamp(sb);
  if (cache && stamp !== null && cache.stamp === stamp && now - cache.at < KAM_INDEX_MAX_AGE_MS) {
    return { index: cache.index, masterRows: cache.masterRows, cached: true };
  }
  const masters = await readMasters();
  const index = buildKamIndex(masters);
  cache = { at: now, stamp, index, masterRows: masters.length };
  return { index, masterRows: masters.length, cached: false };
}

// Applies one division sheet row's changes to the DB. Shared by the on-edit webhook
// (app/api/webhook/division-sheet/route.js). lib/divisionPull.js keeps its own inline copy
// for the polling path - deliberately not refactored, so the shipped 655/655 suite stays untouched.
//
// Rules come from lib/divisionPull.mjs (buildPatch): row_version + 1, updated_at now,
// completed_at on Completed (first completion kept), issue_response_datetime on the first layer response.
// Empty sheet text is stored as null.
//
// The update is guarded: it only lands if row_version is still the value we read. A concurrent DB write
// bumps the version first, our update matches 0 rows, and we report 'raced' instead of overwriting.

import { notifyHubResponse } from './notify.js';
import { buildPatch } from './divisionPull.mjs';
import { fmtDhaka } from './divisionRows.mjs';

// opts: { division | zone, issueId, dbRow, changes, sid }
//   changes: [{ field, from, to }] from planPullRow.
//   sid:     the sheet's spreadsheet id, for sync_log.spreadsheet_id.
//   zone:    when set (ISD/CTG hub sheets), the audit actor and sync_log payload are tagged
//            zone:<zone> instead of division:<division>.
// inject.notify: swappable for tests.
//
// Returns:
//   { status: 'applied', updated, version, stamp }  stamp = the AE baseline to write back to the sheet
//   { status: 'raced' }                             DB row moved under us; picked up on the next edit
//   { status: 'error', error }                      DB write failed
export async function applyRowChanges(sb, opts, { notify = notifyHubResponse } = {}) {
  const { division = null, zone = null, issueId, dbRow, changes, sid } = opts;
  if (!changes || !changes.length) return { status: 'noop' };
  if (!dbRow) return { status: 'error', error: 'no db row' };

  const tag = zone ? `zone:${zone}` : `division:${division}`;
  const scope = zone ? { zone } : { division };

  const nowIso = new Date().toISOString();
  const patch = buildPatch(dbRow, changes, nowIso);

  const { data, error } = await sb.from('escalations').update(patch)
    .eq('issue_id', issueId).eq('row_version', dbRow.row_version).select('*');
  if (error) return { status: 'error', error: error.message };
  if (!data || !data.length) return { status: 'raced' };

  const updated = data[0];

  await sb.from('audit_log').insert(changes.map((c) => ({
    issue_id: issueId,
    field_name: c.field,
    old_value: c.from || null,
    new_value: c.to || '',
    actor_email: tag,
    source: 'sheet',
  })));

  await sb.from('sync_log').insert({
    direction: 'sheet_to_db',
    issue_id: issueId,
    spreadsheet_id: sid,
    status: 'success',
    payload: { ...scope, changes },
  });

  for (const c of changes) {
    try { await notify(sb, updated, c.field, c.to); } catch { /* a notification never blocks the write */ }
  }

  // Baseline for the conflict check: AD (Row Version) and AE (Last Synced At), so the row does not
  // look conflicted on the next edit. The caller writes these two cells back to the sheet.
  return { status: 'applied', updated, version: updated.row_version, stamp: fmtDhaka(nowIso) };
}

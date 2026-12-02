// Division sheet rules that match the OSD sheet (apps-script/Code.gs + /api/webhook/sheet). Pure: no network.
//
// 1. Final Response rule: Ops Status cannot become Completed without Final Response text, and Final Response
//    cannot be cleared while Ops Status is Completed. A blocked cell is reverted to the stored value.
// 2. Y (Issue Response Date & Time): the first layer response time. Written only into a blank Y cell.
// 3. AD:AI (Row Version, Last Synced, Completed At, Issue Pick, Issue Resolution, Overall Validation)
//    and AK:AM (per-layer response times): written from the database on every apply.

import { completionBlock, clearBlock } from './finalResponse.js';
import { fmtDhaka } from './divisionRows.mjs';

const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());

export const COL_Y_IDX = 24;          // Y, zero-based
export const COL_OPS_STATUS_A1 = 'AA';
export const COL_FINAL_A1 = 'T';

// changes: [{ field, from, to }] from planPullRow(). cur: the DB row before this edit.
// The rule is checked against the row as it will be after this paste, so a paste that sets Final Response and
// Ops Status = Completed together is allowed. Returns { allowed, blocked: [{ field, error, revertTo, a1 }] }.
export function guardFinalResponse(cur, changes) {
  const post = { ...(cur || {}) };
  for (const c of changes || []) post[c.field] = c.to;
  const allowed = [];
  const blocked = [];
  for (const c of changes || []) {
    let block = null;
    if (c.field === 'ops_status') block = completionBlock({ ...cur, final_response: post.final_response }, c.to);
    if (!block && c.field === 'final_response') block = clearBlock({ ...cur, ops_status: post.ops_status }, c.field, c.to);
    if (!block) { allowed.push(c); continue; }
    const a1 = c.field === 'ops_status' ? COL_OPS_STATUS_A1 : c.field === 'final_response' ? COL_FINAL_A1 : null;
    blocked.push({ field: c.field, error: block.error, revertTo: txt(cur?.[c.field]), a1 });
  }
  return { allowed, blocked };
}

// Y is written only when the sheet cell is blank and the database has the first-response time.
export function responseStampValue(sheetValues, updated) {
  if (!updated?.issue_response_datetime) return null;
  return txt(sheetValues?.[COL_Y_IDX]) === '' ? fmtDhaka(updated.issue_response_datetime) : null;
}

// The writes for one applied row, as [{ range, values, option }].
// option is the valueInputOption for that range, so the caller can send one batchUpdate per option:
//   - Y and AF (dates) use USER_ENTERED so Sheets stores real date-times, like OSD.
//   - AD:AE stay RAW: AE is the conflict baseline and must stay the exact text that divisionPull.mjs parses.
//   - AG:AI are plain text, sent as USER_ENTERED with AF.
// derived: [pick, resolution, overall] from derivedCells(). version: row_version. stamp: last-synced text.
// advanceAe: false keeps the old AE (a row with unresolved conflicts must stay visible as conflicted on the
// next edit), so only AD is written. AD always advances after a successful apply.
export function applyWrites(row, { sheetValues, updated, derived, version, stamp, advanceAe = true }) {
  const writes = [];
  const y = responseStampValue(sheetValues, updated);
  if (y) writes.push({ range: `'Active'!Y${row}`, values: [[y]], option: 'USER_ENTERED' });
  writes.push(advanceAe
    ? { range: `'Active'!AD${row}:AE${row}`, values: [[String(version), stamp]], option: 'RAW' }
    : { range: `'Active'!AD${row}`, values: [[String(version)]], option: 'RAW' });
  writes.push({
    range: `'Active'!AF${row}:AI${row}`,
    values: [[fmtDhaka(updated?.completed_at), ...(derived || ['', '', ''])]],
    option: 'USER_ENTERED',
  });
  // These are mirrors, never client-entered times: AK/AL/AM come only from the DB row.
  writes.push({
    range: `'Active'!AK${row}:AM${row}`,
    values: [[
      fmtDhaka(updated?.layer1_response_time),
      fmtDhaka(updated?.layer2_response_time),
      fmtDhaka(updated?.layer3_response_time),
    ]],
    option: 'USER_ENTERED',
  });
  return writes;
}

// Split writes into one values.batchUpdate body per valueInputOption.
export function batchByOption(spreadsheetId, writes) {
  const groups = new Map();
  for (const w of writes) {
    if (!groups.has(w.option)) groups.set(w.option, []);
    groups.get(w.option).push({ range: w.range, values: w.values });
  }
  return [...groups].map(([valueInputOption, data]) => ({
    spreadsheetId,
    requestBody: { valueInputOption, data },
  }));
}

// The write that reverts a blocked cell to the stored value.
export function revertWrite(row, blockedItem) {
  return { range: `'Active'!${blockedItem.a1}${row}`, values: [[blockedItem.revertTo]] };
}

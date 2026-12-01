// Division sheet 'Ops Issues' tab -> DB write-back. Pure logic, no network. lib/divisionOpsIo.js does the I/O.
//
// The tab is A to M (13 columns), the same layout as the OSD master sheet's Ops Issues tab:
//   A Issue ID   B Issue Raise Time   C Consignment ID   D Merchant Name   E Issue Category   F Issue Sub Category
//   G HUB Feedback   H HUB Name   I KAM Name   J Issue Status   K Validation   L KAM Feedback   M Team Lead Feedback
// N (Response Within), O and P (SLA) are formulas and Q, R are hidden helpers; the app never reads or writes them.
//
// A team lead edits J, K, L or M on their own division sheet. The Apps Script trigger sends the row plus the
// 0-based indexes the edit touched, so only those cells are written back:
//   - J (Issue Status) must hold a lifecycle status, and K (Validation) a validation value. Neither can be cleared.
//   - L (KAM Feedback) and M (Team Lead Feedback) are free text. An empty cell clears the field.
// An edited cell wins over the stored value: the trigger fires on the team lead's own keystroke, so there is no
// older row to protect. Lifecycle stamps (picked_at, resolved_at) are not written here - they come from the sheet's
// helper columns through the mirror, which recalculates them from the J value written to the master sheet.

import { STATUSES, VALIDATIONS } from './opsLifecycle.mjs';
import { KAM_FEEDBACK_MAX, colLetter } from './opsIssues.mjs';

export const OPS_TAB = 'Ops Issues';
export const OPS_WIDTH = 13;                  // A:M
export const OPS_EDIT_COLS = [10, 11, 12, 13]; // 1-based J, K, L, M - the columns the trigger fires on
export const IDX_OPS_ISSUE_ID = 0;             // A

const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());

// The editable columns, with their sheet letter derived from the index (never hard-coded).
export const OPS_EDIT_FIELDS = [
  { idx: 9, field: 'issue_status', label: 'Issue Status', dropdown: STATUSES },
  { idx: 10, field: 'validation', label: 'Validation', dropdown: VALIDATIONS },
  { idx: 11, field: 'kam_feedback', label: 'KAM Feedback' },
  { idx: 12, field: 'team_lead_feedback', label: 'Team Lead Feedback' },
].map((f) => ({ ...f, a1: colLetter(f.idx) }));

// Plans one division Ops Issues edit.
//   values: the 13 cells of the row (A first). dbRow: the stored Ops Issue. changed: 0-based indexes touched,
//   or null when the caller does not know (then every editable column is compared).
// Returns { changes: [{ field, a1, from, to }], blocked: [{ field, a1, label, error, revertTo }] }.
export function planOpsEdit(values, dbRow, { changed = null } = {}) {
  const edited = changed === null || changed === undefined ? null : new Set([...changed].map(Number));
  const changes = [];
  const blocked = [];
  for (const { idx, field, label, a1, dropdown } of OPS_EDIT_FIELDS) {
    if (edited && !edited.has(idx)) continue;
    const sheetVal = txt(values?.[idx]);
    const dbVal = txt(dbRow?.[field]);
    if (sheetVal === dbVal) continue;

    if (dropdown) {
      if (!sheetVal) {
        blocked.push({ field, a1, label, error: `${label} cannot be cleared`, revertTo: dbVal });
        continue;
      }
      if (!dropdown.includes(sheetVal)) {
        blocked.push({ field, a1, label, error: `${label} must be one of: ${dropdown.join(', ')}`, revertTo: dbVal });
        continue;
      }
    } else if (sheetVal.length > KAM_FEEDBACK_MAX) {
      blocked.push({ field, a1, label, error: `${label} is limited to ${KAM_FEEDBACK_MAX} characters`, revertTo: dbVal });
      continue;
    }
    changes.push({ field, a1, from: dbVal || null, to: sheetVal === '' ? null : sheetVal });
  }
  return { changes, blocked };
}

// Sheet cells for the accepted changes, keyed by column letter - the shape writeOpsCells() takes.
export function opsCellsFor(changes) {
  const cells = {};
  for (const c of changes || []) cells[c.a1] = c.to ?? '';
  return cells;
}

// DB patch for the accepted changes. An empty feedback cell is stored as null.
export function opsDbPatch(changes) {
  const patch = {};
  for (const c of changes || []) patch[c.field] = c.to ?? null;
  return patch;
}

// The writes that put a blocked cell back to the stored value, as values.batchUpdate data.
export function opsRevertWrites(row, blocked) {
  return (blocked || []).map((b) => ({ range: `'${OPS_TAB}'!${b.a1}${row}`, values: [[b.revertTo ?? '']] }));
}

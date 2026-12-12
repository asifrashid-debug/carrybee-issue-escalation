// Ops Issues lifecycle: status, pick and resolve windows, KAM validation. Pure rules, no network or DB calls.
// Used by the sync job (lib/opsIssueSync.js), the PATCH route and the KAM Feedback tab.
//
// Flow (set by the KAM in the tracker, mirrored to the sheet's Issue Status column):
//   Raised  (automatic: the sync sets it when ops adds a new row)
//   -> Picked (KAM picks the issue)
//   -> In Progress
//   -> Resolved or Not Resolved (closes the issue)
// Windows:
//   pick: 1 office hour from raised_at; KAM feedback: 1 office hour from picked_at.
//     Office hours are 12:00-20:00 Asia/Dhaka, every day. A raise after 20:00 starts the clock at
//     12:00 the next day; a raise before 12:00 starts it at 12:00 the same day (lib/officeHours.js).
//     Both deadlines are worked out from the timestamps, so a stored pick_due_at is never trusted.
//   resolve (close): within 24 hours of raised_at (wall clock, the stored resolve_due_at).
// A missed window is flagged in the tracker. It does not block the action.
// Validation (sheet column K) and KAM Feedback (sheet column L) are set by the named KAM only after the issue is picked.

import { L } from './opsIssues.mjs';
import { addOfficeMinutes } from './officeHours.js';

export const RAISED = 'Raised';
export const STATUSES = ['Raised', 'Picked', 'In Progress', 'Resolved', 'Not Resolved'];
export const CLOSED_STATUSES = ['Resolved', 'Not Resolved'];
export const VALIDATIONS = ['Valid', 'Invalid', 'Duplicate', 'No proper info'];
export const PICK_WINDOW_MIN = 60;      // office minutes
export const FEEDBACK_WINDOW_MIN = 60;  // office minutes, from the pick
export const RESOLVE_WINDOW_H = 24;
export const OPS_OFFICE_HOURS = '12:00–20:00';

export const PICK_REQUIRED_FEEDBACK_ERROR = 'Pick the issue before adding validation or KAM feedback.';

// Only Raised blocks feedback. Picked and every later lifecycle status qualify.
export function canProvideOpsFeedback(issue) {
  return Boolean(issue) && issue.issue_status !== RAISED;
}

export function requirePickedForFeedback(issue) {
  return canProvideOpsFeedback(issue) ? null : { status: 409, error: PICK_REQUIRED_FEEDBACK_ERROR };
}

// Lifecycle actions (especially Pick) remain available to the named KAM even
// while validation and feedback are locked on a Raised issue.
export function canManageOpsLifecycle(issue) {
  return Boolean(issue) && !CLOSED_STATUSES.includes(issue.issue_status);
}

const MIN = 60e3;
const HOUR = 3600e3;
const ms = (t) => (t == null || t === '' ? null : new Date(t).getTime());
const iso = (t) => new Date(t).toISOString();

// action -> the status it moves from and to, the timestamp it sets, and the user it records (or null).
export const ACTIONS = {
  pick: { from: 'Raised', to: 'Picked', stamp: 'picked_at', by: 'picked_by' },
  start: { from: 'Picked', to: 'In Progress', stamp: 'in_progress_at', by: null },
  resolve: { from: 'In Progress', to: 'Resolved', stamp: 'closed_at', by: 'closed_by' },
  not_resolved: { from: 'In Progress', to: 'Not Resolved', stamp: 'closed_at', by: 'closed_by' },
};

// A deadline `minutes` office minutes after `from` (12:00-20:00 Dhaka). ISO string, or null without a valid time.
export function officeDue(from, minutes) {
  const t = ms(from);
  return t == null || !Number.isFinite(t) ? null : iso(addOfficeMinutes(t, minutes, 12));
}

// Pick deadline: 1 office hour after the raise.
export function pickDueAt(issue) {
  return officeDue(issue?.raised_at, PICK_WINDOW_MIN);
}

// KAM feedback deadline: 1 office hour after the pick (feedback opens at the pick). Null before the pick.
export function feedbackDueAt(issue) {
  return officeDue(issue?.picked_at, FEEDBACK_WINDOW_MIN);
}

// The issue with its office-hour deadlines filled in (pick_due_at replaced, feedback_due_at added).
export function withOpsDeadlines(issue) {
  if (!issue) return issue;
  return { ...issue, pick_due_at: pickDueAt(issue) ?? issue.pick_due_at ?? null, feedback_due_at: feedbackDueAt(issue) };
}

// The deadlines for an issue raised at raisedAt (ISO string or Date).
export function windowsFrom(raisedAt) {
  const t = ms(raisedAt);
  return { pick_due_at: officeDue(raisedAt, PICK_WINDOW_MIN), resolve_due_at: iso(t + RESOLVE_WINDOW_H * HOUR) };
}

// Lifecycle fields for a new issue (the sync inserts these with the row).
export function newIssueLifecycle(now) {
  const raised = iso(now);
  return { issue_status: RAISED, raised_at: raised, ...windowsFrom(raised) };
}

// Applies a status action. Returns { error, status } or { from, patch, rollback, cells }.
//   patch: the ops_issues columns to set. rollback: the values to restore if the sheet write fails.
//   cells: the sheet cells to write (the Issue Status column, looked up from L).
export function applyAction(issue, action, email, now) {
  if (!issue) return { status: 404, error: 'Issue not found' };
  const a = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!a) return { status: 400, error: 'Unknown action' };
  if (issue.issue_status !== a.from) {
    return { status: 409, error: `This issue is "${issue.issue_status || 'not raised'}". Moving to "${a.to}" needs it to be "${a.from}".` };
  }
  const patch = { issue_status: a.to, [a.stamp]: iso(now) };
  const rollback = { issue_status: a.from, [a.stamp]: null };
  if (a.by) { patch[a.by] = email; rollback[a.by] = null; }
  return { from: a.from, patch, rollback, cells: { [L.issue_status]: a.to } };
}

// Applies a validation after the named KAM has picked the issue. Returns { error, status } or { patch, rollback, cells }.
export function applyValidation(issue, value, email, now) {
  if (!issue) return { status: 404, error: 'Issue not found' };
  const pickRequired = requirePickedForFeedback(issue);
  if (pickRequired) return pickRequired;
  const v = String(value ?? '').trim();
  if (!VALIDATIONS.includes(v)) return { status: 400, error: `Validation must be one of: ${VALIDATIONS.join(', ')}` };
  return {
    patch: { validation: v, validated_at: iso(now), validated_by: email },
    rollback: { validation: issue.validation ?? null, validated_at: issue.validated_at ?? null, validated_by: issue.validated_by ?? null },
    cells: { [L.validation]: v },
  };
}

// A feedback save on a Picked issue starts it: the KAM providing feedback means work has
// begun, so the status moves Picked → In Progress with the same stamp and sheet cell (J)
// the explicit 'start' action writes. Content-only — an empty feedback save never moves
// the status. Returns { patch, rollback, cells } or null when nothing should happen.
export function feedbackStartPatch(issue, hasContent, now = new Date()) {
  if (!hasContent || issue?.issue_status !== 'Picked') return null;
  return {
    patch: { issue_status: 'In Progress', in_progress_at: iso(now) },
    rollback: { issue_status: 'Picked', in_progress_at: issue.in_progress_at ?? null },
    cells: { [L.issue_status]: 'In Progress' },
  };
}

// Where an issue stands against its windows. Minutes are negative when overdue.
// pick:     n/a | pick_due | pick_overdue | picked_on_time | picked_late
// feedback: n/a (not picked) | feedback_due | feedback_overdue | feedback_saved
// resolve:  n/a | resolve_due | resolve_overdue | closed_on_time | closed_late
export function dueState(issue, now = new Date()) {
  const t = now.getTime();
  const raised = ms(issue?.raised_at);
  if (raised == null) return { pick: 'n/a', feedback: 'n/a', resolve: 'n/a', minutesToPick: null, minutesToFeedback: null, hoursToResolve: null, overdue: false };
  const pickDue = ms(pickDueAt(issue));
  const resolveDue = ms(issue.resolve_due_at);
  const feedbackDue = ms(feedbackDueAt(issue));
  let feedback = 'n/a';
  if (String(issue.kam_feedback ?? '').trim()) feedback = 'feedback_saved';
  else if (feedbackDue != null && issue.issue_status !== RAISED) feedback = t > feedbackDue ? 'feedback_overdue' : 'feedback_due';
  let pick;
  if (issue.picked_at) pick = ms(issue.picked_at) > pickDue ? 'picked_late' : 'picked_on_time';
  else if (issue.issue_status !== RAISED) pick = 'n/a';
  else pick = t > pickDue ? 'pick_overdue' : 'pick_due';
  let resolve;
  if (CLOSED_STATUSES.includes(issue.issue_status)) resolve = ms(issue.closed_at) > resolveDue ? 'closed_late' : 'closed_on_time';
  else resolve = t > resolveDue ? 'resolve_overdue' : 'resolve_due';
  const open = !CLOSED_STATUSES.includes(issue.issue_status);
  return {
    pick,
    feedback,
    resolve,
    minutesToPick: pickDue == null ? null : Math.round((pickDue - t) / MIN),
    minutesToFeedback: feedbackDue == null ? null : Math.round((feedbackDue - t) / MIN),
    hoursToResolve: resolveDue == null ? null : Math.round(((resolveDue - t) / HOUR) * 10) / 10,
    overdue: open && (pick === 'pick_overdue' || feedback === 'feedback_overdue' || resolve === 'resolve_overdue'),
  };
}

// Sync plan for one sheet row.
//   dbRow: the existing ops_issues row (or null when the Issue ID is new to the DB).
//   sheet: { issue_status, validation } as typed in the sheet.
// For a new row: status is Raised whatever the sheet says; lifecycle fields are inserted with the row.
// For an existing row: the DB is the source of truth for status and validation. The sheet cell is
// rewritten to match, and the DB values are never overwritten from the sheet.
export function planSyncLifecycle({ dbRow, sheet, now, adoptSheetLifecycle = false }) {
  // A division is the origin of its Ops Issues. When it claims a row that was
  // previously seen only through the OSD mirror, carry the division's status
  // and validation with it; never reset an already-working issue to Raised.
  // This adoption is explicitly limited to origin claims, not tracker mirrors.
  if (dbRow && adoptSheetLifecycle && STATUSES.includes(sheet.issue_status)) {
    const status = sheet.issue_status;
    const validation = VALIDATIONS.includes(sheet.validation) ? sheet.validation : dbRow.validation ?? null;
    const backfill = {};
    // Any status past Raised implies the issue was picked. Closed statuses also
    // need the resolution helper timestamp used by the sheet's SLA formulas.
    if (status !== RAISED && !dbRow.picked_at) backfill.picked_at = iso(now);
    if (CLOSED_STATUSES.includes(status) && !dbRow.closed_at) backfill.closed_at = iso(now);
    return { isNew: false, adopt: true, status, validation, backfill, sheetCells: {} };
  }
  if (!dbRow) {
    return {
      isNew: true,
      insert: newIssueLifecycle(now),
      validation: sheet.validation || null,
      sheetCells: sheet.issue_status === RAISED ? {} : { [L.issue_status]: RAISED },
    };
  }
  // A row from before the lifecycle existed has no status. Give it Raised, with windows from its created_at.
  const backfill = dbRow.issue_status ? null : { issue_status: RAISED, raised_at: dbRow.created_at, ...windowsFrom(dbRow.created_at) };
  const status = dbRow.issue_status || RAISED;
  const validation = dbRow.validation ?? null;
  const sheetCells = {};
  if (String(sheet.issue_status || '') !== status) sheetCells[L.issue_status] = status;
  if (String(sheet.validation || '') !== String(validation || '')) sheetCells[L.validation] = validation || '';
  return { isNew: false, backfill, status, validation, sheetCells };
}

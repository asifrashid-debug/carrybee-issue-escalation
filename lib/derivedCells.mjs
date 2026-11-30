// Derived sheet columns AG-AI, computed by the server and written to the sheet (OSD and division sheets alike).
// Pure: no network. lib/sheets.js re-exports derivedCells, so existing imports keep working.
//
// Pick (AG): first hub response (Y, issue_response_datetime) against 2 office hours. Pending until Y is set.
// Resolution (AH): completed_at minus submitted_at against the category SLA (hours). Pending until completed.
// Overall (AI): 'No Further Escalation' only when KAM feedback is Resolved and ops status is Completed.

import { officeHoursBetween } from './officeHours.js';

const H_MS = 3600e3;
const PICK_SLA_HOURS = 2;

export function derivedCells(e, slaHours) {
  const raised = new Date(e.submitted_at).getTime();
  // Office hours only: 10:00-20:00 Asia/Dhaka, every day. An issue raised after 20:00 starts counting at 10:00 the next day.
  const pickCell = !e.issue_response_datetime ? 'Pending'
    : (officeHoursBetween(e.submitted_at, e.issue_response_datetime) <= PICK_SLA_HOURS ? 'Within SLA' : 'Breached');
  let resCell;
  if (!e.completed_at) resCell = 'Pending';
  else if (slaHours == null) resCell = 'No SLA set';
  else resCell = ((new Date(e.completed_at).getTime() - raised) / H_MS <= slaHours ? 'Within SLA' : 'Breached');
  const overallCell = e.kam_feedback_status === 'Resolved' && e.ops_status === 'Completed'
    ? 'No Further Escalation' : 'escalation needed';
  return [pickCell, resCell, overallCell];
}

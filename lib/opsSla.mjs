// DB-backed values for the division Ops Issues N:P columns.
//
// These mirror the former sheet formulas, but use the canonical ops_issues
// lifecycle record instead of sheet helper columns:
//   N Response Within       -> raised_at, picked_at, issue_status, kam_feedback,
//                             team_lead_feedback and the current time
//   O Issue Pick SLA        -> raised_at, picked_at and the current time
//   P Issue Resolution SLA  -> raised_at, closed_at and the current time
//
// The sheet receives plain text values. Q:R are not read or written here.

import { responseWithinDeadlines } from './responseWithin.mjs';
import { officeHoursBetween } from './officeHours.js';

// Ops Issues N:P keeps its existing 10:00-20:00 Asia/Dhaka SLA window. Division
// Active!U independently uses the approved 12:00-20:00 window in Postgres.
const OPS_OPEN_MINUTE = 10 * 60;

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DHAKA_OFFSET = 6 * HOUR;
const RESOLVE_WINDOW_HOURS = 24;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const timeMs = (value) => {
  if (value == null || value === '') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
};
const secondMs = (value) => {
  const ms = timeMs(value);
  return ms == null ? null : Math.round(ms / 1000) * 1000;
};
const hasText = (value) => value != null && String(value).trim() !== '';

function dhakaParts(ms) {
  const local = ms + DHAKA_OFFSET;
  const dayStart = Math.floor(local / DAY) * DAY;
  return { dayStart, minutes: Math.floor((local - dayStart) / MIN) };
}

// Sheet-formula compatible deadline text: "3:00 PM" on the raise date,
// otherwise "1 Dec 3:00 PM".
function formatDeadline(deadlineIso, raisedAt) {
  const deadlineMs = timeMs(deadlineIso);
  const raisedMs = timeMs(raisedAt);
  if (deadlineMs == null || raisedMs == null) return '';
  const { dayStart, minutes } = dhakaParts(deadlineMs);
  const raisedDay = dhakaParts(raisedMs).dayStart;
  const h24 = Math.floor(minutes / 60);
  const mm = minutes % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  const clock = `${h12}:${String(mm).padStart(2, '0')} ${ampm}`;
  if (dayStart === raisedDay) return clock;
  const date = new Date(deadlineMs + DHAKA_OFFSET);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${clock}`;
}

/**
 * Calculate the three static division-sheet values from one DB record.
 * Returns [Response Within, Issue Pick SLA, Issue Resolution SLA].
 */
export function opsSlaCells(record, now = new Date()) {
  const raisedAt = record?.raised_at;
  const deadlines = responseWithinDeadlines(raisedAt, OPS_OPEN_MINUTE);
  if (!deadlines) return ['', '', ''];

  const nowMs = secondMs(now);
  const pickedMs = secondMs(record?.picked_at);
  const closedMs = secondMs(record?.closed_at);
  const pickDueMs = secondMs(deadlines.layer1);
  const kamDueMs = secondMs(deadlines.layer2);
  const leadDueMs = secondMs(deadlines.layer3);

  let responseWithin;
  if (hasText(record?.kam_feedback) || hasText(record?.team_lead_feedback)) {
    responseWithin = 'Responded';
  } else if (nowMs <= kamDueMs) {
    responseWithin = `KAM needs to provide feedback by ${formatDeadline(deadlines.layer2, raisedAt)}`;
  } else {
    const pickMissed = pickedMs != null ? pickedMs > pickDueMs : String(record?.issue_status || '').trim() === 'Raised';
    if (pickMissed) {
      responseWithin = nowMs <= leadDueMs
        ? `Team Lead feedback by ${formatDeadline(deadlines.layer3, raisedAt)}`
        : 'Overdue';
    } else {
      responseWithin = 'KAM feedback overdue';
    }
  }

  let issuePickSla;
  if (pickedMs != null) issuePickSla = pickedMs <= pickDueMs ? 'Within SLA' : 'Breached';
  else issuePickSla = nowMs > pickDueMs ? 'Breached' : 'Pending';

  let issueResolutionSla;
  if (closedMs != null) {
    issueResolutionSla = officeHoursBetween(raisedAt, record.closed_at) <= RESOLVE_WINDOW_HOURS
      ? 'Within SLA'
      : 'Breached';
  } else {
    issueResolutionSla = officeHoursBetween(raisedAt, now) > RESOLVE_WINDOW_HOURS
      ? 'Breached'
      : 'Pending';
  }

  return [responseWithin, issuePickSla, issueResolutionSla];
}

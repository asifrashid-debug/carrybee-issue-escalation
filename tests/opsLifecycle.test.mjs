import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RAISED, STATUSES, CLOSED_STATUSES, VALIDATIONS, PICK_WINDOW_MIN, RESOLVE_WINDOW_H, ACTIONS,
  FEEDBACK_WINDOW_MIN, pickDueAt, feedbackDueAt, withOpsDeadlines,
  windowsFrom, newIssueLifecycle, applyAction, applyValidation, canManageOpsLifecycle, canProvideOpsFeedback, requirePickedForFeedback, dueState, planSyncLifecycle,
} from '../lib/opsLifecycle.mjs';

const MIN = 60e3;
const HOUR = 3600e3;
const T0 = new Date('2026-11-22T10:00:00Z');
const at = (ms) => new Date(T0.getTime() + ms);
const EMAIL = 'kam@carrybee.com';

// An issue as the DB returns it, raised at T0.
const raised = (over = {}) => ({
  issue_id: 'CB-22-11-K7P3', issue_status: 'Raised', validation: null,
  raised_at: T0.toISOString(), ...windowsFrom(T0), picked_at: null, closed_at: null,
  ...over,
});

test('statuses are the five the user named, in order', () => {
  assert.deepEqual(STATUSES, ['Raised', 'Picked', 'In Progress', 'Resolved', 'Not Resolved']);
  assert.deepEqual(CLOSED_STATUSES, ['Resolved', 'Not Resolved']);
});

test('validation values match the existing dropdown set', () => {
  assert.deepEqual(VALIDATIONS, ['Valid', 'Invalid', 'Duplicate', 'No proper info']);
});

test('windows: pick 1 office hour and close 24 hours from raise', () => {
  assert.equal(PICK_WINDOW_MIN, 60);
  assert.equal(RESOLVE_WINDOW_H, 24);
  const w = windowsFrom(T0);
  assert.equal(new Date(w.pick_due_at).getTime() - T0.getTime(), 60 * MIN); // T0 is 16:00 Dhaka, inside office hours
  assert.equal(new Date(w.resolve_due_at).getTime() - T0.getTime(), 24 * HOUR);
});

test('a new issue starts at Raised with both windows set', () => {
  const life = newIssueLifecycle(T0);
  assert.equal(life.issue_status, RAISED);
  assert.equal(life.raised_at, T0.toISOString());
  assert.equal(life.pick_due_at, windowsFrom(T0).pick_due_at);
  assert.equal(life.resolve_due_at, windowsFrom(T0).resolve_due_at);
});

test('the flow runs Raised -> Picked -> In Progress -> Resolved, and each step needs the one before', () => {
  let issue = raised();
  const p1 = applyAction(issue, 'pick', EMAIL, at(5 * MIN));
  assert.equal(p1.patch.issue_status, 'Picked');
  assert.equal(p1.patch.picked_at, at(5 * MIN).toISOString());
  assert.equal(p1.patch.picked_by, EMAIL);
  assert.deepEqual(p1.cells, { J: 'Picked' });
  issue = { ...issue, ...p1.patch };

  const p2 = applyAction(issue, 'start', EMAIL, at(10 * MIN));
  assert.equal(p2.patch.issue_status, 'In Progress');
  assert.equal(p2.patch.in_progress_at, at(10 * MIN).toISOString());
  issue = { ...issue, ...p2.patch };

  const p3 = applyAction(issue, 'resolve', EMAIL, at(3 * HOUR));
  assert.equal(p3.patch.issue_status, 'Resolved');
  assert.equal(p3.patch.closed_at, at(3 * HOUR).toISOString());
  assert.equal(p3.patch.closed_by, EMAIL);
  assert.deepEqual(p3.cells, { J: 'Resolved' });
});

test('Not Resolved is also reached from In Progress', () => {
  const issue = raised({ issue_status: 'In Progress', picked_at: at(MIN).toISOString() });
  const p = applyAction(issue, 'not_resolved', EMAIL, at(HOUR));
  assert.equal(p.patch.issue_status, 'Not Resolved');
  assert.equal(p.patch.closed_by, EMAIL);
  assert.deepEqual(p.cells, { J: 'Not Resolved' });
});

test('a status can only move on from the status before it (409 otherwise)', () => {
  const r = applyAction(raised(), 'start', EMAIL, T0);             // Raised cannot go straight to In Progress
  assert.equal(r.status, 409);
  const again = applyAction(raised({ issue_status: 'Picked' }), 'pick', EMAIL, T0); // no second pick
  assert.equal(again.status, 409);
  const early = applyAction(raised({ issue_status: 'Picked' }), 'resolve', EMAIL, T0); // must be In Progress first
  assert.equal(early.status, 409);
  const closed = applyAction(raised({ issue_status: 'Resolved' }), 'not_resolved', EMAIL, T0);
  assert.equal(closed.status, 409);                                 // closed is final
});

test('unknown actions and missing issues are rejected', () => {
  assert.equal(applyAction(raised(), 'delete', EMAIL, T0).status, 400);
  assert.equal(applyAction(raised(), 'constructor', EMAIL, T0).status, 400);
  assert.equal(applyAction(null, 'pick', EMAIL, T0).status, 404);
});

test('rollback restores the values before the action', () => {
  const p = applyAction(raised(), 'pick', EMAIL, at(MIN));
  assert.deepEqual(p.rollback, { issue_status: 'Raised', picked_at: null, picked_by: null });
  const s = applyAction(raised({ issue_status: 'Picked' }), 'start', EMAIL, at(MIN));
  assert.deepEqual(s.rollback, { issue_status: 'Picked', in_progress_at: null });
});

test('ACTIONS keys are the only accepted actions', () => {
  assert.deepEqual(Object.keys(ACTIONS).sort(), ['not_resolved', 'pick', 'resolve', 'start']);
});

test('KAM validation: one of the four values after picking, recorded with who and when', () => {
  const v = applyValidation(raised({ issue_status: 'Resolved' }), 'Valid', EMAIL, at(HOUR));
  assert.equal(v.patch.validation, 'Valid');
  assert.equal(v.patch.validated_at, at(HOUR).toISOString());
  assert.equal(v.patch.validated_by, EMAIL);
  assert.deepEqual(v.cells, { K: 'Valid' });
  assert.equal(applyValidation(raised({ issue_status: 'Picked' }), '  Duplicate ', EMAIL, T0).patch.validation, 'Duplicate');
});

test('Raised issues keep lifecycle management available while feedback stays blocked', () => {
  assert.equal(canManageOpsLifecycle(raised()), true);
  for (const status of ['Picked', 'In Progress', 'Resolved', 'Not Resolved']) {
    assert.equal(canManageOpsLifecycle(raised({ issue_status: status })), !CLOSED_STATUSES.includes(status));
  }
  assert.equal(canManageOpsLifecycle(null), false);
});

test('Raised issues block validation and KAM feedback until they are picked', () => {
  assert.equal(canProvideOpsFeedback(raised()), false);
  const error = requirePickedForFeedback(raised());
  assert.equal(error.status, 409);
  assert.match(error.error, /Pick the issue before/);
  assert.deepEqual(applyValidation(raised(), 'Valid', EMAIL, T0), error);
  for (const status of ['Picked', 'In Progress', 'Resolved', 'Not Resolved']) {
    const issue = raised({ issue_status: status });
    assert.equal(canProvideOpsFeedback(issue), true);
    assert.equal(requirePickedForFeedback(issue), null);
    assert.equal(applyValidation(issue, 'Valid', EMAIL, T0).patch.validation, 'Valid');
  }
});

test('KAM validation rejects values outside the list, including the blank value', () => {
  assert.equal(applyValidation(raised({ issue_status: 'Picked' }), 'Maybe', EMAIL, T0).status, 400);
  assert.equal(applyValidation(raised({ issue_status: 'Picked' }), '', EMAIL, T0).status, 400);
  assert.equal(applyValidation(null, 'Valid', EMAIL, T0).status, 404);
});

test('validation rollback restores the previous value', () => {
  const v = applyValidation(raised({ issue_status: 'Picked', validation: 'Invalid', validated_at: '2026-11-22T09:00:00Z', validated_by: 'x@y' }), 'Valid', EMAIL, T0);
  assert.deepEqual(v.rollback, { validation: 'Invalid', validated_at: '2026-11-22T09:00:00Z', validated_by: 'x@y' });
});

test('pick clock: pending, then overdue after 1 office hour, then picked on time or late', () => {
  assert.equal(dueState(raised(), at(59 * MIN)).pick, 'pick_due');
  assert.equal(dueState(raised(), at(61 * MIN)).pick, 'pick_overdue');
  assert.equal(dueState(raised({ issue_status: 'Picked', picked_at: at(50 * MIN).toISOString() }), at(70 * MIN)).pick, 'picked_on_time');
  assert.equal(dueState(raised({ issue_status: 'Picked', picked_at: at(61 * MIN).toISOString() }), at(70 * MIN)).pick, 'picked_late');
});

test('close clock: due, overdue after 24 hours, then closed on time or late', () => {
  assert.equal(dueState(raised({ issue_status: 'In Progress' }), at(23 * HOUR)).resolve, 'resolve_due');
  assert.equal(dueState(raised({ issue_status: 'In Progress' }), at(25 * HOUR)).resolve, 'resolve_overdue');
  assert.equal(dueState(raised({ issue_status: 'Resolved', closed_at: at(HOUR).toISOString() }), at(30 * HOUR)).resolve, 'closed_on_time');
  assert.equal(dueState(raised({ issue_status: 'Not Resolved', closed_at: at(25 * HOUR).toISOString() }), at(30 * HOUR)).resolve, 'closed_late');
});

test('overdue flag: only for open issues past a window; a closed issue is never overdue', () => {
  assert.equal(dueState(raised(), at(61 * MIN)).overdue, true);
  assert.equal(dueState(raised({ issue_status: 'Resolved', picked_at: at(MIN).toISOString(), closed_at: at(HOUR).toISOString() }), at(30 * HOUR)).overdue, false);
  assert.equal(dueState(raised({ issue_status: 'In Progress', picked_at: at(MIN).toISOString() }), at(25 * HOUR)).overdue, true);
});

test('minutes to pick count down and go negative once overdue', () => {
  assert.equal(dueState(raised(), at(10 * MIN)).minutesToPick, 50);
  assert.equal(dueState(raised(), at(70 * MIN)).minutesToPick, -10);
});

// Office hours are 12:00-20:00 Dhaka (06:00-14:00 UTC), every day.
const dueOf = (raisedIso) => pickDueAt({ raised_at: raisedIso });

test('pick SLA counts office hours only: after 20:00 starts at 12:00 next day, before 12:00 starts at 12:00', () => {
  assert.equal(dueOf('2026-11-22T15:00:00Z'), '2026-11-23T07:00:00.000Z'); // 21:00 Dhaka -> 13:00 next day
  assert.equal(dueOf('2026-11-22T03:00:00Z'), '2026-11-22T07:00:00.000Z'); // 09:00 Dhaka -> 13:00 same day
  assert.equal(dueOf('2026-11-22T13:30:00Z'), '2026-11-23T06:30:00.000Z'); // 19:30 Dhaka: 30 min today, 30 min tomorrow
  assert.equal(dueOf('2026-11-22T06:00:00Z'), '2026-11-22T07:00:00.000Z'); // 12:00 Dhaka -> 13:00
  assert.equal(pickDueAt({ raised_at: null }), null);
});

test('a stored 30-minute pick_due_at is ignored: the deadline comes from raised_at', () => {
  const stale = raised({ pick_due_at: at(30 * MIN).toISOString() });
  assert.equal(dueState(stale, at(45 * MIN)).pick, 'pick_due');
  assert.equal(withOpsDeadlines(stale).pick_due_at, at(60 * MIN).toISOString());
});

test('an issue raised overnight is not overdue before office hours open', () => {
  const night = { issue_status: 'Raised', raised_at: '2026-11-22T16:00:00Z', resolve_due_at: '2026-11-23T16:00:00Z' }; // 22:00 Dhaka
  assert.equal(dueState(night, new Date('2026-11-23T05:59:00Z')).minutesToPick, 61); // 11:59 Dhaka next day
  assert.equal(dueState(night, new Date('2026-11-23T05:59:00Z')).overdue, false);
  assert.equal(dueState(night, new Date('2026-11-23T07:01:00Z')).pick, 'pick_overdue');
});

test('KAM feedback SLA: 1 office hour from the pick, n/a before the pick, done once feedback is saved', () => {
  assert.equal(FEEDBACK_WINDOW_MIN, 60);
  assert.equal(dueState(raised(), at(10 * MIN)).feedback, 'n/a');
  assert.equal(feedbackDueAt(raised()), null);
  const picked = raised({ issue_status: 'Picked', picked_at: at(20 * MIN).toISOString() });
  assert.equal(feedbackDueAt(picked), at(80 * MIN).toISOString());
  assert.equal(dueState(picked, at(79 * MIN)).feedback, 'feedback_due');
  assert.equal(dueState(picked, at(79 * MIN)).minutesToFeedback, 1);
  assert.equal(dueState(picked, at(81 * MIN)).feedback, 'feedback_overdue');
  assert.equal(dueState(picked, at(81 * MIN)).overdue, true);
  assert.equal(dueState({ ...picked, kam_feedback: 'Customer called' }, at(81 * MIN)).feedback, 'feedback_saved');
  assert.equal(dueState({ ...picked, kam_feedback: 'Customer called' }, at(81 * MIN)).overdue, false);
  // picked at 19:50 Dhaka: 10 min today, 50 min from 12:00 next day
  assert.equal(feedbackDueAt({ picked_at: '2026-11-22T13:50:00Z' }), '2026-11-23T06:50:00.000Z');
});

test('an issue with no raise time has no windows', () => {
  const d = dueState({ issue_status: 'New', raised_at: null }, T0);
  assert.equal(d.pick, 'n/a');
  assert.equal(d.resolve, 'n/a');
  assert.equal(d.overdue, false);
});

test('sync: a new row starts at Raised whatever the sheet says, and the sheet cell is corrected', () => {
  const p = planSyncLifecycle({ dbRow: null, sheet: { issue_status: 'Resolved', validation: '' }, now: T0 });
  assert.equal(p.isNew, true);
  assert.equal(p.insert.issue_status, 'Raised');
  assert.deepEqual(p.sheetCells, { J: 'Raised' });
});

test('sync: a new row already showing Raised needs no sheet write', () => {
  const p = planSyncLifecycle({ dbRow: null, sheet: { issue_status: 'Raised', validation: '' }, now: T0 });
  assert.deepEqual(p.sheetCells, {});
});

test('sync: for an existing row the DB status wins; a changed sheet cell is rewritten from the DB', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'Picked', validation: 'Valid', created_at: T0.toISOString() },
    sheet: { issue_status: 'Raised', validation: 'Invalid' },
    now: at(HOUR),
  });
  assert.equal(p.isNew, false);
  assert.equal(p.status, 'Picked');
  assert.equal(p.validation, 'Valid');
  assert.deepEqual(p.sheetCells, { J: 'Picked', K: 'Valid' });
  assert.equal(p.backfill, null);
});

test('sync: a blank sheet cell is filled from the DB, and a matching cell is left alone', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'In Progress', validation: null, created_at: T0.toISOString() },
    sheet: { issue_status: 'In Progress', validation: '' },
    now: at(HOUR),
  });
  assert.deepEqual(p.sheetCells, {});
});

test('sync: a division adoption carries its valid status and validation without resetting to Raised', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'Raised', validation: null, created_at: T0.toISOString() },
    sheet: { issue_status: 'Not Resolved', validation: 'Invalid' },
    now: at(HOUR),
    adoptSheetLifecycle: true,
  });
  assert.equal(p.adopt, true);
  assert.equal(p.status, 'Not Resolved');
  assert.equal(p.validation, 'Invalid');
  assert.equal(p.backfill.closed_at, at(HOUR).toISOString());
  assert.equal(p.backfill.picked_at, at(HOUR).toISOString());
  assert.deepEqual(p.sheetCells, {});
});

test('sync: In Progress adoption backfills its implied pick timestamp', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'Picked', validation: null, created_at: T0.toISOString(), picked_at: null, closed_at: null },
    sheet: { issue_status: 'In Progress', validation: '' },
    now: at(HOUR),
    adoptSheetLifecycle: true,
  });
  assert.equal(p.status, 'In Progress');
  assert.deepEqual(p.backfill, { picked_at: at(HOUR).toISOString() });
});

test('sync: adoption keeps existing lifecycle timestamps', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'Raised', created_at: T0.toISOString(), picked_at: at(MIN).toISOString(), closed_at: at(2 * HOUR).toISOString() },
    sheet: { issue_status: 'Not Resolved', validation: '' },
    now: at(3 * HOUR),
    adoptSheetLifecycle: true,
  });
  assert.deepEqual(p.backfill, {});
});

test('sync: adoption ignores an unknown sheet status and keeps the DB value', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: 'Picked', validation: 'Valid', created_at: T0.toISOString() },
    sheet: { issue_status: 'something else', validation: '' },
    now: at(HOUR),
    adoptSheetLifecycle: true,
  });
  assert.equal(p.adopt, undefined);
  assert.equal(p.status, 'Picked');
  assert.equal(p.validation, 'Valid');
});

test('sync: an old row with no status is backfilled with windows from its created_at', () => {
  const p = planSyncLifecycle({
    dbRow: { issue_status: null, validation: null, created_at: T0.toISOString() },
    sheet: { issue_status: '', validation: '' },
    now: at(HOUR),
  });
  assert.equal(p.backfill.issue_status, 'Raised');
  assert.equal(p.backfill.raised_at, T0.toISOString());
  assert.equal(p.backfill.pick_due_at, windowsFrom(T0).pick_due_at);
  assert.equal(p.status, 'Raised');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { officeHoursBetween, addOfficeMinutes } from '../lib/officeHours.js';
import { addOfficeHours } from '../lib/responseWithin.mjs';

// Dhaka times below are written with +06:00 so the test does not depend on the server timezone.
test('same-day response inside office hours counts the real elapsed time', () => {
  assert.equal(officeHoursBetween('2026-11-24T10:00:00+06:00', '2026-11-24T11:30:00+06:00'), 1.5);
});

test('submission after 20:00 waits for 10:00 the next day', () => {
  // 19:00-20:00 (1h) + 10:00-10:30 next day (0.5h)
  assert.equal(officeHoursBetween('2026-11-24T19:00:00+06:00', '2026-11-25T10:30:00+06:00'), 1.5);
});

test('overnight gap is not counted', () => {
  // 19:00-20:00 (1h) + 10:00-11:30 next day (1.5h) = 2.5h, which is over the 2h SLA
  assert.equal(officeHoursBetween('2026-11-24T19:00:00+06:00', '2026-11-25T11:30:00+06:00'), 2.5);
});

test('submission before 10:00 starts the clock at 10:00', () => {
  assert.equal(officeHoursBetween('2026-11-24T02:00:00+06:00', '2026-11-24T10:30:00+06:00'), 0.5);
});

test('exactly 2 office hours is within the SLA boundary', () => {
  assert.equal(officeHoursBetween('2026-11-24T10:00:00+06:00', '2026-11-24T12:00:00+06:00'), 2);
});

test('multi-day gap counts only office hours on each day', () => {
  // Mon 20:00 -> Wed 10:00: Tue full day (10h) + Wed 10:00-10:00 (0h)
  assert.equal(officeHoursBetween('2026-11-23T20:00:00+06:00', '2026-11-25T10:00:00+06:00'), 10);
});

test('response before submission returns 0 (treated as within SLA, as before)', () => {
  assert.equal(officeHoursBetween('2026-11-24T12:00:00+06:00', '2026-11-24T11:00:00+06:00'), 0);
});

test('addOfficeMinutes: 12:00-20:00 window, after 20:00 starts at 12:00 next day, and matches the layer clock', () => {
  const at = (s) => new Date(s).getTime();
  assert.equal(addOfficeMinutes('2026-11-24T21:00:00+06:00', 60, 12), at('2026-11-25T13:00:00+06:00'));
  assert.equal(addOfficeMinutes('2026-11-24T09:00:00+06:00', 60, 12), at('2026-11-24T13:00:00+06:00'));
  assert.equal(addOfficeMinutes('2026-11-24T19:30:00+06:00', 60, 12), at('2026-11-25T12:30:00+06:00'));
  assert.equal(addOfficeMinutes('2026-11-24T20:00:00+06:00', 60, 12), at('2026-11-25T13:00:00+06:00'));
  assert.equal(addOfficeMinutes('2026-11-24T19:00:00+06:00', 60, 12), at('2026-11-24T20:00:00+06:00'));
  assert.equal(addOfficeMinutes('2026-11-24T09:00:00+06:00', 60), at('2026-11-24T11:00:00+06:00')); // default 10:00 opening
  assert.equal(addOfficeMinutes('not a date', 60, 12), null);
  // Same answer as lib/responseWithin.mjs (the KAM-OPS layer clock) every 7 minutes over two days.
  for (let t = at('2026-11-24T00:00:00+06:00'); t < at('2026-11-26T00:00:00+06:00'); t += 7 * 60e3) {
    for (const m of [1, 60, 600]) assert.equal(addOfficeMinutes(t, m, 12), addOfficeHours(t, m / 60), new Date(t).toISOString() + ' +' + m);
  }
});

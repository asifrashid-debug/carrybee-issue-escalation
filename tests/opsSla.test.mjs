import test from 'node:test';
import assert from 'node:assert/strict';
import { opsSlaCells } from '../lib/opsSla.mjs';

// Dhaka wall-clock -> ISO (UTC+6, no DST).
const dh = (y, m, d, h, mi = 0) => new Date(Date.UTC(y, m - 1, d, h - 6, mi)).toISOString();
const raisedAt = dh(2026, 12, 2, 10);
const base = { raised_at: raisedAt, issue_status: 'Raised', picked_at: null, closed_at: null, kam_feedback: '', team_lead_feedback: '' };

test('missing raise time produces blank N:P values', () => {
  assert.deepEqual(opsSlaCells({ ...base, raised_at: null }, dh(2026, 12, 2, 12)), ['', '', '']);
});

test('before the pick deadline: KAM deadline text and both SLAs pending', () => {
  assert.deepEqual(opsSlaCells(base, dh(2026, 12, 2, 12, 30)), [
    'KAM needs to provide feedback by 3:00 PM', 'Pending', 'Pending',
  ]);
});

test('an unpicked Raised issue is breached after the pick deadline', () => {
  assert.deepEqual(opsSlaCells(base, dh(2026, 12, 2, 13, 1)), [
    'KAM needs to provide feedback by 3:00 PM', 'Breached', 'Pending',
  ]);
});

test('a late pick moves Response Within to the Team Lead deadline', () => {
  assert.deepEqual(opsSlaCells({ ...base, picked_at: dh(2026, 12, 2, 13, 30) }, dh(2026, 12, 2, 15, 30)), [
    'Team Lead feedback by 5:00 PM', 'Breached', 'Pending',
  ]);
});

test('an on-time pick keeps Response Within on the KAM overdue branch', () => {
  assert.deepEqual(opsSlaCells({ ...base, picked_at: dh(2026, 12, 2, 12, 30) }, dh(2026, 12, 2, 15, 30)), [
    'KAM feedback overdue', 'Within SLA', 'Pending',
  ]);
});

test('KAM or Team Lead feedback marks Response Within as Responded', () => {
  assert.equal(opsSlaCells({ ...base, kam_feedback: 'done' }, dh(2026, 12, 2, 18))[0], 'Responded');
  assert.equal(opsSlaCells({ ...base, team_lead_feedback: 'done' }, dh(2026, 12, 2, 18))[0], 'Responded');
});

test('closed issues use closed_at for the resolution SLA', () => {
  assert.deepEqual(opsSlaCells({
    ...base,
    picked_at: dh(2026, 12, 2, 10, 30),
    closed_at: dh(2026, 12, 2, 16),
    kam_feedback: 'done',
  }, dh(2026, 12, 10, 12)), ['Responded', 'Within SLA', 'Within SLA']);
});

test('resolution is breached after 24 Dhaka office hours', () => {
  // Wed 10:00 -> Sat 11:00 = 31 office hours (10 + 10 + 10 + 1).
  assert.equal(opsSlaCells({ ...base, closed_at: dh(2026, 12, 5, 11) }, dh(2026, 12, 10, 12))[2], 'Breached');
  assert.equal(opsSlaCells(base, dh(2026, 12, 5, 11))[2], 'Breached');
});

test('after-hours raises use the next noon office window and include the date in deadline text', () => {
  const late = { ...base, raised_at: dh(2026, 12, 2, 19, 30) };
  assert.deepEqual(opsSlaCells(late, dh(2026, 12, 2, 20)), [
    'KAM needs to provide feedback by 3 Dec 2:30 PM', 'Pending', 'Pending',
  ]);
  assert.deepEqual(opsSlaCells({ ...late, picked_at: dh(2026, 12, 3, 13, 31) }, dh(2026, 12, 3, 15)), [
    'Team Lead feedback by 3 Dec 4:30 PM', 'Breached', 'Pending',
  ]);
});

test('live Khulna example: picked and closed inside the former sheet windows', () => {
  assert.deepEqual(opsSlaCells({
    raised_at: dh(2026, 11, 30, 18, 10),
    picked_at: dh(2026, 11, 30, 18, 16),
    closed_at: dh(2026, 11, 30, 18, 31),
    issue_status: 'Resolved',
    kam_feedback: 'Please QC request korben',
  }, dh(2026, 12, 2, 15)), ['Responded', 'Within SLA', 'Within SLA']);
});

test('live Rajshahi example: pick before the noon-based deadline and same-day close', () => {
  assert.deepEqual(opsSlaCells({
    raised_at: dh(2026, 11, 30, 10, 43),
    picked_at: dh(2026, 11, 30, 11, 56),
    closed_at: dh(2026, 11, 30, 11, 57),
    issue_status: 'Resolved',
    kam_feedback: 'QC koren please',
  }, dh(2026, 12, 2, 15)), ['Responded', 'Within SLA', 'Within SLA']);
});

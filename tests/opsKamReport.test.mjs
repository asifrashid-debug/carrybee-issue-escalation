import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpsKamReport, coverageStats, kamRows, rankKams, scopeStats, validationBreakdown,
} from '../lib/opsKamReport.mjs';

const T0 = Date.parse('2026-12-01T06:00:00.000Z'); // 12:00 Dhaka
const iso = (ms) => new Date(T0 + ms).toISOString();
const MIN = 60000;
const HOUR = 3600000;

// One ops_issue row: raised at T0 unless overridden.
const row = (over = {}) => ({
  issue_id: 'OP-1',
  raised_at: iso(0),
  picked_at: null,
  closed_at: null,
  issue_status: 'Raised',
  validation: '',
  kam_feedback: '',
  kam_name: 'Kam One',
  hub_name: 'Hub A',
  zone: 'ISD',
  ...over,
});

test('closed vs open partition: Resolved + Not Resolved close, rest is open with detail lines', () => {
  const rows = [
    row({ issue_status: 'Resolved' }),
    row({ issue_status: 'Not Resolved' }),
    row({ issue_status: 'Raised' }),
    row({ issue_status: 'Picked' }),
    row({ issue_status: 'In Progress' }),
  ];
  const s = scopeStats(rows);
  assert.equal(s.total, 5);
  assert.equal(s.closed.count, 2);
  assert.equal(s.closed.pct, 40);
  assert.equal(s.open.count, 3);
  assert.equal(s.open.pct, 60);
  assert.equal(s.closed.count + s.open.count, s.total);
  assert.deepEqual(s.detail, { raised: 1, picked: 1, inProgress: 1, notDue: 0 });
});

test('a blank status counts as open and lands in the Raised detail line', () => {
  const s = scopeStats([row({ issue_status: null }), row({ issue_status: 'Resolved' })]);
  assert.equal(s.open.count, 1);
  assert.equal(s.detail.raised, 1);
});

test('pick and close times: minutes for pick, hours for close, bad pairs excluded', () => {
  const rows = [
    row({ picked_at: iso(10 * MIN) }),                 // 10m
    row({ picked_at: iso(50 * MIN) }),                 // 50m
    row({ picked_at: iso(-5 * MIN) }),                 // before raise → excluded
    row({ picked_at: 'not-a-date' }),                  // unparseable → excluded
    row({ closed_at: iso(3 * HOUR) }),                 // 3h
    row({ closed_at: iso(5 * HOUR) }),                 // 5h
  ];
  const s = scopeStats(rows);
  assert.equal(s.picked.count, 2);
  assert.equal(s.picked.pct, 33.3);
  assert.equal(s.avgPickMins, 30);
  assert.equal(s.medianPickMins, 30);
  assert.equal(s.avgCloseHours, 4);
  assert.equal(s.medianCloseHours, 4);
});

test('an empty scope returns zeros and nulls, never NaN', () => {
  const s = scopeStats([]);
  assert.equal(s.total, 0);
  assert.equal(s.picked.count, 0);
  assert.equal(s.picked.pct, null);
  assert.equal(s.avgPickMins, null);
  assert.equal(s.medianPickMins, null);
  assert.equal(s.closed.pct, null);
  assert.equal(s.avgCloseHours, null);
  assert.deepEqual(s.detail, { raised: 0, picked: 0, inProgress: 0, notDue: 0 });
});

test('validation breakdown keeps the verdict order and buckets blanks as Not set', () => {
  const rows = [
    row({ validation: 'Valid' }),
    row({ validation: 'Valid' }),
    row({ validation: 'Invalid' }),
    row({ validation: 'Duplicate' }),
    row({ validation: 'No proper info' }),
    row({ validation: '' }),
    row({ validation: null }),
  ];
  const items = validationBreakdown(rows);
  assert.deepEqual(items.map((i) => i.label), ['Valid', 'Invalid', 'Duplicate', 'No proper info', 'Not set']);
  const byLabel = Object.fromEntries(items.map((i) => [i.label, i]));
  assert.equal(byLabel.Valid.count, 2);
  assert.equal(byLabel.Valid.pct, 28.6);
  assert.equal(byLabel['Not set'].count, 2);
  assert.equal(items.reduce((n, i) => n + i.count, 0), rows.length);
});

test('coverage counts only pick-first-eligible issues (status set, not Raised)', () => {
  const rows = [
    row({ issue_status: 'Picked', kam_feedback: 'ok', validation: 'Valid' }), // eligible, both given
    row({ issue_status: 'Resolved', kam_feedback: '', validation: 'Valid' }), // eligible, feedback missing
    row({ issue_status: 'Raised', kam_feedback: 'too early', validation: 'x' }), // not eligible
    row({ issue_status: null, kam_feedback: 'x' }),                            // not eligible
    row({ issue_status: 'In Progress', kam_feedback: ' note ', validation: '' }), // eligible, feedback only
  ];
  const c = coverageStats(rows);
  assert.equal(c.eligible, 3);
  assert.equal(c.feedback.given, 2);
  assert.equal(c.feedback.pct, 66.7);
  assert.equal(c.validation.given, 2);
  assert.equal(c.validation.pct, 66.7);
});

test('kamRows groups by KAM name, blank names become Not set, sorted by volume', () => {
  const rows = [
    row({ kam_name: 'Kam One' }),
    row({ kam_name: 'Kam One' }),
    row({ kam_name: 'Kam Two' }),
    row({ kam_name: '  ' }),
    row({ kam_name: null }),
  ];
  const kams = kamRows(rows);
  // sorted by volume desc then name: Kam One (2) and Not set (2) tie → name order, Kam Two (1) last
  assert.deepEqual(kams.map((k) => k.kam), ['Kam One', 'Not set', 'Kam Two']);
  assert.equal(kams[0].total, 2);
  assert.equal(kams[1].total, 2); // two blanks grouped as 'Not set'
  assert.equal(kams[2].total, 1);
});

test('buildOpsKamReport leaves issues with no KAM out of every number and counts them', () => {
  const rows = [
    row({ zone: 'ISD', issue_status: 'Resolved', picked_at: iso(10 * MIN), validation: 'Valid', kam_feedback: 'ok' }),
    row({ zone: 'ISD', kam_name: null }), // never visible to a KAM
    row({ zone: 'OSD', kam_name: '   ' }),
    row({ zone: 'OSD', kam_name: '' }),
  ];
  const report = buildOpsKamReport({ rows, now: new Date('2026-12-07T00:00:00Z') });
  assert.equal(report.total, 1);
  assert.equal(report.noKam, 3);
  assert.equal(report.overall.total, 1);
  assert.equal(report.overall.picked.pct, 100);
  assert.equal(report.overall.detail.raised, 0);
  assert.equal(report.zones[0].total, 1);
  assert.equal(report.zones[2].total, 0);
  assert.equal(report.overall.validation.find((v) => v.label === 'Not set').count, 0);
  assert.deepEqual(report.kams.map((k) => k.kam), ['Kam One']); // no 'Not set' row
});

test('buildOpsKamReport reports noKam = 0 when every issue has a KAM', () => {
  const report = buildOpsKamReport({ rows: [row(), row({ kam_name: 'Kam Two' })] });
  assert.equal(report.noKam, 0);
  assert.equal(report.total, 2);
});

test('rankKams: min volume + pick-time qualification, fastest on top, slowest at bottom', () => {
  const mk = (kam, total, medianMins) => ({
    kam, total, medianPickMins: medianMins, picked: { count: total, pct: 100 },
    closed: { count: 0, pct: 0 }, avgPickMins: medianMins, open: { count: 0, pct: 0 },
    coverage: { eligible: 0, feedback: { given: 0, pct: null }, validation: { given: 0, pct: null } },
  });
  const kams = [
    mk('Fast', 10, 5),
    mk('Mid', 8, 20),
    mk('Slow', 12, 90),
    mk('Slowest', 6, 300),
    mk('Tiny', 2, 1),     // below min volume
    mk('Unpicked', 9, null), // never picked
  ];
  const league = rankKams(kams, { minVolume: 5 });
  assert.equal(league.qualified, 4);
  assert.equal(league.minVolume, 5);
  assert.deepEqual(league.top.map((k) => k.kam), ['Fast', 'Mid', 'Slow', 'Slowest']);
  assert.deepEqual(league.bottom.map((k) => k.kam), ['Slowest', 'Slow', 'Mid', 'Fast']);
});

test('rankKams caps both lists at 10', () => {
  const kams = Array.from({ length: 14 }, (_, i) => ({
    kam: `KAM ${String(i).padStart(2, '0')}`,
    total: 6,
    medianPickMins: 14 - i,
    picked: { count: 6, pct: 100 },
    closed: { count: 0, pct: 0 },
    avgPickMins: 14 - i,
    open: { count: 0, pct: 0 },
    coverage: { eligible: 0, feedback: { given: 0, pct: null }, validation: { given: 0, pct: null } },
  }));
  const league = rankKams(kams, { minVolume: 5 });
  assert.equal(league.top.length, 10);
  assert.equal(league.bottom.length, 10);
  assert.equal(league.top[0].kam, 'KAM 13'); // 1 minute = fastest
  assert.equal(league.bottom[0].kam, 'KAM 00'); // 14 minutes = slowest
});

test('buildOpsKamReport splits by zone with per-zone validation and coverage', () => {
  const rows = [
    row({ zone: 'ISD', issue_status: 'Resolved', picked_at: iso(10 * MIN), validation: 'Valid', kam_feedback: 'ok' }),
    row({ zone: 'ISD', issue_status: 'Raised' }),
    row({ zone: 'CTG', issue_status: 'In Progress', picked_at: iso(30 * MIN) }),
    row({ zone: 'OSD', issue_status: 'Not Resolved', kam_name: 'Kam Two' }),
    row({ zone: 'Other', issue_status: 'Resolved' }), // outside the three report zones
  ];
  const report = buildOpsKamReport({ rows, range: { from: '2026-12-01', to: '2026-12-07' }, now: new Date('2026-12-07T00:00:00Z') });
  assert.equal(report.total, 5);
  assert.deepEqual(report.zones.map((z) => z.zone), ['ISD', 'CTG', 'OSD']);
  assert.equal(report.zones[0].total, 2);
  assert.equal(report.zones[0].closed.count, 1);
  assert.equal(report.zones[0].picked.count, 1);
  assert.equal(report.zones[0].medianPickMins, 10);
  assert.equal(report.zones[1].open.count, 1);
  assert.equal(report.zones[1].detail.inProgress, 1);
  assert.equal(report.zones[2].closed.count, 1);
  assert.equal(report.zones[2].validation.find((v) => v.label === 'Not set').count, 1);
  // overall accounts for every row, including zones outside the three
  assert.equal(report.overall.total, 5);
  assert.equal(report.overall.closed.count + report.overall.open.count, 5);
  assert.deepEqual(report.range, { from: '2026-12-01', to: '2026-12-07' });
  assert.equal(report.generatedAt, '2026-12-07T00:00:00.000Z');
  assert.equal(report.kams.length, 2); // Kam One (4) + Kam Two (1)
});

test('resolved split and on-time shares: picks inside 60 min, closes inside 24 h', () => {
  const rows = [
    row({ issue_status: 'Resolved', picked_at: iso(10 * MIN), closed_at: iso(5 * HOUR) }),
    row({ issue_status: 'Not Resolved', picked_at: iso(75 * MIN), closed_at: iso(80 * HOUR) }), // 38 office hours
    row({ issue_status: 'Resolved', picked_at: iso(30 * MIN), closed_at: iso(24 * HOUR) }),
    row({ issue_status: 'Raised' }),
  ];
  const s = scopeStats(rows);
  assert.equal(s.resolved, 2);
  assert.equal(s.notResolved, 1);
  assert.equal(s.resolved + s.notResolved, s.closed.count);
  // 10m and 30m are inside the window; 75m is not. The unpicked row has no time and is left out.
  assert.deepEqual(s.pickOnTime, { count: 2, pct: 66.7 });
  // 5 h and 10 office hours (24 clock hours) are inside 24 h; 38 office hours is not.
  assert.deepEqual(s.closeOnTime, { count: 2, pct: 66.7 });
  const empty = scopeStats([]);
  assert.deepEqual(empty.pickOnTime, { count: 0, pct: null });
});

// Office hours: 10:00–20:00 Dhaka = 04:00–14:00 UTC.
const at = (s) => new Date(s).toISOString();

// The pick clock opens at 12:00 Dhaka (06:00 UTC); the close clock keeps 10:00.
test('pick time counts office hours only: raised after 20:00 starts at 12:00 next day', () => {
  const rows = [
    // Raised 21:00 Dhaka, picked 12:20 Dhaka next day → 20 office minutes, inside 60.
    row({ raised_at: at('2026-12-01T15:00:00Z'), picked_at: at('2026-12-02T06:20:00Z') }),
    // Raised 19:50 Dhaka, picked 20:30 Dhaka → only 10 minutes fall before 20:00.
    row({ raised_at: at('2026-12-01T13:50:00Z'), picked_at: at('2026-12-01T14:30:00Z') }),
    // Raised 09:00 Dhaka, picked 13:15 Dhaka → 75 minutes, counted from 12:00: late.
    row({ raised_at: at('2026-12-01T03:00:00Z'), picked_at: at('2026-12-01T07:15:00Z') }),
  ];
  const s = scopeStats(rows, new Date('2026-12-05T00:00:00Z'));
  assert.equal(s.picked.count, 3);
  assert.equal(s.medianPickMins, 20);
  assert.equal(s.avgPickMins, 35);
  assert.deepEqual(s.pickOnTime, { count: 2, pct: 66.7 });
});

test('close time counts office hours only', () => {
  // Raised 21:00 Dhaka, closed 11:00 Dhaka next day → 1 office hour (14 clock hours).
  const s = scopeStats([row({
    issue_status: 'Resolved',
    raised_at: at('2026-12-01T15:00:00Z'),
    picked_at: at('2026-12-02T04:05:00Z'),
    closed_at: at('2026-12-02T05:00:00Z'),
  })], new Date('2026-12-05T00:00:00Z'));
  assert.equal(s.medianCloseHours, 1);
  assert.deepEqual(s.closeOnTime, { count: 1, pct: 100 });
});

test('an unpicked issue raised after 20:00 is not due before 12:00 and leaves the Picked share', () => {
  const rows = [
    row({ issue_id: 'A', issue_status: 'Resolved', raised_at: at('2026-12-12T08:00:00Z'), picked_at: at('2026-12-12T08:10:00Z') }),
    row({ issue_id: 'B', issue_status: 'Raised', raised_at: at('2026-12-12T09:00:00Z') }), // due, missed
    row({ issue_id: 'C', issue_status: 'Raised', raised_at: at('2026-12-12T15:18:00Z') }), // 21:18 Dhaka
  ];
  const night = scopeStats(rows, new Date('2026-12-12T16:36:00Z')); // 22:36 Dhaka
  assert.equal(night.total, 3);
  assert.equal(night.due, 2);
  assert.equal(night.detail.notDue, 1);
  assert.equal(night.detail.raised, 2); // still shown as Raised
  assert.deepEqual(night.picked, { count: 1, pct: 50 });

  const stillMorning = scopeStats(rows, new Date('2026-12-13T05:30:00Z')); // 11:30 Dhaka: the pick clock has not opened
  assert.equal(stillMorning.detail.notDue, 1);
  const nextMorning = scopeStats(rows, new Date('2026-12-13T06:05:00Z')); // 12:05 Dhaka
  assert.equal(nextMorning.due, 3);
  assert.equal(nextMorning.detail.notDue, 0);
  assert.equal(nextMorning.picked.pct, 33.3);
});

test('buildOpsKamReport passes its clock to zones and KAMs for the not-due count', () => {
  const rows = [
    row({ zone: 'ISD', kam_name: 'Kam One', raised_at: at('2026-12-12T14:55:00Z') }), // 20:55 Dhaka
    row({ zone: 'ISD', kam_name: 'Kam One', raised_at: at('2026-12-12T10:00:00Z'), picked_at: at('2026-12-12T10:20:00Z'), issue_status: 'Picked' }),
  ];
  const report = buildOpsKamReport({ rows, now: new Date('2026-12-12T16:00:00Z') });
  assert.equal(report.overall.detail.notDue, 1);
  assert.equal(report.overall.due, 1);
  assert.equal(report.overall.picked.pct, 100);
  assert.equal(report.zones[0].detail.notDue, 1);
  assert.equal(report.kams[0].due, 1);
  assert.equal(report.kams[0].picked.pct, 100);
});
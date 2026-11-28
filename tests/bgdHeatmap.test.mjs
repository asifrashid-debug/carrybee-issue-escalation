import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeAnalytics, HEAT_DIVISIONS } from '../lib/analytics.js';
import { BGD_DIVISION_PATHS, BGD_VIEWBOX } from '../lib/bgdDivisionMap.js';

const now = new Date('2026-11-14T06:00:00Z');
const base = { submitted_at: '2026-11-14T00:00:00Z', email: 'a@x', zone: 'ISD', concern_hub: 'Uttara', issue_status: 'Open', priority_scale: 'P3', ops_issue_status: 'New', channel: 'KAM', division: 'Dhaka', issue_category: 'Delivery Delay' };

test('map has one drawn shape per division, with names that match hub_master', () => {
  assert.deepEqual([...HEAT_DIVISIONS].sort(), Object.keys(BGD_DIVISION_PATHS).sort());
  for (const name of HEAT_DIVISIONS) {
    assert.ok(BGD_DIVISION_PATHS[name].d.startsWith('M'), name);
    assert.ok(Number.isFinite(BGD_DIVISION_PATHS[name].cx) && Number.isFinite(BGD_DIVISION_PATHS[name].cy), name);
  }
  assert.equal(BGD_VIEWBOX.split(' ').length, 4);
});

test('the map source uses only public, offline data (no network URLs)', () => {
  const src = readFileSync(new URL('../lib/bgdDivisionMap.js', import.meta.url), 'utf8');
  assert.equal(/https?:\/\//.test(src), false);
});

test('division counts, solved and unresolved split, and top categories per division', () => {
  const rows = [
    { ...base, issue_category: 'Delivery Delay', ops_issue_status: 'Resolved' },
    { ...base, issue_category: 'Delivery Delay', ops_issue_status: 'New' },
    { ...base, issue_category: 'Payment Issue', ops_issue_status: 'New' },
    { ...base, division: 'Sylhet', zone: 'OSD', issue_category: 'Payment Issue', ops_issue_status: 'Resolved' },
    { ...base, division: null, zone: 'CTG' }, // no division: counted as unmapped
    { ...base, division: 'Dhaka', is_archived: true }, // excluded everywhere
  ];
  const h = computeAnalytics({ escalations: rows, now }).heatmap;
  const dhaka = h.divisions.find((d) => d.division === 'Dhaka');
  assert.equal(dhaka.raised, 3);
  assert.equal(dhaka.solved, 1);
  assert.equal(dhaka.unresolved, 2);
  assert.equal(dhaka.solvedPct, 33.3);
  assert.equal(dhaka.topRaised.label, 'Delivery Delay');
  assert.equal(dhaka.topRaised.count, 2);
  assert.equal(dhaka.topSolved.label, 'Delivery Delay');
  assert.equal(dhaka.topUnresolved.label, 'Delivery Delay');
  const sylhet = h.divisions.find((d) => d.division === 'Sylhet');
  assert.equal(sylhet.raised, 1);
  assert.equal(sylhet.topSolved.label, 'Payment Issue');
  assert.equal(h.divisions.find((d) => d.division === 'Khulna').raised, 0);
  assert.equal(h.mappedRaised, 4);
  assert.equal(h.unmappedRaised, 1);
});

test('top raised, top solved and top unresolved lists are overall', () => {
  const rows = [
    { ...base, issue_category: 'A', ops_issue_status: 'Resolved' },
    { ...base, issue_category: 'A', ops_issue_status: 'Resolved' },
    { ...base, issue_category: 'B', ops_issue_status: 'New' },
    { ...base, issue_category: 'B', ops_issue_status: 'New' },
    { ...base, issue_category: 'B', ops_issue_status: 'New' },
    { ...base, issue_category: 'C', ops_issue_status: 'New' },
  ];
  const h = computeAnalytics({ escalations: rows, now }).heatmap;
  assert.equal(h.topRaised[0].label, 'B');
  assert.equal(h.topRaised[0].count, 3);
  assert.equal(h.topRaised[0].pct, 50);
  assert.equal(h.topSolved[0].label, 'A');
  assert.equal(h.topSolved[0].count, 2);
  assert.equal(h.topUnresolved[0].label, 'B');
  assert.ok(h.topRaised.length <= 5);
});

test('best and worst zone rank by the share of issues resolved', () => {
  const rows = [
    { ...base, zone: 'ISD', ops_issue_status: 'Resolved' },
    { ...base, zone: 'ISD', ops_issue_status: 'Resolved' },
    { ...base, zone: 'OSD', ops_issue_status: 'Resolved' },
    { ...base, zone: 'OSD', ops_issue_status: 'New' },
    { ...base, zone: 'CTG', ops_issue_status: 'New' },
    { ...base, zone: 'CTG', ops_issue_status: 'New' },
  ];
  const h = computeAnalytics({ escalations: rows, now }).heatmap;
  assert.equal(h.bestZone.zone, 'ISD');
  assert.equal(h.bestZone.solvedPct, 100);
  assert.equal(h.worstZone.zone, 'CTG');
  assert.equal(h.worstZone.solvedPct, 0);
});

test('with one zone with issues, best and worst are not shown as a comparison', () => {
  const h = computeAnalytics({ escalations: [{ ...base, zone: 'ISD' }], now }).heatmap;
  assert.equal(h.bestZone.zone, 'ISD');
  assert.equal(h.worstZone, null);
});

test('no issues gives empty results, not errors', () => {
  const h = computeAnalytics({ escalations: [], now }).heatmap;
  assert.equal(h.divisions.length, 8);
  assert.equal(h.bestZone, null);
  assert.equal(h.worstZone, null);
  assert.deepEqual(h.topRaised, []);
});

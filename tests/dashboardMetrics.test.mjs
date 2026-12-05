import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAnalytics, matchesSegment, SEGMENTS, HUB_LEAGUE_MIN } from '../lib/analytics.js';
import { buildKamOpsPerformance } from '../lib/opsSourceAnalytics.mjs';
import { readFileSync } from 'node:fs';

const now = new Date('2026-11-16T06:00:00Z');
const T0 = Date.parse('2026-11-14T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const base = {
  submitted_at: iso(T0), email: 'a@x', zone: 'ISD', concern_hub: 'Uttara',
  issue_status: 'Open', priority_scale: 'P3', ops_issue_status: 'New',
  channel: 'KAM', cm_assigned: true,
};

test('matchesSegment follows channel for KAM/MX and cm_assigned for CM', () => {
  assert.deepEqual(SEGMENTS, ['all', 'kam', 'mx', 'cm']);
  assert.equal(matchesSegment({ channel: 'KAM' }, 'all'), true);
  assert.equal(matchesSegment({ channel: 'KAM' }, 'kam'), true);
  assert.equal(matchesSegment({ channel: 'MX' }, 'kam'), false);
  assert.equal(matchesSegment({ channel: 'MX' }, 'mx'), true);
  assert.equal(matchesSegment({ channel: 'KAM', cm_assigned: 'bob@x' }, 'cm'), true);
  assert.equal(matchesSegment({ channel: 'KAM', cm_assigned: true }, 'cm'), true);
  assert.equal(matchesSegment({ channel: 'KAM', cm_assigned: false }, 'cm'), false);
  assert.equal(matchesSegment({ channel: 'KAM' }, 'cm'), false);
  assert.equal(matchesSegment({ channel: null }, 'mx'), false);
});

test('metric 1: resolutionTime averages feedback_given_at minus submitted_at', () => {
  const rows = [
    { ...base, issue_id: 'E1', issue_status: 'Closed', feedback_given_at: iso(T0 + 12 * 3600e3) }, // 12h end-to-end
    { ...base, issue_id: 'E2', email: 'b@x', issue_status: 'Closed', completed_at: iso(T0 + 6 * 3600e3), feedback_given_at: iso(T0 + 24 * 3600e3) }, // 24h e2e, 18h KAM lag
    { ...base, issue_id: 'E3', email: 'c@x' }, // no feedback yet -> excluded
    { ...base, issue_id: 'E4', email: 'd@x', issue_status: 'Closed', feedback_given_at: 'not-a-date' }, // bad timestamp -> excluded
  ];
  const r = computeAnalytics({ escalations: rows, now });
  assert.equal(r.resolutionTime.count, 2);
  assert.equal(r.resolutionTime.avgResolveHours, 18); // (12 + 24) / 2
  assert.equal(r.resolutionTime.lagCount, 1);
  assert.equal(r.resolutionTime.avgKamLagHours, 18);
  const kamA = r.kams.find((k) => k.email === 'a@x');
  assert.ok(kamA, 'per-KAM row exists');
  assert.equal(kamA.avgResolveHours, 12);
  const kamB = r.kams.find((k) => k.email === 'b@x');
  assert.equal(kamB.avgKamLagHours, 18);
});

test('metrics 3 and 4: hub avg response and avg completion hours', () => {
  const rows = [
    { ...base, issue_id: 'H1', issue_response_datetime: iso(T0 + 2 * 3600e3), issue_status: 'Closed', completed_at: iso(T0 + 8 * 3600e3) }, // resp 2h, complete 8h
    { ...base, issue_id: 'H2', email: 'b@x', issue_response_datetime: iso(T0 + 4 * 3600e3) }, // resp 4h
    { ...base, issue_id: 'H3', email: 'c@x' }, // neither -> out of both cohorts
  ];
  const r = computeAnalytics({ escalations: rows, now });
  const h = r.hubs.find((x) => x.hub === 'Uttara');
  assert.equal(h.avgResponseHours, 3); // (2 + 4) / 2
  assert.equal(h.responded, 2);
  assert.equal(h.avgCompletionHours, 8);
  assert.equal(h.completed, 1);
});

test('metrics 5 and 6: hub league ranks by median response with a volume floor', () => {
  const mk = (hub, n, respH) => Array.from({ length: n }, (_, i) => ({
    ...base,
    issue_id: `${hub}-${i}`,
    concern_hub: hub,
    email: `e${i}@x`,
    issue_response_datetime: iso(T0 + respH * 3600e3 + i * 60000), // 1-minute jitter keeps medians distinct
  }));
  const rows = [
    ...mk('Fast', 5, 1),
    ...mk('Mid', 5, 4),
    ...mk('Slow', 5, 9),
    ...mk('Tiny', 3, 0.5), // below the volume floor
  ];
  const r = computeAnalytics({ escalations: rows, now });
  assert.equal(r.hubLeague.minVolume, HUB_LEAGUE_MIN);
  assert.equal(r.hubLeague.qualified, 3);
  assert.deepEqual(r.hubLeague.top.map((h) => h.hub), ['Fast', 'Mid', 'Slow']);
  assert.deepEqual(r.hubLeague.bottom.map((h) => h.hub), ['Slow', 'Mid', 'Fast']);
  assert.equal(r.hubLeague.top[0].medianResponseHours, 1); // Fast ~1h (jitter rounds away)
  for (const side of ['top', 'bottom']) {
    assert.ok(!r.hubLeague[side].some((h) => h.hub === 'Tiny'), 'under-volume hub is excluded');
    assert.ok(r.hubLeague[side].every((h) => h.total >= HUB_LEAGUE_MIN));
  }
});

test('metric 2: per-KAM Ops-KAM pick and close averages', () => {
  const rows = [
    { kam_name: 'Rahim', raised_at: iso(T0), picked_at: iso(T0 + 20 * 60000), closed_at: iso(T0 + 10 * 3600e3) }, // pick 20m, close 10h
    { kam_name: 'Rahim', raised_at: iso(T0), picked_at: iso(T0 + 40 * 60000) }, // pick 40m, not closed
    { kam_name: 'Karim', raised_at: iso(T0), picked_at: iso(T0 - 3600e3), closed_at: iso(T0 + 4 * 3600e3) }, // negative pick -> excluded from pick avg
    { kam_name: 'Karim', raised_at: null, closed_at: null }, // no durations
  ];
  const r = buildKamOpsPerformance(rows);
  assert.equal(r.total, 4);
  const rahim = r.kams.find((k) => k.kam === 'Rahim');
  assert.equal(rahim.issues, 2);
  assert.equal(rahim.picked, 2);
  assert.equal(rahim.avgPickMins, 30); // (20 + 40) / 2
  assert.equal(rahim.closed, 1);
  assert.equal(rahim.avgCloseHours, 10);
  const karim = r.kams.find((k) => k.kam === 'Karim');
  assert.equal(karim.picked, 0);
  assert.equal(karim.avgPickMins, null);
  assert.equal(karim.avgCloseHours, 4);
  assert.equal(r.kams[0].kam, 'Karim'); // tie on issues -> alphabetical order
  assert.equal(r.avgPickMins, 30); // only the two valid picks
  assert.equal(r.avgCloseHours, 7); // (10 + 4) / 2
});

test('cohort response/completion averages and the CM leaderboard are safe', () => {
  const rows = [
    { ...base, issue_id: 'C1', issue_status: 'Closed', cm_assigned: true, cm_owner_email: 'cm@x', issue_response_datetime: iso(T0 + 4 * 3600e3), completed_at: iso(T0 + 12 * 3600e3) },
    { ...base, issue_id: 'C2', email: 'b@x', issue_status: 'Closed', cm_assigned: true, cm_owner_email: 'cm@x', completed_at: iso(T0 + 24 * 3600e3) },
    { ...base, issue_id: 'C3', email: 'c@x', cm_assigned: true, cm_owner_email: 'cm@x' }, // open, no completion yet
    { ...base, issue_id: 'C4', email: 'd@x', cm_assigned: true }, // flagged but no owner email -> not a CM row
  ];
  const r = computeAnalytics({ escalations: rows, now });
  // metric #3/#4 cohort-wide: only C1 has a first comment; C1-C2 completed.
  assert.deepEqual(r.responseTime, { count: 1, avgResponseHours: 4 });
  assert.deepEqual(r.completionTime, { count: 2, avgCompletionHours: 18 });
  // CM leaderboard groups by the cm_owner_email owner, not the boolean flag.
  assert.equal(r.cms.length, 1);
  const cm = r.cms[0];
  assert.equal(cm.email, 'cm@x');
  assert.equal(cm.total, 3);
  assert.equal(cm.open, 1);
  assert.equal(cm.resolved, 2);
  assert.equal(cm.medianResponseHours, 4);
  assert.equal(cm.avgCompletionHours, 18);
  assert.equal(r.cms.every((c) => c.email === 'cm@x'), true);
});

test('missing or inverted timestamps stay out of the averages', () => {
  const rows = [
    // All three end timestamps empty -> `new Date(null)` is 1970; must not count.
    { ...base, issue_id: 'N1', issue_status: 'Closed', completed_at: null, feedback_given_at: null, issue_response_datetime: null },
    { ...base, issue_id: 'N2', email: 'b@x', issue_status: 'Closed', completed_at: iso(T0 + 5 * 3600e3), feedback_given_at: iso(T0 + 7 * 3600e3), issue_response_datetime: iso(T0 + 2 * 3600e3) },
    { ...base, issue_id: 'N3', email: 'c@x', issue_response_datetime: iso(T0 - 48 * 3600e3) }, // before submit -> dropped
  ];
  const r = computeAnalytics({ escalations: rows, now });
  assert.deepEqual(r.responseTime, { count: 1, avgResponseHours: 2 });
  assert.deepEqual(r.completionTime, { count: 1, avgCompletionHours: 5 });
  assert.deepEqual(r.resolutionTime, { count: 1, avgResolveHours: 7, lagCount: 1, avgKamLagHours: 2 });
  const h = r.hubs.find((x) => x.hub === 'Uttara');
  assert.equal(h.responded, 1);
  assert.equal(h.avgResponseHours, 2);
  assert.equal(h.completed, 1);
  assert.equal(h.avgCompletionHours, 5);
  const kam = r.kams.find((k) => k.email === 'a@x');
  assert.equal(kam.medianResponseHours, null); // only an inverted pair -> no median
});

test('dashboard page is wired to the segment switcher and the revamp panels', () => {
  const src = readFileSync(new URL('../app/dashboard/page.js', import.meta.url), 'utf8');
  assert.ok(src.includes('useAnalytics(null, segment)'));
  assert.ok(src.includes('<SegmentChips value={segment} onChange={setSegment} />'));
  assert.ok(src.includes('<MetricCards data={data} />'));
  assert.ok(src.includes('<HubLeague league={data.hubLeague} />'));
  assert.ok(src.includes('<Leaderboard data={data} segment={segment} />'));
  // Old hub-centric panels are gone (replaced by the league).
  assert.equal(src.includes('Hub hotspots'), false);
  assert.equal(src.includes('Open by zone'), false);
});

test('dashboard revamp panels render league and leaderboard from the segment contract', () => {
  const src = readFileSync(new URL('../components/analytics/DashboardRevamp.js', import.meta.url), 'utf8');
  assert.ok(src.includes("key: 'all'"));
  assert.ok(src.includes("key: 'kam'"));
  assert.ok(src.includes("key: 'mx'"));
  assert.ok(src.includes("key: 'cm'"));
  assert.ok(src.includes('league.qualified'));
  assert.ok(src.includes('league.top'));
  assert.ok(src.includes('league.bottom'));
  assert.ok(src.includes('data.cms'));
  assert.ok(src.includes('data.kams'));
  assert.ok(src.includes('ops.avgPickMins'));
  assert.ok(src.includes('ops.avgCloseHours'));
  // CM leaderboard groups by the owner email (cm_assigned is a boolean flag).
  const lib = readFileSync(new URL('../lib/analytics.js', import.meta.url), 'utf8');
  assert.ok(lib.includes('item.issue.cm_owner_email'));
  assert.equal(lib.includes("typeof item.issue.cm_assigned === 'string'"), false);
});

test('empty input keeps every new field safe', () => {
  const r = computeAnalytics({ escalations: [], now });
  assert.deepEqual(r.resolutionTime, { count: 0, avgResolveHours: null, lagCount: 0, avgKamLagHours: null });
  assert.equal(r.hubLeague.qualified, 0);
  assert.deepEqual(r.hubLeague.top, []);
  assert.deepEqual(r.hubLeague.bottom, []);
  const k = buildKamOpsPerformance([]);
  assert.equal(k.total, 0);
  assert.deepEqual(k.kams, []);
  assert.equal(k.avgPickMins, null);
  assert.equal(k.avgCloseHours, null);
});

test('dashboard metrics test stays in sync with the route wiring', () => {
  const route = readFileSync(new URL('../app/api/analytics/route.js', import.meta.url), 'utf8');
  assert.match(route, /matchesSegment, SEGMENTS/);
  assert.match(route, /qs\.get\('segment'\)/);
  assert.match(route, /buildKamOpsPerformance/);
  assert.match(route, /visibleOpsIssues\(session, withHubZone\(/);
  assert.match(route, /cm_owner_email/); // CM leaderboard owner column must be fetched
  const hook = readFileSync(new URL('../components/useAnalytics.js', import.meta.url), 'utf8');
  assert.match(hook, /export function useAnalytics\(view, segment\)/);
  assert.match(hook, /qs\.set\('segment', segment\)/);
});

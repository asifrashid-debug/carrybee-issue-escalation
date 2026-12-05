// Reporting > Analytics no longer shows the Ops-KAM section, and /api/analytics no longer computes it.
// The OPS-KAM Tracker's own Analytics page (app/kam/analytics) is unchanged.
// Checked by reading the source, the same way as tests/teamTabs.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the Reporting Analytics page has no Ops-KAM section', () => {
  const src = read('app/analytics/page.js');
  assert.equal(src.includes('OpsKamAnalytics'), false);
  assert.equal(src.includes('data.opsKam'), false);
});

test('the Ops-KAM component file is gone', () => {
  assert.equal(existsSync(new URL('../components/OpsKamAnalytics.js', import.meta.url)), false);
});

test('/api/analytics keeps the heavy Ops-KAM section out, but serves the dashboard averages', () => {
  const src = read('app/api/analytics/route.js');
  // The old Ops-KAM section (computeOpsKam / OpsKamAnalytics payload) stays out of
  // Reporting. The dashboard revamp only needs the light per-KAM pick/close
  // averages (metric #2), read through the cached readOpsIssues helper.
  assert.equal(src.includes('opsKam'), false);
  assert.equal(src.includes('computeOpsKam'), false);
  assert.equal(src.includes('OpsKamAnalytics'), false);
  assert.ok(src.includes('buildKamOpsPerformance'));
  assert.ok(src.includes('readOpsIssues'));
  assert.ok(src.includes("return NextResponse.json({ mode: 'live', segment, kamOps, ...result });"));
});

test('the OPS-KAM Tracker analytics page still uses its own component', () => {
  const src = read('app/kam/analytics/page.js');
  assert.ok(src.includes('OpsKamSourceAnalytics'));
});

test('the Reporting group still lists Analytics, HUB Performance and Team Performance', () => {
  const src = read('lib/navGroups.mjs');
  assert.ok(src.includes("tabs: ['analytics', 'hubs', 'teams']"));
});

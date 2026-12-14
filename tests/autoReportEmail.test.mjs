import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildAutoReportEmail } from '../lib/autoReportEmail.mjs';
import { buildHubReport } from '../lib/hubReport.mjs';
import { buildOpsKamReport } from '../lib/opsKamReport.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = new Date('2026-12-07T08:00:00.000Z'); // 14:00 Dhaka

const hubRow = (over = {}) => ({
  issue_id: 'ESC-1',
  submitted_at: '2026-12-07T04:00:00.000Z',
  zone: 'ISD',
  concern_hub: 'Hub A',
  division: 'Dhaka',
  regional_lead: 'Lead A',
  issue_status: 'Open',
  ops_status: 'Pending',
  kam_feedback_status: 'Pending',
  issue_response_datetime: '2026-12-07T06:00:00.000Z',
  layer1_response: 'ok',
  layer2_response: null,
  layer3_response: null,
  times_issue_escalated: 0,
  reference_issue_id: null,
  ...over,
});

const opsRow = (over = {}) => ({
  issue_id: 'OP-1',
  raised_at: '2026-12-07T06:00:00.000Z', // 12:00 Dhaka, when the pick clock opens
  picked_at: '2026-12-07T06:20:00.000Z',
  closed_at: null,
  issue_status: 'Picked',
  validation: 'Valid',
  kam_feedback: '',
  kam_name: 'KAM One',
  hub_name: 'Hub A',
  zone: 'ISD',
  ...over,
});

function sampleReports() {
  // 5 rows each so the hubs/KAMs qualify for the top-5 leagues (5+ issues rule).
  const hubReport = buildHubReport({
    rows: Array.from({ length: 5 }, (_, i) => hubRow({ issue_id: `ESC-${i + 1}` })),
    hubInfo: [],
    now: NOW,
  });
  const opsKamReport = buildOpsKamReport({
    rows: Array.from({ length: 5 }, (_, i) => opsRow({ issue_id: `OP-${i + 1}` })),
    range: { from: '2026-12-07', to: '2026-12-07' },
    now: NOW,
  });
  return { hubReport, opsKamReport };
}

test('email carries the range label, Dhaka generation time and both report titles', () => {
  const { hubReport, opsKamReport } = sampleReports();
  const email = buildAutoReportEmail({
    hubReport, opsKamReport,
    rangeLabel: 'Today so far · 00:00 → 14:00 Dhaka',
    appUrl: 'https://tracker.example.com',
    now: NOW,
  });
  assert.match(email.subject, /CarryBee auto report/);
  assert.match(email.subject, /Today so far · 00:00 → 14:00 Dhaka/);
  assert.match(email.html, /Hub report/);
  assert.match(email.html, /Ops-KAM report/);
  assert.match(email.html, /Today so far · 00:00 → 14:00 Dhaka/);
  assert.match(email.html, /generated .* \(Dhaka\)/);
  assert.match(email.text, /HUB REPORT/);
  assert.match(email.text, /OPS-KAM REPORT/);
  assert.ok(email.text.length > 200 && email.html.length > 1000);
});

test('email shows the key numbers, top lists and the admin link', () => {
  const { hubReport, opsKamReport } = sampleReports();
  const email = buildAutoReportEmail({
    hubReport, opsKamReport, rangeLabel: 'Today so far', appUrl: 'https://tracker.example.com', now: NOW,
  });
  // hub KPIs + zones + top list
  assert.match(email.html, />Issues in range</);
  assert.match(email.html, /Top 5 hubs by avg first response/);
  assert.match(email.html, /Hub A/);
  // ops KPIs + top KAMs
  assert.match(email.html, /Top 5 KAMs by avg time-to-pick/);
  assert.match(email.html, /KAM One/);
  // link + avg explanation
  assert.match(email.html, /https:\/\/tracker\.example\.com\/admin/);
  assert.match(email.html, /Avg = average of the timed issues/);
  assert.doesNotMatch(email.html + email.text, /median/i);
  // text fallback has the numbers too
  assert.match(email.text, /Answered \(any layer\) 5 \(100%\)/);
  assert.match(email.text, /Layer 1 5 \(100%\)/);
  assert.match(email.html, /Hub in-charge \(Layer 1\)/);
  assert.match(email.text, /avg pick 20m/);
  assert.match(email.text, /Full reports: https:\/\/tracker\.example\.com\/admin/);
});

test('empty reports do not crash and say so instead of showing stale numbers', () => {
  const email = buildAutoReportEmail({
    hubReport: buildHubReport({ rows: [], hubInfo: [], now: NOW }),
    opsKamReport: buildOpsKamReport({ rows: [], now: NOW }),
    rangeLabel: 'Today so far',
    now: NOW,
  });
  assert.match(email.html, /No issues in range\./);
  assert.match(email.html, /No hub qualifies yet/);
  assert.match(email.html, /No KAM qualifies yet/);
  assert.match(email.text, /0 issues/);
});

test('cron route guards with CRON_SECRET, supports ?dry=1 and builds today-so-far', () => {
  const route = read('app/api/cron/auto-reports/route.js');
  assert.match(route, /Bearer \$\{secret\}/);
  assert.match(route, /searchParams\.get\('dry'\) === '1'/);
  assert.match(route, /mailerConfigured\(\)/);
  assert.match(route, /buildAutoReportEmail\(/);
  assert.match(route, /sendAll\(/);
  assert.match(route, /AUTO_REPORT_TO/);
  assert.match(route, /todaySoFar/);
  assert.match(route, /readAllPages/);
});

test('vercel.json schedules the auto report every 2 hours, 10:00–20:00 Dhaka', () => {
  const vercel = JSON.parse(read('vercel.json'));
  const entry = vercel.crons.find((c) => c.path === '/api/cron/auto-reports');
  assert.ok(entry, 'cron entry exists');
  assert.equal(entry.schedule, '0 4,6,8,10,12,14 * * *'); // UTC = Dhaka 10,12,14,16,18,20
});

// Admin & masters reports (redesign, Dec 2026): Hub report and Ops-KAM report panels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rangeFor, barW } from '../lib/reportRange.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('admin page renders both report panels below the tab strip', () => {
  const admin = read('app/admin/page.js');
  assert.match(admin, /import HubReportPanel from '..\/..\/components\/reports\/HubReportPanel'/);
  assert.match(admin, /import OpsKamReportPanel from '..\/..\/components\/reports\/OpsKamReportPanel'/);
  assert.match(admin, /tab === 'report' && <div className="mt"><HubReportPanel \/>/);
  assert.match(admin, /tab === 'opskam' && <div className="mt"><OpsKamReportPanel \/>/);
  // The old in-page panels and their stylesheet are gone.
  assert.doesNotMatch(admin, /function HubReportPanel/);
  assert.doesNotMatch(read('app/layout.js'), /hr\.css/);
  assert.match(read('app/layout.js'), /import '\.\/reports\.css'/);
});

test('Hub report keeps its endpoint, zone scoping, ranking and CSV', () => {
  const hub = read('components/reports/HubReportPanel.js');
  assert.match(hub, /\/api\/admin\/hub-report/);
  assert.match(hub, /filterHubsByZone\(report\.hubs, zone\)/);
  assert.match(hub, /rankHubs\(hubsScoped\)/);
  assert.match(hub, /buildHubReportCsv\(report, zone, hubsScoped, league, layerScoped, rescScoped\)/);
});

test('Hub report: every hub name and each "Where answers stop" cell opens the hub drill-down', () => {
  const hub = read('components/reports/HubReportPanel.js');
  // Hub names in the fastest/slowest lists, re-escalated list, "Where answers stop" and the scorecard.
  assert.equal((hub.match(/<HubLink hub=\{h\.hub\} onOpen=\{setDrill\} \/>/g) || []).length, 4);
  assert.doesNotMatch(hub, /<b>\{h\.hub\}<\/b>/);
  // A layer cell opens the drawer filtered to issues with no answer at that layer.
  assert.match(hub, /onClick=\{\(\) => setDrill\(\{ hub: h\.hub, filter: `l\$\{n \+ 1\}` \}\)\}/);
  assert.match(hub, /<HubDetailDrawer[\s\S]*range=\{range\}/);
  const drawer = read('components/reports/HubDetailDrawer.js');
  assert.match(drawer, /\/api\/admin\/hub-report\/hub\?/);
  assert.match(drawer, /qs\.set\('from', range\.from\); qs\.set\('to', range\.to\)/);
  for (const f of ["'l1'", "'l2'", "'l3'", "'none'", "'answered'"]) assert.ok(drawer.includes(`[${f}, `), f);
  // The drill-down builder is server-only: the panel and drawer never import it.
  assert.doesNotMatch(read('lib/hubReport.mjs'), /buildHubDetail/);
  assert.doesNotMatch(drawer, /hubDetail/);
  const route = read('app/api/admin/hub-report/hub/route.js');
  assert.match(route, /requireRole\(auth\.user, \['admin'\]\)/);
  assert.match(route, /\.eq\('is_archived', false\)/);
  assert.match(route, /hub === UNSPECIFIED_HUB \? q\.is\('concern_hub', null\) : q\.eq\('concern_hub', hub\)/);
  assert.match(route, /buildHubDetail\(/);
  for (const c of ['layer1_response_time', 'layer2_response_time', 'layer3_response_time', 'issue_details', 'merchant_name']) {
    assert.match(route, new RegExp(`COLS = '[^']*\\b${c}\\b`), c);
  }
});

test('Hub report: hub-wise issues CSV for Operations, from the report and from one hub', () => {
  const hub = read('components/reports/HubReportPanel.js');
  assert.match(hub, /Hub-wise issues CSV/);
  assert.match(hub, /new URLSearchParams\(\{ zone \}\)/);
  assert.match(hub, /downloadFrom\(`\/api\/admin\/hub-report\/issues\?\$\{qs\}`/);
  const drawer = read('components/reports/HubDetailDrawer.js');
  assert.match(drawer, /downloadFrom\(`\/api\/admin\/hub-report\/issues\?\$\{qs\}`/);
  assert.match(drawer, /new URLSearchParams\(\{ hub: drill\.hub \}\)/);
  // The CSV builder is server-only: built in the route, never shipped to the browser.
  assert.doesNotMatch(hub + drawer, /buildHubIssuesCsv|hubDetail/);
  const route = read('app/api/admin/hub-report/issues/route.js');
  assert.match(route, /requireRole\(auth\.user, \['admin'\]\)/);
  assert.match(route, /\.eq\('is_archived', false\)/);
  assert.match(route, /hub === UNSPECIFIED_HUB \? q\.is\('concern_hub', null\) : q\.eq\('concern_hub', hub\)/);
  assert.match(route, /'Content-Type': 'text\/csv; charset=utf-8'/);
  assert.match(route, /'Content-Disposition': `attachment; filename="\$\{name\}"`/);
  assert.match(route, /buildHubIssuesCsv\(/);
  for (const c of ['issue_id', 'issue_details', 'consignment_id', 'layer1_response', 'layer3_response_time', 'final_response']) {
    assert.match(route, new RegExp(`COLS = '[^']*\\b${c}\\b`), c);
  }
});

test('tracker screens, exports and the email say Avg, never median', () => {
  const files = [
    'components/reports/HubReportPanel.js', 'components/reports/HubDetailDrawer.js', 'components/reports/OpsKamReportPanel.js',
    'components/reports/reportCsv.js', 'components/reports/reportPng.js', 'lib/autoReportEmail.mjs',
    'app/analytics/page.js', 'app/hubs/page.js', 'components/analytics/DashboardRevamp.js', 'components/analytics/AnalyticsKit.js',
    'components/IrAnalytics.js', 'components/KamInsights.js', 'components/OpsKamSourceAnalytics.js',
    'lib/hubReport.mjs', 'lib/opsKamReport.mjs', 'lib/analytics.js', 'lib/analyticsRules.js',
    'lib/irAnalytics.mjs', 'lib/opsKamAnalytics.mjs', 'lib/opsSourceAnalytics.mjs',
  ];
  for (const f of files) assert.doesNotMatch(read(f), /median/i, f);
});

test('Ops-KAM report sends the source filter and keeps ranking and CSV', () => {
  const ops = read('components/reports/OpsKamReportPanel.js');
  assert.match(ops, /\/api\/admin\/ops-kam-report/);
  assert.match(ops, /qs\.set\('source', source\)/);
  assert.match(ops, /rankKams\(report\.kams\)/);
  assert.match(ops, /buildOpsKamReportCsv\(report, report\.kams, league/);
  for (const s of ["'hub'", "'ir'", "'sort'", "'tnl'"]) assert.ok(ops.includes(`value: ${s}`), s);
});

test('ops-kam-report route filters by source tab and returns counts per source', () => {
  const route = read('app/api/admin/ops-kam-report/route.js');
  assert.match(route, /requireRole\(auth\.user, \['admin'\]\)/);
  // ops_issues stores the source sheet as sheet_spreadsheet_id; source_spreadsheet_id only exists
  // in the OSD project and made the live report fail with "column does not exist".
  assert.match(route, /COLS = '[^']*\bsheet_spreadsheet_id\b/);
  assert.doesNotMatch(route, /source_spreadsheet_id'/);
  assert.match(route, /withOpsSource\(/);
  assert.match(route, /inOpsSourceTab\(r, source\)/);
  assert.match(route, /SOURCES\.includes\(searchParams\.get\('source'\)\)/);
  assert.match(route, /sourceCounts/);
});

test('range presets: all time sends no dates, custom keeps typed dates', () => {
  assert.deepEqual(rangeFor('all'), { key: 'all', from: '', to: '' });
  assert.deepEqual(rangeFor('custom', { from: '2026-12-01', to: '2026-12-05' }), { key: 'custom', from: '2026-12-01', to: '2026-12-05' });
  const today = rangeFor('today');
  assert.match(today.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(today.from, today.to);
  const week = rangeFor('7d');
  assert.ok(week.from < week.to);
});

test('bar widths stay inside 0..100 and never NaN', () => {
  assert.equal(barW(null), '0%');
  assert.equal(barW(-5), '0%');
  assert.equal(barW(140), '100%');
  assert.equal(barW(42.5), '42.5%');
});

test('both reports offer a one-page PNG download drawn from the report data', () => {
  const png = read('components/reports/reportPng.js');
  assert.match(png, /export function hubReportPng\(/);
  assert.match(png, /export function opsKamReportPng\(/);
  assert.match(png, /toBlob\(/); // canvas, no screenshot library
  for (const [file, fn, name] of [
    ['components/reports/HubReportPanel.js', 'hubReportPng', 'hub-report_'],
    ['components/reports/OpsKamReportPanel.js', 'opsKamReportPng', 'ops-kam-report_'],
  ]) {
    const panel = read(file);
    assert.match(panel, new RegExp(`import \\{ ${fn}, downloadBlob, rangeText \\} from '\\./reportPng'`));
    assert.match(panel, /onClick=\{exportPng\} disabled=\{!report \|\| pngBusy\}/);
    assert.match(panel, /'Download PNG'/);
    assert.match(panel, new RegExp(`downloadBlob\\(\`${name}.*\\.png\``));
  }
});

test('compact tracker card actions wrap on phones so KAM feedback stays inside the card', () => {
  const css = read('app/issue-cards.css');
  const phone = css.slice(css.indexOf('@media (max-width:640px)'));
  assert.match(phone, /\.icard-compact-actions\{flex-wrap:wrap;justify-content:flex-start;gap:6px\}/);
  assert.match(phone, /\.icard-compact-actions \.kfb\{flex:1 0 auto/);
  assert.match(phone, /\.icard-compact-actions \.kfb-trigger\{width:100%/);
});

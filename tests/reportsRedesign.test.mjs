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

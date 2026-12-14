import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankHubsBy, hubRankIndex, RANK_METRICS, HUB_LEAGUE_MIN, hubRows } from '../lib/hubReport.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const hub = (name, total, responded, completed, zone = 'ISD') => ({
  hub: name, zone, total,
  responded: { count: responded, pct: Math.round((responded / total) * 1000) / 10 },
  completed: { count: completed, pct: Math.round((completed / total) * 1000) / 10 },
  inProgress: { count: 0, pct: 0 }, pending: { count: total - completed, pct: 0 },
  avgResponseHours: 2,
});

const HUBS = [
  hub('A', 10, 9, 2),   // 90% answered, 20% completed
  hub('B', 20, 18, 20), // 90% answered (more issues: wins the tie), 100% completed
  hub('C', 5, 5, 1),    // 100% answered, 20% completed (ties A on complete; A has more issues)
  hub('D', 4, 4, 4),    // too few issues: not ranked
  hub('E', 8, 2, 6),    // 25% answered, 75% completed
];

test('the two rankings are issues vs response and issues vs complete', () => {
  assert.deepEqual(Object.keys(RANK_METRICS), ['response', 'complete']);
  assert.equal(RANK_METRICS.response.key, 'responded');
  assert.equal(RANK_METRICS.complete.key, 'completed');
  assert.throws(() => rankHubsBy(HUBS, 'speed'), /Unknown ranking metric/);
});

test('issues vs response: higher answered share first, ties to more issues, small hubs not ranked', () => {
  const r = rankHubsBy(HUBS, 'response');
  assert.equal(r.minVolume, HUB_LEAGUE_MIN);
  assert.deepEqual(r.ranked.map((h) => h.hub), ['C', 'B', 'A', 'E']);
  assert.deepEqual(r.ranked.map((h) => h.rank), [1, 2, 3, 4]);
  assert.equal(r.qualified, 4);
  assert.equal(r.unranked, 1);
  const b = r.ranked[1];
  assert.equal(b.count, 18);
  assert.equal(b.rate, 90);
  assert.equal(b.gap, 2);
});

test('issues vs complete: completed share first, ties to more issues', () => {
  const r = rankHubsBy(HUBS, 'complete');
  assert.deepEqual(r.ranked.map((h) => h.hub), ['B', 'E', 'A', 'C']);
  assert.equal(r.ranked[0].gap, 0);
  assert.equal(r.ranked[3].gap, 4);
});

test('the scorecard rank index gives both ranks, null below the minimum', () => {
  const idx = hubRankIndex(HUBS);
  assert.deepEqual(idx.get('B'), { response: 2, complete: 1, of: 4 });
  assert.deepEqual(idx.get('C'), { response: 1, complete: 4, of: 4 });
  assert.deepEqual(idx.get('D'), { response: null, complete: null, of: 4 });
  assert.equal(rankHubsBy([], 'response').ranked.length, 0);
});

test('ranks follow real hub rows (Ops status Completed and answered at any layer)', () => {
  const at = (h) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
  const row = (h, done, answered) => ({ concern_hub: h, zone: 'ISD', submitted_at: at(0), ops_status: done ? 'Completed' : 'Pending', issue_response_datetime: answered ? at(2) : null, layer1_response: answered ? 'ok' : '' });
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => row('X', i < 5, i < 1)),
    ...Array.from({ length: 5 }, (_, i) => row('Y', i < 1, i < 5)),
  ];
  const hubs = hubRows(rows);
  assert.deepEqual(rankHubsBy(hubs, 'response').ranked.map((h) => h.hub), ['Y', 'X']);
  assert.deepEqual(rankHubsBy(hubs, 'complete').ranked.map((h) => h.hub), ['X', 'Y']);
});

test('the Summary CSV carries both rankings and the scorecard rank columns', () => {
  const csv = read('components/reports/reportCsv.js');
  assert.match(csv, /import \{ rankHubsBy, hubRankIndex \} from '\.\.\/\.\.\/lib\/hubReport\.mjs'/);
  assert.match(csv, /for \(const metric of \['response', 'complete'\]\)/);
  assert.match(csv, /rankHubsBy\(hubsScoped, metric, \{ minVolume: league\.minVolume \}\)/);
  assert.match(csv, /push\(`Hub ranking: \$\{r\.label\}/);
  assert.match(csv, /for \(const h of r\.ranked\) push\(h\.rank, h\.hub, h\.zone \|\| '', h\.total, h\.count, h\.rate \?\? '', h\.gap/);
  assert.match(csv, /'Response rank', 'Complete rank'/);
  assert.match(csv, /hubRankIndex\(hubsScoped, \{ minVolume: league\.minVolume \}\)/);
  assert.match(csv, /push\('Hub ranking', `Issues vs response/);
});
test('the Hub report shows the ranking card above "Where answers stop" and rank columns in the scorecard', () => {
  const panel = read('components/reports/HubReportPanel.js');
  assert.ok(panel.indexOf('<HubRankingCard') > 0 && panel.indexOf('<HubRankingCard') < panel.indexOf('title="Where answers stop"'));
  assert.match(panel, /rankHubsBy\(hubs, metric\)/);
  assert.match(panel, /Best first/);
  assert.match(panel, /Worst first/);
  assert.match(panel, /filter: isResp \? 'none' : 'notdone'/);
  assert.match(panel, /label: 'Response rank'/);
  assert.match(panel, /label: 'Complete rank'/);
  assert.match(panel, /key: 'done', label: 'Completed'/);
  assert.match(panel, /<dt>Hub ranking<\/dt>/);

  const drawer = read('components/reports/HubDetailDrawer.js');
  assert.match(drawer, /\['notdone', 'Not completed', \(i\) => i\.opsStatus !== 'Completed'\]/);
});

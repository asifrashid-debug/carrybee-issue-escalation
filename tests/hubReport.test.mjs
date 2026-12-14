import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHubReport, feedbackBreakdown, filterHubsByZone, hubRows, layerNoResponseRows,
  rankHubs, reescalatedRows, scopeStats, UNSPECIFIED_HUB,
} from '../lib/hubReport.mjs';
import { buildHubDetail, buildHubIssuesCsv, dhakaStamp, HUB_ISSUES_CSV_HEAD } from '../lib/hubDetail.mjs';

const H = 3600e3;
const T0 = Date.parse('2026-11-20T06:00:00.000Z'); // 12:00 Dhaka
const at = (h) => new Date(T0 + h * H).toISOString();

// responded: submits at T0, first response `h` hours later when h != null.
const row = (over = {}) => ({
  issue_id: 'ESC-1',
  submitted_at: at(0),
  zone: 'ISD',
  concern_hub: 'Hub A',
  division: 'Dhaka',
  regional_lead: 'Lead A',
  issue_status: 'Open',
  ops_status: 'Pending',
  kam_feedback_status: 'Pending',
  issue_response_datetime: null,
  ...over,
});

test('ops_status partitions the scope: completed + in progress + pending = total', () => {
  const rows = [
    row({ ops_status: 'Completed' }),
    row({ ops_status: 'In progress' }),
    row({ ops_status: 'Pending' }),
    row({ ops_status: 'Critical issue' }),
    row({ ops_status: null }),
    row({ ops_status: 'Something new' }),
  ];
  const s = scopeStats(rows);
  assert.equal(s.total, 6);
  assert.equal(s.completed.count, 1);
  assert.equal(s.inProgress.count, 1);
  assert.equal(s.pending.count, 4); // Pending + Critical + blank + unknown
  assert.equal(s.completed.count + s.inProgress.count + s.pending.count, s.total);
  assert.equal(s.completed.pct, 16.7);
  assert.equal(s.pending.pct, 66.7);
});

test('issue_status gives the open/closed indicators: Reopened counts as open', () => {
  const rows = [
    row({ issue_status: 'Closed' }),
    row({ issue_status: 'Open' }),
    row({ issue_status: 'Reopened' }),
  ];
  const s = scopeStats(rows);
  assert.equal(s.closed.count, 1);
  assert.equal(s.closed.pct, 33.3);
  assert.equal(s.open.count, 2);
  assert.equal(s.open.pct, 66.7);
  assert.equal(s.open.count + s.closed.count, s.total);
});

test('response metrics: responded count/pct and avg hours (no median)', () => {
  const rows = [
    row({ issue_response_datetime: at(2), layer1_response: 'on it' }), // 2h
    row({ issue_response_datetime: at(4), layer2_response: 'cluster lead' }), // 4h
    row({ issue_response_datetime: at(6), layer3_response: 'regional lead' }), // 6h
    row(), // never responded
    row({ issue_response_datetime: 'not-a-date', layer1_response: 'x' }), // ignored
  ];
  const s = scopeStats(rows);
  assert.equal(s.total, 5);
  assert.equal(s.responded.count, 3);
  assert.equal(s.responded.pct, 60);
  assert.equal(s.avgResponseHours, 4);
  assert.equal('medianResponseHours' in s, false);
});

test('a reply typed and then deleted does not count as answered', () => {
  const rows = [
    // stamp kept from a deleted reply, every layer blank now
    row({ issue_response_datetime: at(1), layer1_response: '', layer2_response: '   ', layer3_response: null }),
    row({ issue_response_datetime: at(3), layer2_response: 'cluster lead' }),
  ];
  const s = scopeStats(rows);
  assert.equal(s.responded.count, 1);
  assert.equal(s.responded.pct, 50);
  assert.equal(s.avgResponseHours, 3); // the deleted reply's 1h is not timed
});

test('layer 1 metrics: hub in-charge answers and their reply time', () => {
  const rows = [
    row({ issue_response_datetime: at(1), layer1_response: 'hub', layer1_response_time: at(1) }),
    row({ issue_response_datetime: at(2), layer1_response: 'hub', layer1_response_time: at(5) }), // L2 first, L1 later
    row({ issue_response_datetime: at(2), layer2_response: 'cluster lead only' }), // answered, not at layer 1
    row({ layer1_response: 'legacy text', layer1_response_time: null }), // counted, not timed
    row(),
  ];
  const s = scopeStats(rows);
  assert.equal(s.layer1.count, 3);
  assert.equal(s.layer1.pct, 60);
  assert.equal(s.avgLayer1Hours, 3);
  assert.equal(s.responded.count, 3); // the legacy row has no response stamp
});

test('layer 1 count matches the blank-cell table: answered at layer 1 + layer 1 gaps = issues', () => {
  const rows = [
    row({ concern_hub: 'Hub A', layer1_response: 'hub', layer1_response_time: at(1) }),
    row({ concern_hub: 'Hub A', layer2_response: 'cluster lead', issue_response_datetime: at(2) }),
    row({ concern_hub: 'Hub A' }),
  ];
  const [hub] = hubRows(rows);
  const [gaps] = layerNoResponseRows(rows);
  assert.equal(hub.layer1.count + gaps.layer1.count, hub.total);
});

test('an empty scope returns zeros and nulls, never NaN', () => {
  const s = scopeStats([]);
  assert.equal(s.total, 0);
  assert.equal(s.responded.count, 0);
  assert.equal(s.responded.pct, null);
  assert.equal(s.avgResponseHours, null);
  assert.equal(s.layer1.count, 0);
  assert.equal(s.layer1.pct, null);
  assert.equal(s.avgLayer1Hours, null);
  assert.equal(s.completed.pct, null);
});

test('buildHubReport splits by zone and the All row equals the totals', () => {
  const rows = [
    row({ zone: 'ISD', issue_response_datetime: at(2), layer1_response: 'ok' }),
    row({ zone: 'ISD', ops_status: 'Completed' }),
    row({ zone: 'CTG', ops_status: 'In progress' }),
    row({ zone: 'OSD', ops_status: 'Pending' }),
    row({ zone: 'Other', ops_status: 'Pending' }), // outside the three report zones
  ];
  const report = buildHubReport({ rows, now: new Date('2026-12-01T00:00:00Z') });
  assert.equal(report.total, 5);
  assert.deepEqual(report.zones.map((z) => z.zone), ['ISD', 'CTG', 'OSD']);
  assert.equal(report.zones[0].total, 2);
  assert.equal(report.zones[0].responded.count, 1);
  assert.equal(report.zones[1].total, 1);
  assert.equal(report.zones[1].inProgress.count, 1);
  assert.equal(report.zones[2].pending.count, 1);
  // zone rows only cover the three report zones, so their sums may be below the total;
  // the overall scope must still account for every row.
  assert.equal(report.overall.total, 5);
  assert.equal(report.overall.completed.count + report.overall.inProgress.count + report.overall.pending.count, 5);
  assert.equal(report.generatedAt, '2026-12-01T00:00:00.000Z');
});

test('feedback breakdown keeps the outcome order and buckets unknowns', () => {
  const rows = [
    row({ kam_feedback_status: 'Resolved' }),
    row({ kam_feedback_status: 'Resolved' }),
    row({ kam_feedback_status: 'Not Resolved' }),
    row({ kam_feedback_status: 'Pending' }),
    row({ kam_feedback_status: null }),
    row({ kam_feedback_status: 'Brand new status' }),
  ];
  const items = feedbackBreakdown(rows);
  assert.deepEqual(items.map((i) => i.label), [
    'Resolved', 'Not Resolved', 'Improper Remarks', 'Auto Resolved (HUB No Response)',
    'Not executed as requested', 'Pending', 'No feedback yet',
  ]);
  const byLabel = Object.fromEntries(items.map((i) => [i.label, i]));
  assert.equal(byLabel.Resolved.count, 2);
  assert.equal(byLabel.Resolved.pct, 33.3);
  assert.equal(byLabel['No feedback yet'].count, 2); // null + unknown
  const sum = items.reduce((n, i) => n + i.count, 0);
  assert.equal(sum, rows.length);
});

test('hubRows groups by concern_hub and enriches from hub_master', () => {
  const rows = [
    row({ concern_hub: 'Hub A' }),
    row({ concern_hub: 'Hub A', zone: 'ISD', ops_status: 'Completed' }),
    row({ concern_hub: 'Hub B', zone: 'CTG' }),
    row({ concern_hub: null }),
  ];
  const hubs = hubRows(rows, [{ hub_name: 'Hub B', zone: 'OSD', division: 'CTG', regional_lead: 'Lead B' }]);
  const names = hubs.map((h) => h.hub);
  assert.ok(names.includes('Hub A') && names.includes('Hub B') && names.includes('Unspecified'));
  const b = hubs.find((h) => h.hub === 'Hub B');
  assert.equal(b.zone, 'OSD'); // hub_master wins over the issue row
  assert.equal(b.division, 'CTG');
  const a = hubs.find((h) => h.hub === 'Hub A');
  assert.equal(a.total, 2);
  assert.equal(a.completed.count, 1);
  // sorted by volume, then name
  assert.equal(hubs[0].hub, 'Hub A');
});

test('layerNoResponseRows counts blank layer responses per hub with percentages', () => {
  const rows = [
    row({ concern_hub: 'Hub A', layer1_response: null, layer2_response: '', layer3_response: 'ok' }),
    row({ concern_hub: 'Hub A', layer1_response: 'answered', layer2_response: '   ', layer3_response: null }),
    row({ concern_hub: 'Hub B', layer1_response: null, layer2_response: null, layer3_response: null }),
    row({ concern_hub: null, layer1_response: 'x', layer2_response: 'y', layer3_response: 'z' }),
  ];
  const hubs = layerNoResponseRows(rows, [{ hub_name: 'Hub B', zone: 'CTG' }]);
  const a = hubs.find((h) => h.hub === 'Hub A');
  const b = hubs.find((h) => h.hub === 'Hub B');
  const u = hubs.find((h) => h.hub === 'Unspecified');
  assert.deepEqual([a.layer1.count, a.layer2.count, a.layer3.count], [1, 2, 1]);
  assert.equal(a.layer1.pct, 50);
  assert.deepEqual([b.layer1.count, b.layer2.count, b.layer3.count], [1, 1, 1]);
  assert.equal(b.zone, 'CTG'); // hub_master wins
  assert.equal(b.layer1.pct, 100);
  assert.deepEqual([u.layer1.count, u.layer2.count, u.layer3.count], [0, 0, 0]); // all three cells have content
  assert.equal(a.total, 2);
  // sorted by the layer-1 no-response count, then volume
  assert.deepEqual(hubs.map((h) => h.hub), ['Hub A', 'Hub B', 'Unspecified']);
});

test('reescalatedRows uses the dashboard rule: times > 0 or a reference issue', () => {
  const rows = [
    row({ concern_hub: 'Hub A', times_issue_escalated: 2, reference_issue_id: null }),
    row({ concern_hub: 'Hub A', times_issue_escalated: 0, reference_issue_id: 'ESC-PARENT' }),
    row({ concern_hub: 'Hub A', times_issue_escalated: null, reference_issue_id: null }),
    row({ concern_hub: 'Hub A', times_issue_escalated: 0, reference_issue_id: null }),
    row({ concern_hub: 'Hub B', times_issue_escalated: 1, reference_issue_id: null }),
    row({ concern_hub: 'Hub B', times_issue_escalated: null, reference_issue_id: 'ESC-PARENT' }),
  ];
  const hubs = reescalatedRows(rows, []);
  const a = hubs.find((h) => h.hub === 'Hub A');
  const b = hubs.find((h) => h.hub === 'Hub B');
  assert.equal(a.reescalated.count, 2); // times>0 + reference only; the plain rows don't count
  assert.equal(a.reescalated.pct, 50);
  assert.equal(b.reescalated.count, 2);
  assert.equal(b.reescalated.pct, 100);
  // sorted by re-escalated count, then volume
  assert.deepEqual(hubs.map((h) => h.hub), ['Hub A', 'Hub B']);
});

test('buildHubReport includes both hub-wise sections', () => {
  const rows = [
    row({ layer1_response: null, times_issue_escalated: 1 }),
    row({ layer1_response: 'ok' }),
  ];
  const report = buildHubReport({ rows, now: new Date('2026-12-01T00:00:00Z') });
  assert.equal(report.layerNoResponse.length, 1);
  assert.equal(report.layerNoResponse[0].layer1.count, 1);
  assert.equal(report.reescalated.length, 1);
  assert.equal(report.reescalated[0].reescalated.count, 1);
});

test('rankHubs: min volume qualification, fastest on top, slowest at the bottom', () => {
  const mk = (hub, total, avgH) => ({ hub, zone: 'ISD', total, responded: { count: total, pct: 100 }, completed: { count: 0, pct: 0 }, avgResponseHours: avgH });
  const hubs = [
    mk('Fast', 10, 1),
    mk('Mid', 8, 3),
    mk('Slow', 12, 9),
    mk('Slowest', 6, 20),
    mk('Tiny', 2, 0.5), // below min volume
    mk('Silent', 9, null), // never responded
  ];
  const league = rankHubs(hubs, { minVolume: 5 });
  assert.equal(league.qualified, 4);
  assert.equal(league.minVolume, 5);
  assert.deepEqual(league.top.map((h) => h.hub), ['Fast', 'Mid', 'Slow', 'Slowest']);
  assert.deepEqual(league.bottom.map((h) => h.hub), ['Slowest', 'Slow', 'Mid', 'Fast']);
  assert.equal(league.top.length <= 10, true);
});

test('rankHubs caps both lists at 10 and filterHubsByZone scopes hub tables', () => {
  const hubs = Array.from({ length: 14 }, (_, i) => ({
    hub: `Hub ${String(i).padStart(2, '0')}`,
    zone: i % 2 ? 'ISD' : 'CTG',
    total: 6,
    responded: { count: 6, pct: 100 },
    completed: { count: 0, pct: 0 },
    avgResponseHours: 14 - i,
  }));
  const league = rankHubs(hubs, { minVolume: 5 });
  assert.equal(league.top.length, 10);
  assert.equal(league.bottom.length, 10);
  assert.equal(league.top[0].hub, 'Hub 13'); // avg 1h is the fastest
  assert.equal(league.bottom[0].hub, 'Hub 00'); // avg 14h is the slowest
  const isd = filterHubsByZone(hubs, 'ISD');
  assert.ok(isd.length > 0 && isd.every((h) => h.zone === 'ISD'));
  assert.equal(filterHubsByZone(hubs, 'All Zones').length, 14);
  assert.equal(filterHubsByZone(hubs, null).length, 14);
});

// ---- Hub drill-down (buildHubDetail) ----
test('hub detail: per-layer answered / no-answer counts match the "Where answers stop" row', () => {
  const rows = [
    row({ issue_id: 'ESC-1', layer1_response: 'on it', layer1_response_time: at(1), issue_response_datetime: at(1) }),
    row({ issue_id: 'ESC-2', layer1_response: 'x', layer2_response: 'y', layer2_response_time: at(3), issue_response_datetime: at(2) }),
    row({ issue_id: 'ESC-3', layer3_response: '  done ', layer3_response_time: at(5), issue_response_datetime: at(5) }),
    row({ issue_id: 'ESC-4', layer1_response: '   ' }),
  ];
  const d = buildHubDetail({ rows, hub: 'Hub A' });
  const stop = layerNoResponseRows(rows)[0];
  for (const k of ['layer1', 'layer2', 'layer3']) {
    assert.deepEqual(d.answers[k].noAnswer, stop[k]);
    assert.equal(d.answers[k].answered.count + d.answers[k].noAnswer.count, 4);
  }
  assert.equal(d.answers.layer1.answered.count, 2);
  assert.equal(d.answers.layer2.answered.count, 1);
  assert.equal(d.answers.layer3.answered.count, 1);
  assert.deepEqual(d.depth.map((x) => x.count), [1, 2, 1, 0]);
  assert.equal(d.stats.responded.count, 3);
  assert.equal(d.total, 4);
});

test('hub detail: issues newest first with trimmed layer answers, times and first reply', () => {
  const rows = [
    row({ issue_id: 'ESC-1', submitted_at: at(0), layer1_response: ' ok ', layer1_response_time: at(2), issue_response_datetime: at(2) }),
    row({ issue_id: 'ESC-2', submitted_at: at(10), merchant_name: 'Shop', consignment_id: 'CB1', issue_details: 'parcel late', times_issue_escalated: 1 }),
    row({ issue_id: 'ESC-3', submitted_at: at(5), layer2_response: 'typed', layer2_response_time: 'garbage', issue_response_datetime: null }),
  ];
  const d = buildHubDetail({ rows, hub: 'Hub A' });
  assert.deepEqual(d.issues.map((i) => i.id), ['ESC-2', 'ESC-3', 'ESC-1']);
  const [i2, i3, i1] = d.issues;
  assert.equal(i2.merchant, 'Shop');
  assert.equal(i2.consignment, 'CB1');
  assert.equal(i2.details, 'parcel late');
  assert.equal(i2.reescalated, true);
  assert.equal(i2.answeredLayers, 0);
  assert.equal(i2.firstReplyHours, null);
  assert.deepEqual(i1.layers[0], { n: 1, text: 'ok', at: at(2), hours: 2 });
  assert.equal(i1.firstReplyHours, 2);
  assert.equal(i3.layers[1].text, 'typed');
  assert.equal(i3.layers[1].at, null); // a bad time is not shown
  assert.equal(i3.firstReplyHours, null);
  assert.equal(d.reescalated.count, 1);
});

test('hub detail: hub_master meta wins, rows fill the gaps, empty hub is safe', () => {
  const d = buildHubDetail({ rows: [row()], hub: 'Hub A', hubInfo: [{ hub_name: 'Hub A', zone: 'OSD', division: 'Khulna', regional_lead: null }], range: { from: '2026-11-01', to: '2026-11-30' } });
  assert.equal(d.zone, 'OSD');
  assert.equal(d.division, 'Khulna');
  assert.equal(d.regionalLead, 'Lead A');
  assert.deepEqual(d.range, { from: '2026-11-01', to: '2026-11-30' });
  const e = buildHubDetail({ rows: [], hub: 'Nowhere' });
  assert.equal(e.total, 0);
  assert.equal(e.answers.layer1.noAnswer.count, 0);
  assert.equal(e.answers.layer1.noAnswer.pct, null);
  assert.deepEqual(e.issues, []);
});

test('hub detail: issues with no hub group under the Unspecified name', () => {
  assert.equal(UNSPECIFIED_HUB, 'Unspecified');
  assert.equal(hubRows([row({ concern_hub: null })])[0].hub, UNSPECIFIED_HUB);
});
// ---- Hub-wise issues CSV (buildHubIssuesCsv) ----
// Minimal RFC 4180 reader for the assertions below (quotes, doubled quotes, CRLF inside cells).
function parseCsv(text) {
  const out = []; let rowCells = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rowCells.push(cell); cell = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { rowCells.push(cell); out.push(rowCells); rowCells = []; cell = ''; i++; }
    else cell += c;
  }
  if (cell || rowCells.length) { rowCells.push(cell); out.push(rowCells); }
  return out;
}

test('hub issues CSV: one row per issue, zones then hubs A-Z, newest first, hub_master zone wins', () => {
  const rows = [
    row({ issue_id: 'ESC-B1', concern_hub: 'Hub B', zone: 'ISD' }),
    row({ issue_id: 'ESC-A-old', submitted_at: at(-5), layer1_response: 'ok', layer1_response_time: at(-3), issue_response_datetime: at(-3) }),
    row({ issue_id: 'ESC-A-new', submitted_at: at(0), issue_details: 'Parcel "damaged", box torn\r\nsecond line', merchant_name: 'Luxe Choco BD' }),
    row({ issue_id: 'ESC-C1', concern_hub: 'Hub C', zone: 'OSD', times_issue_escalated: 2 }),
    row({ issue_id: 'ESC-U1', concern_hub: null }),
  ];
  const hubInfo = [{ hub_name: 'Hub B', zone: 'CTG', division: 'Chattogram', regional_lead: 'Lead B' }];
  const { csv, hubs, issues } = buildHubIssuesCsv({ rows, hubInfo });
  assert.equal(csv.charCodeAt(0), 0xfeff); // BOM so Excel reads Bangla text
  const table = parseCsv(csv.slice(1));
  assert.deepEqual(table[0], HUB_ISSUES_CSV_HEAD);
  assert.equal(hubs, 4);
  assert.equal(issues, 5);
  const col = (name) => HUB_ISSUES_CSV_HEAD.indexOf(name);
  assert.deepEqual(table.slice(1).map((r) => r[col('Issue ID')]), ['ESC-A-new', 'ESC-A-old', 'ESC-U1', 'ESC-B1', 'ESC-C1']);
  assert.deepEqual(table.slice(1).map((r) => r[col('Hub')]), ['Hub A', 'Hub A', 'Unspecified', 'Hub B', 'Hub C']);
  const b = table.find((r) => r[col('Issue ID')] === 'ESC-B1');
  assert.equal(b[col('Zone')], 'CTG');
  assert.equal(b[col('Regional lead')], 'Lead B');
  const n = table.find((r) => r[col('Issue ID')] === 'ESC-A-new');
  assert.equal(n[col('Issue details')], 'Parcel "damaged", box torn\r\nsecond line');
  assert.equal(n[col('Merchant')], 'Luxe Choco BD');
  assert.equal(n[col('Raised (Dhaka)')], '2026-11-20 12:00');
  assert.equal(n[col('No answer at')], 'Layer 1, Layer 2, Layer 3');
  const o = table.find((r) => r[col('Issue ID')] === 'ESC-A-old');
  assert.equal(o[col('Layers answered (of 3)')], '1');
  assert.equal(o[col('No answer at')], 'Layer 2, Layer 3');
  assert.equal(o[col('First reply (h)')], '2');
  assert.equal(o[col('Layer 1 answer (hub in-charge)')], 'ok');
  assert.equal(o[col('Layer 1 answered at (Dhaka)')], '2026-11-20 09:00');
  assert.equal(o[col('KAM feedback')], 'Pending');
  assert.equal(table.find((r) => r[col('Issue ID')] === 'ESC-C1')[col('Re-escalated')], 'Yes');
});

test('hub issues CSV: zone chip and single hub scope the rows', () => {
  const rows = [
    row({ issue_id: 'B1', concern_hub: 'Hub B', zone: 'ISD' }),
    row({ issue_id: 'A1' }),
    row({ issue_id: 'A2' }),
  ];
  const hubInfo = [{ hub_name: 'Hub B', zone: 'CTG' }];
  const ctg = parseCsv(buildHubIssuesCsv({ rows, hubInfo, zone: 'CTG' }).csv.slice(1));
  assert.deepEqual(ctg.slice(1).map((r) => r[4]), ['B1']);
  const one = buildHubIssuesCsv({ rows, hubInfo, hub: 'Hub A' });
  assert.equal(one.issues, 2);
  assert.equal(one.hubs, 1);
  const none = buildHubIssuesCsv({ rows: [], hubInfo });
  assert.equal(parseCsv(none.csv.slice(1)).length, 1); // header only
  assert.equal(dhakaStamp('bad'), '');
  assert.equal(dhakaStamp(null), '');
});
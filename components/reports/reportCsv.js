// CSV builders and small formatters shared by the Hub Report and Ops-KAM Report panels.
// Moved unchanged from app/admin/page.js; the CSV columns follow the reports on screen.
import { fmtN } from '../cw/format';
import { rankHubsBy, hubRankIndex } from '../../lib/hubReport.mjs';

// "n (pct%)" cell for the report tables — one helper keeps every table in the same format.
export const np = (s) => (!s ? '—' : `${fmtN(s.count)}${s.pct == null ? '' : ` (${s.pct}%)`}`);
export const fmtM = (v) => (v == null ? '—' : `${v}m`);

export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// One plain-language definition of "Avg", reused by both reports' methodology blocks.
export const AVG_DEF = 'the average: all the times added up and divided by the number of issues timed.';

// CSV export mirrors the on-screen .hr report section-for-section, in the same order:
// meta → KPI summary → zone summary → chart data → top/bottom hubs → KAM feedback →
// the two hub-wise sections → scorecard → methodology. Same labels as the screen.
export function buildHubReportCsv(report, zone, hubsScoped, league, layerScoped = [], rescScoped = []) {
  const L = [];
  const push = (...cells) => L.push(cells);
  const npCsv = (s) => (!s ? '' : `${s.count} (${s.pct == null ? '' : s.pct}%)`);
  const zoneCards = [...report.zones, { zone: 'All', ...report.overall }];

  push('Hub performance report');
  push('Generated (UTC)', report.generatedAt);
  push('Range', report.range ? `${report.range.from} to ${report.range.to} (Dhaka days)` : 'All time');
  push('Hub tables zone scope', zone);
  push('');
  push('Summary (KPI cards)');
  push('Metric', 'Value', 'Detail');
  push('Issues in range', report.total, report.range ? `${report.range.from} → ${report.range.to}` : 'all time');
  push('Answered (any layer)', npCsv(report.overall.responded),
    `avg ${report.overall.avgResponseHours ?? ''}h`);
  push('Hub in-charge (Layer 1)', npCsv(report.overall.layer1),
    `avg ${report.overall.avgLayer1Hours ?? ''}h`);
  push('Open', npCsv(report.overall.open), 'issue not Closed');
  push('Completed', npCsv(report.overall.completed), 'ops_status Completed');
  push('Pending', npCsv(report.overall.pending), 'Pending + Critical');
  push('');
  push('Zone-wise summary (zone cards on screen)');
  push('Zone', 'Issues', 'Answered, any layer (%)', 'Answered (any layer)', 'Avg response (h)',
    'Layer 1 answered', 'Avg Layer 1 response (h)', 'Open', 'Closed', 'Completed', 'In progress', 'Pending');
  for (const z of zoneCards) {
    push(z.zone, z.total, z.responded.pct ?? '', npCsv(z.responded), z.avgResponseHours ?? '',
      npCsv(z.layer1), z.avgLayer1Hours ?? '',
      npCsv(z.open), npCsv(z.closed), npCsv(z.completed), npCsv(z.inProgress), npCsv(z.pending));
  }
  push('');
  push('Charts');
  push('Answered (any layer) by zone');
  push('Zone', 'Answered, any layer (%)', 'Answered (any layer)', 'Issues');
  for (const z of zoneCards) push(z.zone, z.responded.pct ?? '', z.responded.count, z.total);
  push('Ops split');
  push('Bucket', 'Count', 'Share (%)');
  push('Completed', report.overall.completed.count, report.overall.completed.pct ?? '');
  push('In progress', report.overall.inProgress.count, report.overall.inProgress.pct ?? '');
  push('Pending', report.overall.pending.count, report.overall.pending.pct ?? '');
  push('');
  push('Top / bottom hubs by avg first response');
  push(`Top 10 best performing hubs (avg first response, ${league.minVolume}+ issues)`);
  push('Rank', 'Hub', 'Zone', 'Issues', 'Answered (any layer)', 'Layer 1 answered', 'Avg response (h)', 'Completed');
  league.top.forEach((h, i) => push(i + 1, h.hub, h.zone || '', h.total, npCsv(h.responded), npCsv(h.layer1),
    h.avgResponseHours ?? '', npCsv(h.completed)));
  push('');
  push(`Top 10 worst performing hubs (avg first response, ${league.minVolume}+ issues)`);
  push('Rank', 'Hub', 'Zone', 'Issues', 'Answered (any layer)', 'Layer 1 answered', 'Avg response (h)', 'Completed');
  league.bottom.forEach((h, i) => push(i + 1, h.hub, h.zone || '', h.total, npCsv(h.responded), npCsv(h.layer1),
    h.avgResponseHours ?? '', npCsv(h.completed)));
  push('');
  for (const metric of ['response', 'complete']) {
    const r = rankHubsBy(hubsScoped, metric, { minVolume: league.minVolume });
    const done = metric === 'response' ? 'Answered (any layer)' : 'Completed (Ops status)';
    push(`Hub ranking: ${r.label} (share of the hub's issues ${r.verb}, ${r.minVolume}+ issues, ties go to more issues)`);
    push('Rank', 'Hub', 'Zone', 'Issues', done, `${r.short} (%)`, metric === 'response' ? 'Not answered' : 'Not completed', 'Avg response (h)');
    for (const h of r.ranked) push(h.rank, h.hub, h.zone || '', h.total, h.count, h.rate ?? '', h.gap, h.avgResponseHours ?? '');
    push('');
  }
  push('KAM feedback-wise data');
  push('Feedback status', 'ISD', 'CTG', 'OSD', 'All');
  for (const f of report.overall.feedback) {
    const cell = (arr) => { const hit = (arr || []).find((x) => x.label === f.label); return hit ? npCsv(hit) : '0 (0%)'; };
    push(f.label, ...report.zones.map((z) => cell(z.feedback)), cell(report.overall.feedback));
  }
  push('');
  push('No response by layer (hub-wise · blank layer response cell)');
  push('Hub', 'Zone', 'Issues', 'Layer 1', 'Layer 2', 'Layer 3');
  for (const h of layerScoped) push(h.hub, h.zone || '', h.total, npCsv(h.layer1), npCsv(h.layer2), npCsv(h.layer3));
  push('');
  push('Re-escalated issues (hub-wise)');
  push('Hub', 'Zone', 'Issues', 'Re-escalated');
  for (const h of rescScoped) push(h.hub, h.zone || '', h.total, npCsv(h.reescalated));
  push('');
  push('Hub scorecard');
  push('Hub', 'Zone', 'Division', 'Issues', 'Answered (any layer)', 'Avg response (h)',
    'Layer 1 answered', 'Avg Layer 1 response (h)', 'Open', 'Completed', 'In progress', 'Pending',
    'Response rank', 'Complete rank');
  const ranks = hubRankIndex(hubsScoped, { minVolume: league.minVolume });
  for (const h of hubsScoped) {
    const rk = ranks.get(h.hub) || {};
    push(h.hub, h.zone || '', h.division || '', h.total, npCsv(h.responded),
      h.avgResponseHours ?? '', npCsv(h.layer1), h.avgLayer1Hours ?? '',
      npCsv(h.open), npCsv(h.completed), npCsv(h.inProgress), npCsv(h.pending),
      rk.response ?? `not ranked (<${league.minVolume} issues)`, rk.complete ?? `not ranked (<${league.minVolume} issues)`);
  }
  push('');
  push('How this report is computed');
  push('Term', 'Definition');
  push('Response time', 'submitted → first answer at any layer (issue_response_datetime)');
  push('Avg', AVG_DEF);
  push('Answered (any layer)', 'has a parseable first-response timestamp and a saved answer in Layer 1, 2 or 3; a reply typed and then deleted does not count');
  push('Layer 1 answered', 'the hub in-charge answered: layer1_response holds text; Layer 1 response time = submitted → layer1_response_time');
  push('Open', 'issue_status ≠ Closed — Reopened counts as open');
  push('Ops partition', 'Completed / In progress by ops_status; Pending = everything else (Pending, Critical, blanks) — the three never overlap and always sum to the total');
  push('No response by layer', 'blank layer1/2/3_response cell — an issue resolved at Layer 1 counts as no response for Layers 2 and 3');
  push('Re-escalated', 'times_issue_escalated > 0 or a reference_issue_id (same rule as the analytics page)');
  push('Hub ranking', `Issues vs response = share of the hub's issues answered at any layer; Issues vs complete = share with Ops status Completed. Higher share ranks higher, a tie goes to the hub with more issues; hubs need ${league.minVolume}+ issues; ranks are within the zone scope`);
  push('Percentages', 'of the scope\'s issues, rounded to one decimal');
  push('Archived', 'excluded; empty dates mean all time (Dhaka days on submitted_at)');
  return L.map((row) => row.map(csvCell).join(',')).join('\n');
}

// CSV export of exactly what the Ops-KAM report shows.
export function buildOpsKamReportCsv(report, kams, league, sourceLabel = 'HUB · IR · Sort · TNL (all)') {
  const L = [];
  const push = (...cells) => L.push(cells);
  const npCsv = (s) => (!s ? '' : `${s.count} (${s.pct == null ? '' : s.pct}%)`);
  const covCsv = (c) => `${c.given}/${c.eligible} (${c.pct == null ? '' : c.pct}%)`;
  push('Ops-KAM performance report');
  push('Generated (UTC)', report.generatedAt);
  push('Range', report.range ? `${report.range.from} to ${report.range.to} (Dhaka days)` : 'All time');
  push('Sources', sourceLabel);
  push('Left out', `${report.noKam || 0} issues with no KAM (no KAM can see them to pick)`);
  push('');
  push('Zone-wise summary');
  push('Zone', 'Issues', 'Picked', 'Avg pick (min)', 'Closed', 'Open',
    'Raised (open)', 'Picked (open)', 'In progress (open)', 'Avg close (h)');
  for (const z of [...report.zones, { zone: 'All', ...report.overall }]) {
    push(z.zone, z.total, npCsv(z.picked), z.avgPickMins ?? '',
      npCsv(z.closed), npCsv(z.open), z.detail.raised, z.detail.picked, z.detail.inProgress,
      z.avgCloseHours ?? '');
  }
  push('');
  push('Validation (count · percentage of issues in scope)');
  push('Validation status', 'ISD', 'CTG', 'OSD', 'All');
  for (const v of report.overall.validation) {
    const cell = (arr) => { const hit = (arr || []).find((x) => x.label === v.label); return hit ? npCsv(hit) : '0 (0%)'; };
    push(v.label, ...report.zones.map((z) => cell(z.validation)), cell(report.overall.validation));
  }
  push('');
  push('Coverage (eligible = picked or later)');
  push('Zone', 'Eligible', 'Feedback given', 'Validation given');
  for (const z of [...report.zones, { zone: 'All', coverage: report.overall.coverage }]) {
    push(z.zone, z.coverage.eligible, covCsv(z.coverage.feedback), covCsv(z.coverage.validation));
  }
  push('');
  push(`Top 10 best KAMs (avg time-to-pick, ${league.minVolume}+ issues)`);
  push('Rank', 'KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Closed', 'Feedback coverage', 'Validation coverage');
  league.top.forEach((k, i) => push(i + 1, k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '',
    npCsv(k.closed), covCsv(k.coverage.feedback), covCsv(k.coverage.validation)));
  push('');
  push(`Top 10 worst KAMs (avg time-to-pick, ${league.minVolume}+ issues)`);
  push('Rank', 'KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Closed', 'Feedback coverage', 'Validation coverage');
  league.bottom.forEach((k, i) => push(i + 1, k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '',
    npCsv(k.closed), covCsv(k.coverage.feedback), covCsv(k.coverage.validation)));
  push('');
  push('KAM scorecard');
  push('KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Closed', 'Avg close (h)', 'Open', 'Feedback coverage', 'Validation coverage');
  for (const k of kams) {
    push(k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '',
      npCsv(k.closed), k.avgCloseHours ?? '', npCsv(k.open),
      covCsv(k.coverage.feedback), covCsv(k.coverage.validation));
  }
  push('');
  push('How this report is computed');
  push('Term', 'Definition');
  push('Avg', AVG_DEF);
  return L.map((row) => row.map(csvCell).join(',')).join('\n');
}

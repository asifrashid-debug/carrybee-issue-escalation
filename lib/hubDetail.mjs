// Server-only: one hub's drill-down for GET /api/admin/hub-report/hub (Hub report → click a hub),
// and the hub-wise issue list CSV for GET /api/admin/hub-report/issues (shared with Operations).
// Kept out of lib/hubReport.mjs, which the report panel imports, so it never ships to the browser.
// `rows` are non-archived issues in the chosen range. Counts use the report's rules, so
// they match the row that was clicked:
//   answers.layerN   — answered = the layer cell holds text; noAnswer = blank (the "Where answers stop" cell)
//   depth            — how many of the three layers answered each issue (0, 1, 2 or 3)
//   stats            — scopeStats (answered at any layer, averages, ops partition, open)
// Issues are newest first, each with its three layer answers and first-reply hours.
import {
  scopeStats, feedbackBreakdown, isReescalated, withPct, blank, validTime, r1, durationHours,
  groupRows, REPORT_ZONES,
} from './hubReport.mjs';

const byNewest = (a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')) || String(b.issue_id).localeCompare(String(a.issue_id));

function layersOf(r) {
  return [1, 2, 3].map((n) => {
    const text = String(r[`layer${n}_response`] ?? '').trim();
    const at = text && validTime(r[`layer${n}_response_time`]) ? r[`layer${n}_response_time`] : null;
    return { n, text, at, hours: at ? r1(durationHours(r.submitted_at, at)) : null };
  });
}

// One issue as the drill-down and the CSV show it.
export function issueOf(r) {
  const layers = layersOf(r);
  const answeredLayers = layers.filter((l) => l.text).length;
  const firstReply = answeredLayers && validTime(r.issue_response_datetime) ? r1(durationHours(r.submitted_at, r.issue_response_datetime)) : null;
  return {
    id: r.issue_id,
    raisedAt: r.submitted_at || null,
    consignment: r.consignment_id || '',
    merchant: r.merchant_name || '',
    kam: r.kam_name || '',
    priority: r.priority_scale || '',
    category: r.issue_category || '',
    subCategory: r.issue_sub_category || '',
    details: r.issue_details || '',
    issueStatus: r.issue_status || '',
    opsStatus: r.ops_status || '',
    feedback: r.kam_feedback_status || '',
    finalResponse: r.final_response || '',
    reescalated: isReescalated(r),
    layers,
    answeredLayers,
    firstReplyHours: firstReply,
  };
}

export function buildHubDetail({ rows = [], hub, hubInfo = [], range = null, now = new Date() }) {
  const meta = hubInfo.find((h) => h.hub_name === hub) || {};
  const total = rows.length;
  const answers = {};
  [1, 2, 3].forEach((n) => {
    const answered = rows.filter((r) => !blank(r[`layer${n}_response`])).length;
    answers[`layer${n}`] = { answered: withPct(answered, total), noAnswer: withPct(total - answered, total) };
  });
  const issues = [...rows].sort(byNewest).map(issueOf);
  const depth = [0, 1, 2, 3].map((layers) => ({ layers, ...withPct(issues.filter((i) => i.answeredLayers === layers).length, total) }));
  return {
    generatedAt: now.toISOString(),
    range,
    hub,
    zone: meta.zone || rows.find((r) => r.zone)?.zone || null,
    division: meta.division || rows.find((r) => r.division)?.division || null,
    regionalLead: meta.regional_lead || rows.find((r) => r.regional_lead)?.regional_lead || null,
    total,
    stats: scopeStats(rows),
    answers,
    depth,
    feedback: feedbackBreakdown(rows),
    reescalated: withPct(rows.filter(isReescalated).length, total),
    issues,
  };
}

// "2026-12-14 10:05" in Dhaka time (UTC+6, no DST): sortable and plain in Excel or Sheets.
export function dhakaStamp(v) {
  if (!validTime(v)) return '';
  return new Date(new Date(v).getTime() + 6 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const HUB_ISSUES_CSV_HEAD = [
  'Zone', 'Division', 'Regional lead', 'Hub', 'Issue ID', 'Raised (Dhaka)', 'Consignment ID', 'Merchant', 'KAM',
  'Priority', 'Category', 'Sub-category', 'Issue details', 'Issue status', 'Ops status', 'KAM feedback', 'Re-escalated',
  'Layers answered (of 3)', 'No answer at', 'First reply (h)',
  'Layer 1 answer (hub in-charge)', 'Layer 1 answered at (Dhaka)',
  'Layer 2 answer (cluster lead)', 'Layer 2 answered at (Dhaka)',
  'Layer 3 answer (regional lead)', 'Layer 3 answered at (Dhaka)',
  'Final response',
];

// Hub-wise issue list for Operations: one row per issue, grouped by hub (zones in report order,
// then hubs A–Z), newest issue first inside each hub. `zone` scopes hubs the same way as the
// report's zone chips (the hub's zone, from hub_master first); `hub` keeps a single hub.
// Starts with a byte-order mark so Excel opens Bangla text correctly.
export function buildHubIssuesCsv({ rows = [], hubInfo = [], zone = 'All Zones', hub = null }) {
  const zoneRank = (z) => { const i = REPORT_ZONES.indexOf(z); return i < 0 ? REPORT_ZONES.length : i; };
  const groups = groupRows(rows, hubInfo)
    .filter((g) => (!hub || g.hub === hub) && (!zone || zone === 'All Zones' || g.zone === zone))
    .sort((a, b) => zoneRank(a.zone) - zoneRank(b.zone) || a.hub.localeCompare(b.hub));
  const lines = [HUB_ISSUES_CSV_HEAD];
  let issues = 0;
  for (const g of groups) {
    for (const r of [...g.list].sort(byNewest)) {
      const i = issueOf(r);
      const missing = i.layers.filter((l) => !l.text).map((l) => `Layer ${l.n}`).join(', ');
      lines.push([
        g.zone || '', g.division || '', g.regionalLead || '', g.hub, i.id, dhakaStamp(i.raisedAt), i.consignment, i.merchant, i.kam,
        i.priority, i.category, i.subCategory, i.details, i.issueStatus, i.opsStatus, i.feedback || 'No feedback yet', i.reescalated ? 'Yes' : 'No',
        i.answeredLayers, missing || 'None', i.firstReplyHours ?? '',
        ...i.layers.flatMap((l) => [l.text, dhakaStamp(l.at)]),
        i.finalResponse,
      ]);
      issues += 1;
    }
  }
  return {
    csv: `﻿${lines.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`,
    hubs: groups.length,
    issues,
  };
}

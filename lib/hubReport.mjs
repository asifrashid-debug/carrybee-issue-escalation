// Pure hub performance report maths (Admin → Hub Report). No I/O; unit-tested in tests/hubReport.test.mjs.
//
// Buckets (never overlap, always sum to the scope total):
//   ops partition  — completed = ops_status 'Completed' · inProgress = 'In progress' ·
//                    pending = everything else ('Pending', 'Critical issue', blanks).
//   issue status   — closed = issue_status 'Closed' · open = everything else (Reopened counts as open).
// Response        — responded = answered at any layer: has issue_response_datetime (stamped by the
//                    first text in Layer 1, 2 or 3) AND at least one layer cell still holds text, so a
//                    reply typed and then deleted does not count; duration = submitted_at →
//                    issue_response_datetime in hours.
// Layer 1         — layer1 = the hub in-charge answered: layer1_response holds text; duration =
//                    submitted_at → layer1_response_time (cleared by the DB when the text is deleted).
// Feedback        — kam_feedback_status split, anything unknown lands in 'No feedback yet'.
// No response     — hub-wise count of blank layer1/2/3_response cells (an issue resolved at
//                    layer 1 counts as no response for layers 2 and 3).
// Re-escalated    — hub-wise count using the dashboard rule: times_issue_escalated > 0 OR
//                    a reference_issue_id (part of a re-escalation chain).
import { FEEDBACK_OUTCOMES, FEEDBACK_PENDING } from './feedback.js';

export const REPORT_ZONES = ['ISD', 'CTG', 'OSD'];
// Same qualification as the dashboard hub league: 5+ issues in range before a hub is ranked.
export const HUB_LEAGUE_MIN = 5;

export const r1 = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10) / 10);
const pct = (n, d) => (d ? r1((n / d) * 100) : null);
export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function durationHours(from, to) {
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / 3600e3;
}

export const withPct = (count, total) => ({ count, pct: pct(count, total) });
export const blank = (v) => !String(v ?? '').trim();
export const validTime = (v) => !!v && Number.isFinite(new Date(v).getTime());
const LAYER_KEYS = ['layer1_response', 'layer2_response', 'layer3_response'];

// Aggregates for one scope (a zone, the whole report, or one hub).
export function scopeStats(rows) {
  const total = rows.length;
  const respondedRows = rows.filter((r) => validTime(r.issue_response_datetime)
    && LAYER_KEYS.some((k) => !blank(r[k])));
  const respHours = respondedRows
    .map((r) => durationHours(r.submitted_at, r.issue_response_datetime))
    .filter((v) => v != null);
  const layer1Rows = rows.filter((r) => !blank(r.layer1_response));
  const layer1Hours = layer1Rows
    .filter((r) => validTime(r.layer1_response_time))
    .map((r) => durationHours(r.submitted_at, r.layer1_response_time))
    .filter((v) => v != null);
  const completed = rows.filter((r) => r.ops_status === 'Completed').length;
  const inProgress = rows.filter((r) => r.ops_status === 'In progress').length;
  const closed = rows.filter((r) => r.issue_status === 'Closed').length;
  return {
    total,
    responded: withPct(respondedRows.length, total),
    avgResponseHours: r1(mean(respHours)),
    layer1: withPct(layer1Rows.length, total),
    avgLayer1Hours: r1(mean(layer1Hours)),
    // pending takes the remainder so the three buckets always partition the scope.
    completed: withPct(completed, total),
    inProgress: withPct(inProgress, total),
    pending: withPct(total - completed - inProgress, total),
    open: withPct(total - closed, total),
    closed: withPct(closed, total),
  };
}

// kam_feedback_status split. Outcome rows keep the FEEDBACK_OUTCOMES order, then Pending,
// then a catch-all so the columns always add up to the scope total.
export function feedbackBreakdown(rows) {
  const labels = [...FEEDBACK_OUTCOMES, FEEDBACK_PENDING];
  const counts = new Map(labels.map((l) => [l, 0]));
  let other = 0;
  for (const r of rows) {
    const s = r.kam_feedback_status;
    if (counts.has(s)) counts.set(s, counts.get(s) + 1);
    else other += 1;
  }
  return [
    ...labels.map((label) => ({ label, ...withPct(counts.get(label), rows.length) })),
    { label: 'No feedback yet', ...withPct(other, rows.length) },
  ];
}

// One group per concern_hub (issues with no hub group under 'Unspecified'), enriched
// from hub_master when available. Shared by the scorecard and the hub-wise sections.
export function groupRows(rows, hubInfo = []) {
  const info = new Map(hubInfo.map((h) => [h.hub_name, h]));
  const groups = new Map();
  for (const r of rows) {
    const key = r.concern_hub || UNSPECIFIED_HUB;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([hub, list]) => {
    const meta = info.get(hub) || {};
    return {
      hub,
      zone: meta.zone || list.find((r) => r.zone)?.zone || null,
      division: meta.division || list.find((r) => r.division)?.division || null,
      regionalLead: meta.regional_lead || list.find((r) => r.regional_lead)?.regional_lead || null,
      list,
    };
  });
}

// One row per concern_hub (issues with no hub group under 'Unspecified').
export function hubRows(rows, hubInfo = []) {
  return groupRows(rows, hubInfo)
    .map(({ list, ...g }) => ({ ...g, ...scopeStats(list) }))
    .sort((a, b) => b.total - a.total || a.hub.localeCompare(b.hub));
}

// Hub-wise "no response" per layer: issues whose layer1/2/3_response cell is blank
// (null, empty or whitespace). Sorted by the layer-1 no-response count, then volume.
export function layerNoResponseRows(rows, hubInfo = []) {
  return groupRows(rows, hubInfo).map(({ list, ...g }) => ({
    ...g,
    total: list.length,
    layer1: withPct(list.filter((r) => blank(r.layer1_response)).length, list.length),
    layer2: withPct(list.filter((r) => blank(r.layer2_response)).length, list.length),
    layer3: withPct(list.filter((r) => blank(r.layer3_response)).length, list.length),
  })).sort((a, b) => b.layer1.count - a.layer1.count || b.total - a.total || a.hub.localeCompare(b.hub));
}

// Hub-wise re-escalated counts — same rule as the KAM analytics lifecycle block:
// times_issue_escalated > 0 OR a reference_issue_id. Sorted by count, then volume.
export function reescalatedRows(rows, hubInfo = []) {
  return groupRows(rows, hubInfo).map(({ list, ...g }) => ({
    ...g,
    total: list.length,
    reescalated: withPct(list.filter(isReescalated).length, list.length),
  })).sort((a, b) => b.reescalated.count - a.reescalated.count || b.total - a.total || a.hub.localeCompare(b.hub));
}

// Rank hubs by average first-response hours: fastest first (best), slowest first (worst).
// Only hubs with at least minVolume issues and a response are qualified, so a 1-issue hub
// cannot top the table. Same rule as the dashboard hub league.
export function rankHubs(hubs = [], { minVolume = HUB_LEAGUE_MIN } = {}) {
  const qualified = hubs.filter((h) => h.total >= minVolume && h.avgResponseHours != null);
  const byTotal = (a, b) => b.total - a.total || a.hub.localeCompare(b.hub);
  return {
    minVolume,
    qualified: qualified.length,
    top: [...qualified].sort((a, b) => a.avgResponseHours - b.avgResponseHours || byTotal(a, b)).slice(0, 10),
    bottom: [...qualified].sort((a, b) => b.avgResponseHours - a.avgResponseHours || byTotal(a, b)).slice(0, 10),
  };
}

// Hub ranking (Hub report → "Hub ranking" card and the scorecard's rank columns).
//   response — issues vs response: share of the hub's issues answered at any layer (responded).
//   complete — issues vs complete: share of the hub's issues with Ops status Completed (completed).
// Higher share ranks higher; a tie goes to the hub with more issues (the same share over more
// issues is the harder result), then A–Z. Hubs need minVolume issues to be ranked, so a hub with
// 1 issue answered cannot top the list. Ranks are within the list given (the zone chip's scope).
export const RANK_METRICS = Object.freeze({
  response: { key: 'responded', label: 'Issues vs response', short: 'Response', verb: 'answered' },
  complete: { key: 'completed', label: 'Issues vs complete', short: 'Complete', verb: 'completed' },
});

export function rankHubsBy(hubs = [], metric = 'response', { minVolume = HUB_LEAGUE_MIN } = {}) {
  const m = RANK_METRICS[metric];
  if (!m) throw new Error(`Unknown ranking metric: ${metric}`);
  const share = (h) => h[m.key]?.pct ?? 0;
  const qualified = hubs.filter((h) => h.total >= minVolume);
  const ranked = [...qualified]
    .sort((a, b) => share(b) - share(a) || b.total - a.total || a.hub.localeCompare(b.hub))
    .map((h, i) => ({ ...h, rank: i + 1, count: h[m.key]?.count ?? 0, rate: share(h), gap: h.total - (h[m.key]?.count ?? 0) }));
  return { metric, ...m, minVolume, qualified: ranked.length, unranked: hubs.length - ranked.length, ranked };
}

// hub name -> { response, complete, of } ranks for the scorecard (null rank: below minVolume).
export function hubRankIndex(hubs = [], opts = {}) {
  const response = rankHubsBy(hubs, 'response', opts);
  const complete = rankHubsBy(hubs, 'complete', opts);
  const index = new Map(hubs.map((h) => [h.hub, { response: null, complete: null, of: response.qualified }]));
  for (const h of response.ranked) index.get(h.hub).response = h.rank;
  for (const h of complete.ranked) index.get(h.hub).complete = h.rank;
  return index;
}

export function filterHubsByZone(hubs = [], zone) {
  return zone && zone !== 'All Zones' ? hubs.filter((h) => h.zone === zone) : hubs;
}

// Issues with no concern_hub group under this name (the drill-down route maps it back to null).
export const UNSPECIFIED_HUB = 'Unspecified';
// Dashboard re-escalation rule: times_issue_escalated > 0 OR a reference_issue_id.
export const isReescalated = (r) => (Number(r.times_issue_escalated) || 0) > 0 || !!r.reference_issue_id;

// The full report. `rows` must already be non-archived and inside the chosen date range;
// `range` is echoed back so the UI and CSV can label the window.
export function buildHubReport({ rows = [], hubInfo = [], range = null, now = new Date() }) {
  const zoneScopes = REPORT_ZONES.map((zone) => {
    const zr = rows.filter((r) => r.zone === zone);
    return { zone, ...scopeStats(zr), feedback: feedbackBreakdown(zr) };
  });
  return {
    generatedAt: now.toISOString(),
    range,
    total: rows.length,
    overall: { ...scopeStats(rows), feedback: feedbackBreakdown(rows) },
    zones: zoneScopes,
    hubs: hubRows(rows, hubInfo),
    layerNoResponse: layerNoResponseRows(rows, hubInfo),
    reescalated: reescalatedRows(rows, hubInfo),
  };
}

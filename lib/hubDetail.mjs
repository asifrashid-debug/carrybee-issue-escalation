// Server-only: one hub's drill-down for GET /api/admin/hub-report/hub (Hub report → click a hub).
// Kept out of lib/hubReport.mjs, which the report panel imports, so it never ships to the browser.
// `rows` are that hub's non-archived issues in the chosen range. Counts use the report's rules, so
// they match the row that was clicked:
//   answers.layerN   — answered = the layer cell holds text; noAnswer = blank (the "Where answers stop" cell)
//   depth            — how many of the three layers answered each issue (0, 1, 2 or 3)
//   stats            — scopeStats (answered at any layer, medians, ops partition, open)
// Issues are newest first, each with its three layer answers and first-reply hours.
import {
  scopeStats, feedbackBreakdown, isReescalated, withPct, blank, validTime, r1, durationHours,
} from './hubReport.mjs';
export function buildHubDetail({ rows = [], hub, hubInfo = [], range = null, now = new Date() }) {
  const meta = hubInfo.find((h) => h.hub_name === hub) || {};
  const total = rows.length;
  const answers = {};
  [1, 2, 3].forEach((n) => {
    const answered = rows.filter((r) => !blank(r[`layer${n}_response`])).length;
    answers[`layer${n}`] = { answered: withPct(answered, total), noAnswer: withPct(total - answered, total) };
  });
  const layersOf = (r) => [1, 2, 3].map((n) => {
    const text = String(r[`layer${n}_response`] ?? '').trim();
    const at = text && validTime(r[`layer${n}_response_time`]) ? r[`layer${n}_response_time`] : null;
    return { n, text, at, hours: at ? r1(durationHours(r.submitted_at, at)) : null };
  });
  const issues = [...rows]
    .sort((a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')) || String(b.issue_id).localeCompare(String(a.issue_id)))
    .map((r) => {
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
    });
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


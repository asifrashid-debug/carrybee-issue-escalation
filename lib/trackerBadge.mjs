// Tracker badge rules. Pure module: no imports, so the API route, the header and the tests share one rule.
//
// Who: an MX-channel escalation counts for a viewer when the viewer is named on it:
//   - the viewer raised it (email),
//   - the viewer is its CM owner (cm_owner_email), or
//   - the viewer's name (display name or KAM alias) is its KAM name (kam_name), for requester, team_lead and mx roles.
// What: it counts once a Layer 1, 2 or 3 response is present.
// Seen: per issue, per browser. Opening the issue in the Tracker records the fingerprint of its layer responses.
//       A later layer response changes the fingerprint, so the issue counts again.
// Separate from the Ops-KAM badge: its own rule and its own seen list.

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export const KAM_BADGE_ROLES = ['requester', 'team_lead', 'mx'];
export const MAX_TRACKER_SEEN = 200;

// Preserve the old PostgREST wildcard search: each normalized name word can be separated
// by arbitrary whitespace/data while still allowing the stored KAM name to contain prefixes/suffixes.
export function trackerNamePattern(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[\",()\\%_*]/g, ''));
  return `\"*${words.filter(Boolean).join('*')}*\"`;
}

export function capSeenMap(seenMap, limit = MAX_TRACKER_SEEN) {
  if (!seenMap || typeof seenMap !== 'object' || Array.isArray(seenMap)) return {};
  const entries = Object.entries(seenMap).filter(([, value]) => typeof value === 'string');
  const cap = Math.max(0, Number(limit) || 0);
  return cap ? Object.fromEntries(entries.slice(-cap)) : {};
}

// The three layer responses, trimmed, in order.
function layerTexts(esc) {
  return [esc?.layer1_response, esc?.layer2_response, esc?.layer3_response].map((v) => String(v ?? '').trim());
}

export function hasLayerResponse(esc) {
  return layerTexts(esc).some((t) => t.length > 0);
}

// Short, stable fingerprint of the layer responses (32-bit FNV-1a, hex). Stored in the browser instead of the text.
export function layerFingerprint(esc) {
  const s = layerTexts(esc).join('\u0001');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

// KAM names the viewer can be named by: display name and aliases, without the CM queue placeholder.
export function viewerKamNames(viewer) {
  return [viewer?.display_name, ...(viewer?.kam_aliases || [])].map(norm).filter((n) => n && n !== 'cm');
}

// True when the viewer is named on this MX-channel escalation (see the rules at the top).
export function isNamedToViewer(esc, viewer) {
  if (!esc || !viewer || esc.channel !== 'MX') return false;
  const me = norm(viewer.email);
  if (me && norm(esc.email) === me) return true;
  if (me && norm(esc.cm_owner_email) === me) return true;
  if (KAM_BADGE_ROLES.includes(viewer.role)) {
    const kam = norm(esc.kam_name);
    if (kam && viewerKamNames(viewer).includes(kam)) return true;
  }
  return false;
}

// Badge items for a viewer: named issues that have a layer response. Sorted by issue id.
export function trackerItems(escs, viewer) {
  const out = [];
  for (const e of escs || []) {
    if (!e?.issue_id || !isNamedToViewer(e, viewer) || !hasLayerResponse(e)) continue;
    out.push({ issue_id: String(e.issue_id), fingerprint: layerFingerprint(e) });
  }
  return out.sort((a, b) => (a.issue_id < b.issue_id ? -1 : a.issue_id > b.issue_id ? 1 : 0));
}

// Items the viewer has not opened at their current fingerprint.
export function unseenTrackerItems(items, seenMap) {
  return (items || []).filter((i) => (seenMap || {})[i.issue_id] !== i.fingerprint);
}

// Exact fallback for small DB candidate sets: wildcard SQL matching can be a superset of this rule.
export function exactUnseenTrackerCount(rows, viewer, seenMap) {
  return unseenTrackerItems(trackerItems(rows, viewer), seenMap).length;
}

// localStorage key per viewer (lower-cased email).
export function trackerSeenKey(viewerEmail) {
  return `cb-tracker-seen:${norm(viewerEmail)}`;
}

// Stored value: JSON object { issue_id: fingerprint }. Anything else reads as an empty map.
export function parseSeenMap(raw) {
  if (raw == null) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return capSeenMap(v);
  } catch (e) {
    return {};
  }
}

// The seen map after opening one issue.
export function withSeen(seenMap, issueId, fingerprint) {
  const next = { ...capSeenMap(seenMap) };
  const id = String(issueId);
  delete next[id]; // re-opening an issue makes this its newest seen entry
  next[id] = fingerprint;
  return capSeenMap(next);
}

// Database filter for badge rows. The route-level OR is TRACKER_ROUTE_OR in the API route;
// each viewer clause is paired with a layer that is non-null and not whitespace-only.
export function trackerBadgeFilter(clauses, routeOr) {
  const layers = ['layer1_response', 'layer2_response', 'layer3_response'];
  if (!clauses.length || !routeOr) return '';
  // Keep all route, viewer, and layer predicates in one PostgREST OR expression.
  // A second chained .or() can replace/interfere with the first filter.
  return clauses.flatMap((viewerClause) => layers.map((layer) =>
    `and(or(${routeOr}),${viewerClause},${layer}.not.is.null,${layer}.not.match."^[[:space:]]*$")`
  )).join(',');
}

// Compute unseen items from the database's total matching count and only the current rows
// for issue IDs already marked seen. Newly matching issues are counted by PostgREST; seen
// issues are subtracted only when their layer-response fingerprint is still unchanged.
export function unseenTrackerCount(totalCount, currentSeenItems, seenMap) {
  const currentSeen = (currentSeenItems || []).filter((item) => (seenMap || {})[item.issue_id] === item.fingerprint).length;
  return Math.max(0, Number(totalCount || 0) - currentSeen);
}

// API 2 (Inbound CRM, read-only): pure rules, no database. Used by app/api/crm/* and lib/crmRead.js.
// Contract: docs/CRM-API-2-Escalations-Read.md. Decisions (Dec 2026): D1 all issues (KAM and MX),
// D2 no drive_link, D3 no actor emails in history, D4 120 requests a minute, D5 one production key.
import { resolutionCheck } from './categorySla.js';
import { PRIORITY_BY_ISSUE_TYPE } from './priority.js';

export const CRM_LIMITS = Object.freeze({ pageDefault: 100, pageMax: 500, idsMax: 100, perMinute: 120, textMax: 254 });

// The escalations columns the CRM may read (spec section 6), selected explicitly so a new internal
// column can never leak. external_id and the sla_* fields are added per record, not selected.
export const CRM_COLUMNS = Object.freeze([
  // 6.1 identity and origin
  'issue_id', 'channel', 'email', 'submitted_at', 'week', 'duplicate_of', 'reference_issue_id', 'times_issue_escalated', 'reescalation_reason',
  // 6.2 merchant, parcel and location
  'merchant_name', 'consignment_id', 'kam_name', 'zone', 'concern_hub', 'division', 'regional_lead',
  // 6.3 issue
  'issue_category', 'issue_sub_category', 'issue_details', 'priority_scale',
  // 6.4 status
  'issue_status', 'ops_issue_status', 'ops_status', 'validation', 'ops_category', 'remarks', 'is_archived',
  // 6.5 hub responses and resolution
  'issue_pick_time', 'issue_response_datetime', 'layer1_response', 'layer2_response', 'layer3_response',
  'layer1_response_time', 'layer2_response_time', 'layer3_response_time', 'final_response', 'completed_at',
  // 6.6 KAM feedback
  'kam_feedback_status', 'feedback_due_at', 'feedback_given_at', 'feedback_justifications', 'feedback_escalated_at',
  // 6.7 business pick and CM queue
  'business_pick_time', 'cm_assigned', 'cm_owner_email', 'pick_due_at', 'pick_missed', 'pick_justifications', 'pick_escalated_at',
  // 6.8 routing and team escalation
  'route_hub', 'route_ir', 'route_central_sort', 'route_tnl', 'escalated_to', 'escalated_at', 'escalated_by',
  // 6.9 IR progress
  'ir_status', 'ir_assigned_member', 'ir_feedback', 'ir_lead_feedback', 'ir_kam_status', 'ir_picked_at', 'ir_resolved_at',
  'ir_resolve_sla_days', 'mail_subject', 'attachment_name',
  // 6.11 record timestamps
  'created_at', 'updated_at',
]);

// Never returned, whatever the select (spec 6.12). The tests check that none of these is in CRM_COLUMNS.
export const CRM_EXCLUDED = Object.freeze([
  'row_version', 'last_synced_at', 'sheet_spreadsheet_id', 'sheet_row_number', 'ir_sheet_row', 'central_sort_sheet_row',
  'tnl_sheet_row', 'route_sort_tnl', 'pick_justify_due_at', 'drive_link', 'actor_email', 'note',
]);

const ISSUE_ID_RE = /^[A-Za-z0-9-]{1,40}$/;
const EXTERNAL_ID_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DHAKA_OFFSET_MS = 6 * 3600e3;
const ENUMS = {
  channel: ['KAM', 'MX'],
  zone: ['ISD', 'OSD', 'CTG'],
  issue_status: ['Open', 'Reopened', 'Closed'],
};

export const isIssueId = (v) => ISSUE_ID_RE.test(String(v || ''));

function splitList(raw) {
  return String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function isoOrNull(v) {
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// A plain date (YYYY-MM-DD) is a whole Dhaka day; a timestamp is used as it is.
// Returns ISO strings: start of the day for a "from", start of the NEXT day for a "to" (exclusive).
export function dhakaDayBound(value, edge) {
  if (DATE_RE.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    const startUtc = Date.UTC(y, m - 1, d) - DHAKA_OFFSET_MS;
    if (Number.isNaN(startUtc) || new Date(startUtc + DHAKA_OFFSET_MS).getUTCDate() !== d) return null;
    return { iso: new Date(edge === 'to' ? startUtc + 864e5 : startUtc).toISOString(), exclusive: edge === 'to' };
  }
  const iso = isoOrNull(value);
  return iso ? { iso, exclusive: false } : null;
}

// Cursor = base64url of {u: updated_at as stored, i: issue_id}. Keyset paging on (updated_at, issue_id).
export function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ u: row.updated_at, i: row.issue_id }), 'utf8').toString('base64url');
}

export function decodeCursor(raw) {
  try {
    const obj = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'));
    if (!obj || typeof obj.u !== 'string' || typeof obj.i !== 'string') return null;
    if (Number.isNaN(Date.parse(obj.u)) || !isIssueId(obj.i)) return null;
    return { updated_at: obj.u, issue_id: obj.i };
  } catch {
    return null;
  }
}

// Reads and checks the list query (spec 4.1). Returns { ok, query } or { ok: false, errors }.
export function parseListQuery(searchParams) {
  const errors = [];
  const bad = (param, message) => errors.push({ param, message });
  const get = (k) => {
    const v = searchParams.get(k);
    return v == null ? '' : String(v).trim();
  };
  const q = { limit: CRM_LIMITS.pageDefault, includeArchived: true };

  const known = new Set(['updated_since', 'cursor', 'limit', 'issue_id', 'external_id', 'reporter_email', 'consignment_id',
    'channel', 'zone', 'issue_status', 'submitted_from', 'submitted_to', 'include_archived']);
  for (const k of searchParams.keys()) if (!known.has(k)) bad(k, 'Unknown parameter.');

  if (get('limit')) {
    const n = Number(get('limit'));
    if (!Number.isInteger(n) || n < 1 || n > CRM_LIMITS.pageMax) bad('limit', `Whole number from 1 to ${CRM_LIMITS.pageMax}.`);
    else q.limit = n;
  }
  if (get('updated_since')) {
    const iso = isoOrNull(get('updated_since'));
    if (!iso) bad('updated_since', 'ISO 8601 timestamp, for example 2026-12-09T06:00:00Z.');
    else q.updatedSince = iso;
  }
  if (get('cursor')) {
    const c = decodeCursor(get('cursor'));
    if (!c) bad('cursor', 'Not a cursor from this API. Use next_cursor exactly as it was returned.');
    else q.cursor = c;
  }
  if (get('issue_id')) {
    const ids = [...new Set(splitList(get('issue_id')))];
    if (ids.length > CRM_LIMITS.idsMax) bad('issue_id', `Up to ${CRM_LIMITS.idsMax} issue IDs.`);
    else if (ids.some((id) => !isIssueId(id))) bad('issue_id', 'Issue IDs use letters, digits and dashes only.');
    else q.issueIds = ids;
  }
  if (get('external_id')) {
    const ids = [...new Set(splitList(get('external_id')))];
    if (ids.length > CRM_LIMITS.idsMax) bad('external_id', `Up to ${CRM_LIMITS.idsMax} external IDs.`);
    else if (ids.some((id) => !EXTERNAL_ID_RE.test(id))) bad('external_id', 'External IDs use letters, digits and . _ : - only (up to 100 characters).');
    else q.externalIds = ids;
  }
  if (get('reporter_email')) {
    const v = get('reporter_email').toLowerCase();
    // '*' is a wildcard in PostgREST ilike, so it is refused rather than matched loosely.
    if (v.length > CRM_LIMITS.textMax || v.includes('*') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) bad('reporter_email', 'A valid email address.');
    else q.reporterEmail = v;
  }
  if (get('consignment_id')) {
    const v = get('consignment_id');
    if (!/^[A-Za-z0-9-]{1,40}$/.test(v)) bad('consignment_id', 'Letters, digits and dashes only.');
    else q.consignmentId = v;
  }
  for (const k of Object.keys(ENUMS)) {
    if (!get(k)) continue;
    const hit = ENUMS[k].find((e) => e.toLowerCase() === get(k).toLowerCase());
    if (!hit) bad(k, `One of: ${ENUMS[k].join(', ')}.`);
    else q[k] = hit;
  }
  for (const [param, edge] of [['submitted_from', 'from'], ['submitted_to', 'to']]) {
    if (!get(param)) continue;
    const b = dhakaDayBound(get(param), edge);
    if (!b) bad(param, 'A date (YYYY-MM-DD, a Dhaka day) or an ISO 8601 timestamp.');
    else q[edge === 'from' ? 'submittedFrom' : 'submittedTo'] = b;
  }
  if (q.submittedFrom && q.submittedTo && q.submittedFrom.iso > q.submittedTo.iso) bad('submitted_from', 'Must not be after submitted_to.');
  if (get('include_archived')) {
    const v = get('include_archived').toLowerCase();
    if (v !== 'true' && v !== 'false') bad('include_archived', 'true or false.');
    else q.includeArchived = v === 'true';
  }
  return errors.length ? { ok: false, errors } : { ok: true, query: q };
}

// Escapes % _ \ so an ilike match is exact (case-insensitive), never a pattern.
export const ilikeExact = (v) => String(v).replace(/[\\%_]/g, (c) => `\\${c}`);

// PostgREST or() value for the keyset condition (updated_at, issue_id) > cursor. Values are double-quoted
// because timestamps carry ':' '+' and '.'.
export function keysetFilter(cursor) {
  const u = `"${cursor.updated_at}"`;
  const i = `"${cursor.issue_id}"`;
  return `updated_at.gt.${u},and(updated_at.eq.${u},issue_id.gt.${i})`;
}

// One record as the CRM sees it: the allow-listed columns in spec order, external_id, and the SLA summary.
export function shapeRecord(row, { externalId = null, slaIndex, nowMs = Date.now() } = {}) {
  const out = {};
  for (const k of CRM_COLUMNS) {
    out[k] = row[k] === undefined ? null : row[k];
    if (k === 'issue_id') out.external_id = externalId;
  }
  out.is_archived = row.is_archived === true;
  let sla = null;
  if (row.submitted_at && !Number.isNaN(Date.parse(row.submitted_at))) sla = resolutionCheck(row, slaIndex, nowMs);
  out.sla_resolution_days = sla ? sla.days : null;
  out.sla_resolution_due_at = sla ? sla.dueAt : null;
  out.sla_resolution_breached = sla ? sla.breach : false;
  return out;
}

// audit_log rows -> history entries, oldest first, without actor_email (decision D3).
export function shapeHistory(rows = []) {
  return [...rows]
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : (a.id || 0) - (b.id || 0)))
    .map((r) => ({ at: r.created_at, field: r.field_name, old_value: r.old_value ?? null, new_value: r.new_value ?? null, source: r.source }));
}

// followups rows -> { level, kind, done_at }, without actor_email or note. Level 0 is the KAM follow-up.
export function shapeFollowups(rows = []) {
  return [...rows]
    .sort((a, b) => a.level - b.level)
    .map((r) => ({ level: r.level, kind: r.level === 0 ? 'KAM' : 'CM', done_at: r.done_at }));
}

// Reference lists (spec 8): every hub, and the active requester category pairs with their priority.
export function shapeReference(hubs = [], pairs = [], now = new Date()) {
  return {
    hubs: hubs.map((h) => ({ hub_name: h.hub_name, zone: h.zone ?? null, division: h.division ?? null }))
      .sort((a, b) => a.hub_name.localeCompare(b.hub_name)),
    category_pairs: pairs.filter((p) => p.is_active !== false)
      .map((p) => ({ category: p.category, sub_category: p.sub_category, priority: PRIORITY_BY_ISSUE_TYPE[p.issue_type] || null }))
      .sort((a, b) => a.category.localeCompare(b.category) || a.sub_category.localeCompare(b.sub_category)),
    generated_at: now.toISOString(),
  };
}

// Token bucket, one per server instance: perMinute requests, refilled smoothly. take() says whether a
// request may go ahead and, if not, how many seconds to wait. Vercel Firewall adds the hard limit.
export function createRateLimiter({ perMinute = CRM_LIMITS.perMinute, now = () => Date.now() } = {}) {
  let tokens = perMinute;
  let last = now();
  const rate = perMinute / 60000;
  return {
    take() {
      const t = now();
      tokens = Math.min(perMinute, tokens + (t - last) * rate);
      last = t;
      if (tokens >= 1) { tokens -= 1; return { ok: true, retryAfter: 0 }; }
      return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - tokens) / rate / 1000)) };
    },
  };
}

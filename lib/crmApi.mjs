// CRM read API: pure rules (no database). Used by app/api/crm/issues and documented in
// docs/CRM-API.md. The CRM gets read-only access to the escalations table: a curated field
// set (CRM_FIELDS below), archived rows excluded unless the caller asks, and three read
// patterns: paged list, incremental sync with updated_since, and single-issue lookup.
// Internal plumbing (sheet row numbers, route flags, mail/drive refs, sync metadata,
// justification counters) never leaves the tracker.
import { timingSafeEqual } from 'node:crypto';
import { createHash } from 'node:crypto';

// The curated field set, in response order. Values come straight from public.escalations;
// keys are the exact column names, so this object is also the Supabase select list.
export const CRM_FIELDS = Object.freeze({
  // Identity
  issue_id: 'Unique issue ID (F-prefixed), as shown on the tracker card.',
  consignment_id: 'Hive consignment ID, or null when the issue was raised without one.',
  merchant_name: 'Merchant name, or null when the issue was raised without one.',
  channel: 'Where the issue came from (for example KAM, MX, Hub).',
  email: 'Tracker account email of the person who raised the issue.',
  // Routing
  zone: 'Delivery zone (ISD, OSD, CTG).',
  concern_hub: 'Hub the issue is assigned to.',
  division: 'OSD division when known, else null.',
  regional_lead: 'Regional lead for the zone, when known.',
  kam_name: 'Key account manager for the merchant, when known.',
  // Classification
  issue_category: 'Issue category (from the Category Master).',
  issue_sub_category: 'Issue sub category (from the Category Master).',
  priority_scale: 'Regular, Urgent or Critical.',
  issue_details: 'Free-text description written when the issue was raised.',
  remarks: 'Optional closing/summary remark.',
  // Statuses
  issue_status: 'Open, Closed or Reopened.',
  kam_feedback_status: 'KAM feedback state (Pending, Resolved, Not Resolved, ...).',
  ops_issue_status: 'Ops issue state (Pending, In progress, Completed, Critical).',
  ops_status: 'Overall ops status of the issue.',
  ops_category: 'Ops-side classification, when set.',
  // Timestamps (ISO 8601, UTC)
  submitted_at: 'When the issue was raised.',
  issue_pick_time: 'When a responder first picked it, or null.',
  issue_response_datetime: 'First hub response, or null.',
  feedback_given_at: 'When KAM feedback was given, or null.',
  completed_at: 'When the issue was completed, or null.',
  created_at: 'Row creation time.',
  updated_at: 'Row last-change time. Use with updated_since for incremental sync.',
  // Responses
  layer1_response: 'First-layer response text, or null.',
  layer2_response: 'Second-layer response text, or null.',
  layer3_response: 'Third-layer response text, or null.',
  final_response: 'Final response text, or null.',
  // Escalation
  escalated_to: 'Where the issue was escalated to, when it was.',
  times_issue_escalated: 'How many times the issue was escalated (0 = never).',
});

const FIELD_LIST = Object.keys(CRM_FIELDS);

export const CRM_LIMITS = Object.freeze({
  defaultLimit: 100,
  maxLimit: 200,
  idLength: 80,
});

const ISO_RE = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?([Zz]|[+-]\d{2}:?\d{2})?$/;
// issue_id and consignment_id values: letters, digits and dashes (what the tracker stores).
const ID_RE = /^[A-Za-z0-9-]{4,80}$/;

const KNOWN_PARAMS = ['issue_id', 'consignment_id', 'updated_since', 'limit', 'cursor', 'include_archived'];

function bad(message, field) {
  return { field: field || null, message };
}

// Parses and validates the query string of GET /api/crm/issues. Returns
//   { ok: true, query }  with one of these modes:
//     { mode: 'single', field: 'issue_id'|'consignment_id', value, include_archived }
//     { mode: 'list', since: string|null, cursor: {updated_at, issue_id}|null, limit, include_archived }
//   or { ok: false, errors: [...] } (HTTP 400).
export function parseCrmQuery(searchParams) {
  const errors = [];
  const sp = searchParams || new URLSearchParams();
  const seen = new Set();
  for (const key of sp.keys()) {
    if (!KNOWN_PARAMS.includes(key)) errors.push(bad(`Unknown parameter "${key}". Allowed: ${KNOWN_PARAMS.join(', ')}.`, key));
    if (seen.has(key)) errors.push(bad(`Parameter "${key}" given more than once.`, key));
    seen.add(key);
  }
  if (errors.length) return { ok: false, errors };

  const include_archived = sp.get('include_archived');
  let archived = false;
  if (include_archived !== null) {
    const v = include_archived.trim().toLowerCase();
    if (v === 'true' || v === '1') archived = true;
    else if (v === 'false' || v === '0' || v === '') archived = false;
    else errors.push(bad('include_archived must be true or false.', 'include_archived'));
  }

  const issue_id = (sp.get('issue_id') || '').trim();
  const consignment_id = (sp.get('consignment_id') || '').trim();
  if (issue_id && consignment_id) errors.push(bad('Use issue_id or consignment_id, not both.', 'issue_id'));
  for (const [field, value] of [['issue_id', issue_id], ['consignment_id', consignment_id]]) {
    if (value && (value.length > CRM_LIMITS.idLength || !ID_RE.test(value))) {
      errors.push(bad(`${field} must be 4 to ${CRM_LIMITS.idLength} letters, digits or dashes.`, field));
    }
  }
  if (errors.length) return { ok: false, errors };

  if (issue_id || consignment_id) {
    return { ok: true, query: { mode: 'single', field: issue_id ? 'issue_id' : 'consignment_id', value: issue_id || consignment_id, include_archived: archived } };
  }

  // Incremental sync: updated_since (ISO datetime, inclusive lower bound).
  let since = null;
  const rawSince = (sp.get('updated_since') || '').trim();
  if (rawSince) {
    let candidate = rawSince;
    if (!ISO_RE.test(candidate)) {
      // A raw "+" in a URL query is read as a space, so "2026-12-01T06:00:00+06:00" sent
      // unencoded arrives as "...00 06:00". Only this shape is repaired back to "+".
      candidate = candidate.replace(/ (\d{2}):?(\d{2})$/, '+$1:$2');
    }
    if (!ISO_RE.test(candidate) || Number.isNaN(Date.parse(candidate.replace(' ', 'T')))) {
      errors.push(bad('updated_since must be an ISO 8601 datetime, for example 2026-12-01T00:00:00Z.', 'updated_since'));
    } else {
      // No timezone marker: read it as UTC, not the server's local time, so the API behaves
      // the same wherever it runs.
      const hasTz = /([Zz]|[+-]\d{2}:?\d{2})$/.test(candidate);
      const iso = candidate.replace(' ', 'T') + (hasTz ? '' : 'Z');
      since = new Date(Date.parse(iso)).toISOString();
    }
  }

  // Page size.
  let limit = CRM_LIMITS.defaultLimit;
  const rawLimit = (sp.get('limit') || '').trim();
  if (rawLimit) {
    if (!/^\d+$/.test(rawLimit)) errors.push(bad('limit must be a whole number.', 'limit'));
    else {
      limit = Number(rawLimit);
      if (limit < 1) errors.push(bad('limit must be at least 1.', 'limit'));
      else if (limit > CRM_LIMITS.maxLimit) limit = CRM_LIMITS.maxLimit; // clamp, do not error
    }
  }

  // Keyset cursor: opaque, base64url of "updated_at|issue_id" from the previous page.
  let cursor = null;
  const rawCursor = (sp.get('cursor') || '').trim();
  if (rawCursor) {
    const decoded = decodeCursor(rawCursor);
    if (!decoded) errors.push(bad('cursor is not valid. Use next_cursor from the previous response.', 'cursor'));
    else cursor = decoded;
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, query: { mode: 'list', since, cursor, limit, include_archived: archived } };
}

// --- Cursor ----------------------------------------------------------------

export function encodeCursor(updated_at, issue_id) {
  return Buffer.from(`${updated_at}|${issue_id}`, 'utf8').toString('base64url');
}

export function decodeCursor(text) {
  try {
    const raw = Buffer.from(String(text), 'base64url').toString('utf8');
    const at = raw.lastIndexOf('|');
    if (at <= 0) return null;
    const updated_at = raw.slice(0, at);
    const issue_id = raw.slice(at + 1);
    if (!ISO_RE.test(updated_at) || !issue_id || !ID_RE.test(issue_id)) return null;
    return { updated_at: new Date(Date.parse(updated_at.replace(' ', 'T'))).toISOString(), issue_id };
  } catch {
    return null;
  }
}

// PostgREST keyset predicate: rows strictly after the cursor in (updated_at, issue_id) order.
export function keysetOrFilter(cursor) {
  const t = cursor.updated_at;
  const id = cursor.issue_id;
  return `or=(updated_at.gt.${t},and(updated_at.eq.${t},issue_id.gt.${id}))`;
}

// --- Shaping ---------------------------------------------------------------

// Picks the CRM fields, in response order, dropping everything else (internal columns never leave).
export function shapeIssue(row) {
  const out = {};
  for (const f of FIELD_LIST) out[f] = row && row[f] !== undefined ? row[f] : null;
  return out;
}

export const crmFieldList = () => FIELD_LIST.join(',');

// --- Auth (same rules as the MX API) ---------------------------------------

export function crmBearerToken(header) {
  const m = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
  return m ? m[1].trim() : '';
}

export function crmApiKeyOk(given, expected) {
  if (!expected || !given) return false;
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

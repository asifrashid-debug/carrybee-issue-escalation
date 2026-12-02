import { opsSlaCells } from './opsSla.mjs';

// Division sheets (OSD sub-sheets, one per division): pure row logic. No network calls.
// lib/divisionSync.js does the I/O.
//
// Active tab: 39 columns A to AM, same layout as the live OSD Active tab.
//   A:T  DB-owned fields (Issue ID .. Final Response)
//   U    Response Within: calculated in Postgres and mirrored by the response-within cron.
//   V:AF DB-owned fields (ISSUE STATUS .. Completed At)
//   AG:AI derived SLA cells; AJ Import Batch is import-owned; AK:AM mirror DB response timestamps.
//
// Division routing: an OSD issue belongs to a division when its concern_hub is an active OSD hub in that division (hub_master).
// Column Z (Division) is set from the routing, not from escalations.division (mostly empty for OSD).

export const DIVISIONS = ['Sylhet', 'Rangpur', 'Rajshahi', 'Mymensingh', 'Khulna', 'Meghna', 'Barishal', 'Dhaka'];

// Non-secret fallback for the one division sheet missing from some Worker deployments.
// A configured SHEET_OSD_<DIVISION> always takes precedence.
const DIVISION_SHEET_FALLBACKS = {
  Mymensingh: '1p9FDmhRcftofl6b7ReprJsM2Qbq_7U2UvCyKtKCLMc8',
};

export const ACTIVE_HEADERS = ['Issue ID', 'Timestamp', 'Email Address', 'Consignment ID', 'Merchant Name', 'Channel', 'Zone', 'Concern Hub', 'Issue Status', 'Issue Category', 'Issue Sub Category', 'Issue Details', 'KAM Name', 'Week', 'Priority Scale', 'KAM Feedback Status', 'Layer 1 Response (HUB Incharge)', 'Layer 2 Response (Cluster Lead)', 'Layer 3 Response (Regional Lead)', 'Final Response', 'Response Within', 'ISSUE STATUS', 'Remarks', 'Regional Lead', 'Issue Response Date & Time', 'Division', 'Ops Status', 'Validation', 'Issue Category (Ops Type)', 'Row Version', 'Last Synced At', 'Completed At', 'Issue Pick', 'Issue Resolution', 'Overall Validation', 'Import Batch', 'Layer 1 Response Time', 'Layer 2 Response Time', 'Layer 3 Response Time'];

export const ACTIVE_WIDTH = 39;
export const U_INDEX = 20;                 // Response Within (DB-calculated mirror)
export const WRITE_RANGES = [              // 0-based inclusive index spans the app writes
  { from: 0, to: 19, a1: 'A', b1: 'T' },
  { from: 21, to: 31, a1: 'V', b1: 'AF' },
  { from: 36, to: 38, a1: 'AK', b1: 'AM' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ISO timestamp -> 'dd-Mon-yyyy hh:mm AM' in Asia/Dhaka (UTC+6, no DST). Empty for null.
export function fmtDhaka(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const t = new Date(d.getTime() + 6 * 3600e3);
  const dd = String(t.getUTCDate()).padStart(2, '0');
  let h = t.getUTCHours();
  const mm = String(t.getUTCMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${dd}-${MONTHS[t.getUTCMonth()]}-${t.getUTCFullYear()} ${String(h).padStart(2, '0')}:${mm} ${ampm}`;
}

const s = (v) => (v === null || v === undefined ? '' : String(v));

// The division sheets enforce dropdowns on some columns, and Sheets rejects a write that is not on the
// list. The DB does not always use the same vocabulary, so values are mapped onto the sheet's set:
//   ops_issue_status: DB 'New' -> sheet 'Raised'. ops_issues.issue_status already says 'Raised', so the
//                     DB's escalations.ops_issue_status is the odd one out.
//   ops_status:        DB 'In progress' -> sheet 'In Progress' (casing only).
// An unrecognised value is written through unchanged rather than dropped or guessed at, so a new DB
// value surfaces as a validation error instead of silently disappearing.
const SHEET_VALUE_MAP = {
  ops_issue_status: { New: 'Raised' },
  issue_status: { New: 'Raised' },        // ops_issues.issue_status, the Ops Issues tab
  ops_status: { 'In progress': 'In Progress' },
};

// DB value -> the value to write to the sheet, for a mapped field. Other fields pass through as text.
export function sheetValue(field, value) {
  const text = value === null || value === undefined ? '' : String(value);
  const map = SHEET_VALUE_MAP[field];
  if (!map) return text;
  return map[text] !== undefined ? map[text] : text;
}

// One escalation -> 39 cells. U is filled by the DB response-within mirror and AJ is
// import-owned, so both are returned as '' here and WRITE_RANGES skips them.
export function activeCells(e, division, nowIso = new Date().toISOString()) {
  const c = new Array(ACTIVE_WIDTH).fill('');
  c[0] = s(e.issue_id);
  c[1] = fmtDhaka(e.submitted_at);
  c[2] = s(e.email);
  c[3] = s(e.consignment_id);
  c[4] = s(e.merchant_name);
  c[5] = s(e.channel);
  c[6] = s(e.zone);
  c[7] = s(e.concern_hub);
  c[8] = s(e.issue_status);
  c[9] = s(e.issue_category);
  c[10] = s(e.issue_sub_category);
  c[11] = s(e.issue_details);
  c[12] = s(e.kam_name);
  c[13] = s(e.week);
  c[14] = s(e.priority_scale);
  c[15] = s(e.kam_feedback_status);
  c[16] = s(e.layer1_response);
  c[17] = s(e.layer2_response);
  c[18] = s(e.layer3_response);
  c[19] = s(e.final_response);
  // c[20] = Response Within (U): DB-calculated by the response-within mirror.
  c[21] = sheetValue('ops_issue_status', e.ops_issue_status);
  c[22] = s(e.remarks);
  c[23] = s(e.regional_lead);
  c[24] = fmtDhaka(e.issue_response_datetime);
  c[25] = s(division);
  c[26] = sheetValue('ops_status', e.ops_status);
  c[27] = s(e.validation);
  c[28] = s(e.ops_category);
  c[29] = String(e.row_version || 1);
  c[30] = fmtDhaka(e.last_synced_at || nowIso);
  c[31] = fmtDhaka(e.completed_at);
  c[36] = fmtDhaka(e.layer1_response_time);
  c[37] = fmtDhaka(e.layer2_response_time);
  c[38] = fmtDhaka(e.layer3_response_time);
  return c;
}

// Write ranges for one Active row. U (DB mirror), AG:AJ (derived/import) are never in a range.
export function activeWrites(rowNumber, cells) {
  return WRITE_RANGES.map((w) => ({
    range: `Active!${w.a1}${rowNumber}:${w.b1}${rowNumber}`,
    values: [cells.slice(w.from, w.to + 1)],
  }));
}

// Ops Issues tab, columns A to L (raise time to KAM feedback), from one ops_issues row.
// N:P are calculated separately from the DB lifecycle record; M is Team Lead Feedback.
export const OPS_WRITE_HEADERS = ['Issue ID', 'Issue Raise Time', 'Consignment ID', 'Merchant Name', 'Issue Category', 'Issue Sub Category', 'HUB Feedback', 'HUB Name', 'KAM Name', 'Issue Status', 'Validation', 'KAM Feedback'];
export function opsCells(o) {
  return [
    s(o.issue_id), fmtDhaka(o.raised_at), s(o.consignment_id), s(o.merchant_name),
    s(o.issue_category), s(o.issue_sub_category), s(o.hub_feedback), s(o.hub_name),
    s(o.kam_name), sheetValue('issue_status', o.issue_status), s(o.validation), s(o.kam_feedback),
  ];
}

// Full A:P projection for a division Ops Issues append. M carries Team Lead
// Feedback and N:P are static values calculated from the DB record. Q:R are
// deliberately omitted: division sheets no longer depend on helper timestamps.
export function opsProjectionCells(o, now = new Date()) {
  return [...opsCells(o), s(o?.team_lead_feedback), ...opsSlaCells(o, now)];
}

// Q:R helper timestamps remain available for the OSD master mirror only.
export function opsHelperCells(o) {
  return [fmtDhaka(o?.picked_at), fmtDhaka(o?.closed_at)];
}

// Sheet rows for division issues: keep only issues not yet on the tab.
// Existing rows are never overwritten here, because division responses are typed on the sheet and are not written back to the DB yet.
// colA: Active!A:A values (row 1 is the header). Returns [{ issue_id, row }] with contiguous rows after the last filled row.
export function planNewRows(colA, issueIds) {
  const cell = (r) => (r && r[0] !== undefined && r[0] !== null ? String(r[0]).trim() : '');
  const existing = new Set();
  let last = 1;
  for (let i = 1; i < colA.length; i++) {
    const id = cell(colA[i]);
    if (id) { existing.add(id); last = i + 1; }
  }
  let next = last + 1;
  const seen = new Set();
  const plan = [];
  for (const id of issueIds) {
    if (!id || seen.has(id) || existing.has(id)) continue;
    seen.add(id);
    plan.push({ issue_id: id, row: next++ });
  }
  return plan;
}

// Division hub list -> Set of hub names, from hub_master rows (zone OSD, is_active, division).
export function hubsForDivision(hubRows, division) {
  return new Set((hubRows || [])
    .filter((h) => h.zone === 'OSD' && h.is_active !== false && h.division === division && h.hub_name)
    .map((h) => h.hub_name));
}

// Env var holding a division's sheet ID. Example: SHEET_OSD_SYLHET.
export function divisionSheetEnv(division) {
  return `SHEET_OSD_${String(division).toUpperCase()}`;
}

// Resolve a division sheet from runtime env, with a non-secret fallback where needed.
export function divisionSheetId(division, env = process.env) {
  const configured = env?.[divisionSheetEnv(division)];
  const value = configured === null || configured === undefined ? '' : String(configured).trim();
  return value || DIVISION_SHEET_FALLBACKS[division] || '';
}

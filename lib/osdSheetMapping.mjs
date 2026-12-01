const ACTIVE_FIELDS = new Map([
  ['Issue ID', 'issue_id'], ['Timestamp', 'submitted_at'], ['Email Address', 'email'],
  ['Consignment ID', 'consignment_id'], ['Merchant Name', 'merchant_name'], ['Channel', 'channel'],
  ['Zone', 'zone'], ['Concern Hub', 'concern_hub'], ['Issue Status', 'issue_status'],
  ['Issue Category', 'issue_category'], ['Issue Sub Category', 'issue_sub_category'],
  ['Issue Details', 'issue_details'], ['KAM Name', 'kam_name'], ['Week', 'week'],
  ['Priority Scale', 'priority_scale'], ['KAM Feedback Status', 'kam_feedback_status'],
  ['Layer 1 Response (HUB Incharge)', 'layer1_response'],
  ['Layer 2 Response (Cluster Lead)', 'layer2_response'],
  ['Layer 3 Response (Regional Lead)', 'layer3_response'], ['Final Response', 'final_response'],
  ['Response Within', 'response_within'], ['ISSUE STATUS', 'ops_issue_status'],
  ['Remarks', 'remarks'], ['Regional Lead', 'regional_lead'],
  ['Issue Response Date & Time', 'issue_response_datetime'], ['Division', 'division'],
  ['Ops Status', 'ops_status'], ['Validation', 'validation'],
  ['Issue Category (Ops Type)', 'ops_category'], ['Row Version', 'row_version'],
  ['Last Synced At', 'last_synced_at'], ['Completed At', 'completed_at'],
  ['Issue Pick', 'issue_pick_sla'], ['Issue Resolution', 'issue_resolution_sla'],
  ['Overall Validation', 'overall_validation'], ['Import Batch', 'import_batch'],
  ['Layer 1 Response Time', 'layer1_response_time'],
  ['Layer 2 Response Time', 'layer2_response_time'],
  ['Layer 3 Response Time', 'layer3_response_time'],
]);

const OPS_FIELDS = new Map([
  ['Issue ID', 'issue_id'], ['Issue Raise Time', 'raised_at'],
  ['Consignment ID', 'consignment_id'], ['Merchant Name', 'merchant_name'],
  ['Issue Category', 'issue_category'], ['Issue Sub Category', 'issue_sub_category'],
  ['HUB Feedback', 'hub_feedback'], ['HUB Name', 'hub_name'], ['KAM Name', 'kam_name'],
  ['Issue Status', 'issue_status'], ['Validation', 'validation'], ['KAM Feedback', 'kam_feedback'],
  ['Team Lead Feedback', 'team_lead_feedback'], ['Response Within', 'response_within'],
  ['Issue Pick SLA', 'issue_pick_sla'], ['Issue Resolution SLA', 'issue_resolution_sla'],
  ['Pick Done At (helper)', 'picked_at'], ['Resolved At (helper)', 'resolved_at'],
]);

const DATE_FIELDS = new Set([
  'submitted_at', 'last_synced_at', 'completed_at', 'issue_response_datetime',
  'layer1_response_time', 'layer2_response_time', 'layer3_response_time',
  'raised_at', 'picked_at', 'resolved_at',
]);
const MONTHS = new Map('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').map((m, i) => [m.toLowerCase(), i]));

export function parseSheetDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const match = text.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM))?$/i);
  if (match) {
    const [, d, month, y, h = '0', minute = '0', second = '0', meridiem = 'AM'] = match;
    const m = MONTHS.get(month.toLowerCase());
    if (m == null) return null;
    let hour = Number(h) % 12;
    if (meridiem.toUpperCase() === 'PM') hour += 12;
    // The source workbook is set to Asia/Dhaka (UTC+06:00).
    const utc = Date.UTC(Number(y), m, Number(d), hour - 6, Number(minute), Number(second));
    return Number.isFinite(utc) ? new Date(utc).toISOString() : null;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function mapFields(headers, values, fields, meta, now) {
  const byHeader = new Map(headers.map((header, i) => [String(header ?? '').trim(), values[i] ?? '']));
  const out = {};
  for (const [header, field] of fields) {
    if (!byHeader.has(header)) continue;
    const value = String(byHeader.get(header) ?? '').trim();
    if (DATE_FIELDS.has(field)) out[field] = parseSheetDate(value);
    else if (field === 'row_version') out[field] = value && Number.isFinite(Number(value)) ? Number(value) : null;
    else out[field] = value || null;
  }
  if (!out.issue_id) return null;
  out.source_spreadsheet_id = meta.spreadsheet_id;
  out.source_sheet_id = meta.sheet_id;
  out.source_row_number = meta.row_number;
  out.raw_headers = headers;
  out.raw_values = values;
  out.last_received_at = now;
  out.is_deleted = false;
  return out;
}

export function mapActiveRow(headers, values, meta, now = new Date().toISOString()) {
  return mapFields(headers, values, ACTIVE_FIELDS, meta, now);
}

export function mapOpsIssueRow(headers, values, meta, now = new Date().toISOString()) {
  return mapFields(headers, values, OPS_FIELDS, meta, now);
}

export function mapOperationalRow(sheetTitle, headers, values, meta, now = new Date().toISOString()) {
  if (sheetTitle === 'Active') return mapActiveRow(headers, values, meta, now);
  if (sheetTitle === 'Ops Issues') return mapOpsIssueRow(headers, values, meta, now);
  return null;
}

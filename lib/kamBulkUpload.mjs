// KAM form bulk upload (team leads): the CSV format, the sample and reference files, parsing, and the
// row checks the browser runs before anything is sent. Pure: no network or database.
// The server checks every row again with the single-issue rules (lib/escalationCreate.js), so these
// checks only catch mistakes early; they never decide on their own.
//
// One CSV row = one KAM issue, exactly as if it were typed into the KAM form:
//   Consignment ID      required (Pickup Request: a Consignment ID, a Merchant, or both)
//   Concern Hub         the hub name exactly as in Hub Master
//   Issue Category      with Issue Sub Category, a pair from the category list
//   Issue Sub Category
//   Issue Details       20+ characters
//   Merchant            Pickup Request only (business ID or name); ignored for other categories
//   Send to HUB / IR / Central Sort / TNL   Yes or No. Only used when the sub category lets you choose
//                       (Tech, Accounts, KAM); otherwise the sub category sets where the issue goes.
//   Mail Subject        optional, for issues sent to IR
// KAM, zone, priority and SLA are filled by the tracker, as on the form.

import { routesForCategory, kamParcelError, kamTakesMerchant, lockedBox } from './categoryRouting.mjs';
import { routeError } from './irEscalation.mjs';
import { consignmentHubError } from './reescalationIdentity.mjs';
import { isValidParcelId } from './hubLookup.mjs';

// Who sees the bulk upload: team leads (and admin), the same group as the tracker's bulk resolve.
export const KAM_BULK_ROLES = ['team_lead', 'admin'];
export const canBulkUpload = (role) => KAM_BULK_ROLES.includes(role);

export const KAM_BULK_MAX_ROWS = 500;  // per file
export const KAM_BULK_BATCH = 25;      // rows per request to the server
export const DETAILS_MIN = 20;

// [key, header, required]
export const KAM_BULK_COLUMNS = Object.freeze([
  ['consignment_id', 'Consignment ID', true],
  ['concern_hub', 'Concern Hub', true],
  ['issue_category', 'Issue Category', true],
  ['issue_sub_category', 'Issue Sub Category', true],
  ['issue_details', 'Issue Details', true],
  ['merchant_name', 'Merchant', false],
  ['route_hub', 'Send to HUB', false],
  ['route_ir', 'Send to IR', false],
  ['route_central_sort', 'Send to Central Sort', false],
  ['route_tnl', 'Send to TNL', false],
  ['mail_subject', 'Mail Subject', false],
]);
const ROUTE_KEYS = ['route_hub', 'route_ir', 'route_central_sort', 'route_tnl'];
export const KAM_BULK_HEADERS = KAM_BULK_COLUMNS.map((c) => c[1]);

const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const headerKey = (v) => norm(v).toLowerCase().replace(/^﻿/, '');
const YES = new Set(['yes', 'y', 'true', '1', 'x', '✓']);
export const isYes = (v) => YES.has(norm(v).toLowerCase());

export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

// RFC-4180 CSV: quoted fields, doubled quotes, embedded commas and newlines, CRLF or LF. Blank lines dropped.
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

const requesterPairs = (categories = []) => categories.filter((c) => (c.side ?? 'requester') === 'requester' && c.is_active !== false);

// Sample file: the headers and two example rows built from the live lists, so the examples are valid as they are.
export function sampleCsv({ hubs = [], categories = [] } = {}) {
  const hub = hubs.find((h) => h.is_active !== false)?.hub_name || 'Hub name from Hub Master';
  const pairs = requesterPairs(categories);
  const locked = pairs.find((p) => lockedBox(p.routing_sheet) && !kamTakesMerchant(p.category)) || pairs[0];
  const choose = pairs.find((p) => !lockedBox(p.routing_sheet));
  const rows = [KAM_BULK_HEADERS];
  rows.push([
    'CB1234567890', hub, locked?.category || 'Issue category', locked?.sub_category || 'Issue sub category',
    'Customer says the parcel was not delivered; please check with the rider and update.', '', '', '', '', '', '',
  ]);
  if (choose) {
    rows.push([
      'CB1234567891', hub, choose.category, choose.sub_category,
      'Merchant asks for an update on this parcel; sub category lets you choose where it goes.', '', 'Yes', 'No', 'No', 'No', '',
    ]);
  }
  return toCsv(rows);
}

// Reference file: every valid Concern Hub and every category pair, with where each sub category sends the issue.
export function referenceCsv({ hubs = [], categories = [] } = {}) {
  const rows = [['Valid Concern Hub values (copy exactly)'], ['Concern Hub', 'Zone', 'Division']];
  for (const h of hubs.filter((x) => x.is_active !== false)) rows.push([h.hub_name, h.zone || '', h.division || '']);
  rows.push([], ['Valid category pairs'], ['Issue Category', 'Issue Sub Category', 'Where it goes', 'Merchant column']);
  for (const p of requesterPairs(categories)) {
    const box = lockedBox(p.routing_sheet);
    const where = box ? `Set by sub category: ${{ hub: 'HUB', ir: 'IR', central_sort: 'Central Sort', tnl: 'TNL' }[box]}` : 'You choose: fill the Send to columns (at least one Yes)';
    rows.push([p.category, p.sub_category, where, kamTakesMerchant(p.category) ? 'Used (Consignment ID or Merchant)' : 'Ignored']);
  }
  return toCsv(rows);
}

// File text -> { error } or { rows: [{ line, body }] }. line is the spreadsheet row number (header = 1).
// body is the same JSON the KAM form sends to POST /api/escalations.
export function readUpload(text) {
  const table = parseCsv(text);
  if (table.length === 0) return { error: 'The file is empty.' };
  const header = table[0].map(headerKey);
  const idx = {};
  for (const [key, label] of KAM_BULK_COLUMNS) idx[key] = header.indexOf(label.toLowerCase());
  const missing = KAM_BULK_COLUMNS.filter(([key, , req]) => req && idx[key] < 0).map((c) => c[1]);
  if (missing.length) return { error: `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Download the sample CSV and keep its header row.` };
  const data = table.slice(1);
  if (data.length === 0) return { error: 'The file has the header row but no issues.' };
  if (data.length > KAM_BULK_MAX_ROWS) return { error: `The file has ${data.length} issues. Upload up to ${KAM_BULK_MAX_ROWS} at a time.` };
  const rows = data.map((cells, i) => {
    const get = (key) => (idx[key] >= 0 ? norm(cells[idx[key]]) : '');
    const body = {
      channel: 'KAM',
      consignment_id: get('consignment_id').toUpperCase(),
      concern_hub: get('concern_hub'),
      issue_category: get('issue_category'),
      issue_sub_category: get('issue_sub_category'),
      issue_details: idx.issue_details >= 0 ? String(cells[idx.issue_details] ?? '').trim() : '',
    };
    if (kamTakesMerchant(body.issue_category)) body.merchant_name = get('merchant_name');
    for (const k of ROUTE_KEYS) body[k] = isYes(get(k));
    const subject = get('mail_subject');
    if (subject) body.mail_subject = subject;
    return { line: i + 2, body };
  });
  return { rows };
}

// Problems with one row against the live lists, in plain words (empty = ready).
// Hub and category names are matched exactly as stored, after trimming (case-insensitive matches are fixed up).
export function checkRow(body, { hubs = [], categories = [] } = {}) {
  const errors = [];
  const hub = hubs.find((h) => h.hub_name === body.concern_hub)
    || hubs.find((h) => norm(h.hub_name).toLowerCase() === norm(body.concern_hub).toLowerCase());
  if (!body.concern_hub) errors.push('Concern Hub is empty.');
  else if (!hub) errors.push(`"${body.concern_hub}" is not in Hub Master.`);
  else body.concern_hub = hub.hub_name;

  const pairs = requesterPairs(categories);
  const lc = (v) => norm(v).toLowerCase();
  const pair = pairs.find((p) => lc(p.category) === lc(body.issue_category) && lc(p.sub_category) === lc(body.issue_sub_category));
  if (!body.issue_category || !body.issue_sub_category) errors.push('Issue Category and Issue Sub Category are both needed.');
  else if (!pair) errors.push(`"${body.issue_category} / ${body.issue_sub_category}" is not a category pair in the list.`);
  else { body.issue_category = pair.category; body.issue_sub_category = pair.sub_category; }

  const parcelErr = kamParcelError(body.issue_category, body.consignment_id, body.merchant_name);
  if (parcelErr) errors.push(parcelErr);
  const idErr = body.consignment_id ? consignmentHubError(body.consignment_id, body.concern_hub) : null;
  if (idErr) errors.push(idErr);
  if (body.consignment_id && !isValidParcelId(body.consignment_id)) errors.push('Consignment ID: use only letters, numbers, dashes and underscores.');
  if (String(body.issue_details || '').trim().length < DETAILS_MIN) errors.push(`Issue Details must be at least ${DETAILS_MIN} characters.`);

  if (pair) {
    const requested = { hub: body.route_hub, ir: body.route_ir, central_sort: body.route_central_sort, tnl: body.route_tnl };
    const { routes, locked } = routesForCategory(pair.routing_sheet, requested);
    if (!locked) {
      const e = routeError(routes);
      if (e) errors.push(`${e.replace('Tick at least one box', 'This sub category lets you choose: put Yes in at least one Send to column')}`);
    }
  }
  return errors;
}

// The result file after an upload: every row with its new Issue ID or the reason it was not raised.
export function resultCsv(results = []) {
  const rows = [['Row', 'Result', 'Issue ID', 'Zone', 'Consignment ID', 'Concern Hub', 'Issue Category', 'Issue Sub Category', 'Note']];
  for (const r of results) {
    rows.push([r.line, r.issue_id ? 'Raised' : 'Not raised', r.issue_id || '', r.zone || '', r.body?.consignment_id || '', r.body?.concern_hub || '', r.body?.issue_category || '', r.body?.issue_sub_category || '', r.error || r.duplicate_warning || '']);
  }
  return toCsv(rows);
}

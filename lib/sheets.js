import { loadGoogle } from './googleLazy.js';
import { supabaseAdmin } from './supabase.js';
import { lastFilledRow, findIssueRow, planAppend, cellText, colLetter } from './sheetRows.js';
import { callRouteScript, rowToCells, cellsFromPlan } from './routeScript.mjs';
import { usesDirectWrite, sortTnlSheetId } from './sortTnlRoutes.mjs';
export { colLetter };
import { derivedCells } from './derivedCells.mjs';
import { OUTBOUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';
import { LAYER_RESPONSE_TIME_FIELDS, layerTimeFieldForResponse } from './layerResponseTimes.mjs';
export { derivedCells };

// Hub sheets whose AK:AM mirror DB layer times (zone-sync point 4). The OSD master sheet always
// had this; the ISD/CTG hub sheets gained it with zone-sync. Route sheets (Sort/TNL) and any
// other zone keep the old behaviour: layer time columns are never written by cellPlan.
const LAYER_TIME_ZONES = ['OSD', 'ISD', 'CTG'];

// Sheet layout A-AM (39 cols). Final Response is T; AG:AI are derived SLA cells; AK:AM
// mirror the per-layer response timestamps stored on escalations.
export const COLS = ['issue_id','submitted_at','email','consignment_id','merchant_name','channel','zone','concern_hub','issue_status','issue_category','issue_sub_category','issue_details','kam_name','week','priority_scale','kam_feedback_status','layer1_response','layer2_response','layer3_response','final_response','response_within','ops_issue_status','remarks','regional_lead','issue_response_datetime','division','ops_status','validation','ops_category','row_version','last_synced_at','completed_at','issue_pick_check','issue_resolution_check','overall_validation','import_batch','layer1_response_time','layer2_response_time','layer3_response_time'];
export const HEADERS = ['Issue ID','Timestamp','Email Address','Consignment ID','Merchant Name','Channel','Zone','Concern Hub','Issue Status','Issue Category','Issue Sub Category','Issue Details','KAM Name','Week','Priority Scale','KAM Feedback Status','Layer 1 Response (HUB Incharge)','Layer 2 Response (Cluster Lead)','Layer 3 Response (Regional Lead)','Final Response','Response Within','ISSUE STATUS','Remarks','Regional Lead','Issue Response Date & Time','Division','Ops Status','Validation','Issue Category (Ops Type)','Row Version','Last Synced At','Completed At','Issue Pick','Issue Resolution','Overall Validation','Import Batch','Layer 1 Response Time','Layer 2 Response Time','Layer 3 Response Time'];

export function sheetIdForZone(zone) {
  const map = { ISD: process.env.SHEET_ISD, OSD: process.env.SHEET_OSD, CTG: process.env.SHEET_CTG };
  return map[zone];
}
// Google access uses OAuth as the sheet owner (refresh token), not a service account.
// The same client serves Sheets and (for IR attachments) Drive. Drive needs the drive.file scope on the refresh token.
// Reuse the OAuth client: a fresh client performs a refresh-token exchange on
// its first API call, which adds noticeable latency to every tracker action.
let googleAuthPromise = null;
export function getGoogleAuth() {
  if (!googleAuthPromise) {
    googleAuthPromise = (async () => {
      const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
      const refreshToken = process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
      if (!clientId || !clientSecret || !refreshToken) {
        throw new Error('GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN not set — sheet sync queued');
      }
      const google = await loadGoogle();
      const auth = new google.auth.OAuth2(clientId, clientSecret);
      auth.setCredentials({ refresh_token: refreshToken });
      return auth;
    })().catch((e) => { googleAuthPromise = null; throw e; });
  }
  return googleAuthPromise;
}
let sheetsClientPromise = null;
let sheetsClientTimeout = null;
export function getSheetsClient({ timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!sheetsClientPromise) {
    sheetsClientTimeout = timeoutMs;
    sheetsClientPromise = createSheetsClient(timeoutMs);
  } else if (sheetsClientTimeout !== timeoutMs) {
    sheetsClientTimeout = timeoutMs;
    sheetsClientPromise = createSheetsClient(timeoutMs);
  }
  return sheetsClientPromise;
}

function createSheetsClient(timeoutMs) {
  return (async () => {
    const google = await loadGoogle();
    return google.sheets({ version: 'v4', auth: await getGoogleAuth(), timeout: timeoutMs });
  })().catch((e) => { sheetsClientPromise = null; sheetsClientTimeout = null; throw e; });
}
function fmtDhaka(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dhaka = new Date(d.getTime() + 6 * 3600e3);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const dd = String(dhaka.getUTCDate()).padStart(2,'0');
  const mmm = months[dhaka.getUTCMonth()];
  const yyyy = dhaka.getUTCFullYear();
  let h = dhaka.getUTCHours();
  const mm = String(dhaka.getUTCMinutes()).padStart(2,'0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${dd}-${mmm}-${yyyy} ${String(h).padStart(2,'0')}:${mm} ${ampm}`;
}
// Skip formula-owned U and the import-owned AJ. AK:AM are written only on the OSD
// master, whose layout includes them; older ISD/CTG/route sheets still end at AI.
// Deletes an archived issue's row from a sheet (archive: the row must disappear, not just blank
// out). The row is located by Issue ID in column A — never by a stored row number: deleting a
// row shifts every row below it, so stored numbers go stale and could clear the wrong row.
// Returns { row, action: 'deleted' | 'not_found' | 'skipped' }.
export async function removeIssueRow(spreadsheetId, issueId, { tab = 'Active', timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!spreadsheetId || !issueId) return { row: null, action: 'skipped' };
  const sheets = await getSheetsClient({ timeoutMs });
  const read = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A:A` });
  const row = findIssueRow(read.data.values || [], issueId);
  if (!row) return { row: null, action: 'not_found' };
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets(properties(sheetId,title))' });
  const grid = (meta.data.sheets || []).find((s) => s.properties?.title === tab);
  if (!grid) throw new Error(`Tab "${tab}" not found in ${spreadsheetId}`);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{ deleteDimension: { range: { sheetId: grid.properties.sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row } } }],
    },
  });
  return { row, action: 'deleted' };
}

// Writes one escalation to an explicit spreadsheet (used for the division sheets, which are not
// reachable through sheetIdForZone). Same find-or-append writer as the hub sheets.
export async function pushEscToSheetId(input, spreadsheetId, { includeLayerTimes = false, timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (input.is_archived) return { row: null, action: 'skipped' };
  if (!spreadsheetId) throw new Error('spreadsheetId is required');
  const esc = await withDerived(input, { timeoutMs });
  return writeEscToSheet(esc, spreadsheetId, { includeLayerTimes, timeoutMs });
}

export function rowRanges(sheetRow, row, { includeLayerTimes = false } = {}) {
  const ranges = [
    { range: `Active!A${sheetRow}:T${sheetRow}`, values: [row.slice(0, 20)] },
    { range: `Active!V${sheetRow}:AI${sheetRow}`, values: [row.slice(21, 35)] },
  ];
  if (includeLayerTimes) ranges.push({ range: `Active!AK${sheetRow}:AM${sheetRow}`, values: [row.slice(36, 39)] });
  return ranges;
}

export function escToRow(e) {
  return [e.issue_id, fmtDhaka(e.submitted_at), e.email, e.consignment_id||'', e.merchant_name||'', e.channel, e.zone, e.concern_hub, e.issue_status, e.issue_category, e.issue_sub_category, e.issue_details, e.kam_name||'', e.week, e.priority_scale, e.kam_feedback_status, e.layer1_response||'', e.layer2_response||'', e.layer3_response||'', e.final_response||'', '', e.ops_issue_status, e.remarks||'', e.regional_lead||'', fmtDhaka(e.issue_response_datetime), e.division||'', e.ops_status, e.validation||'', e.ops_category||'', String(e.row_version||1), fmtDhaka(e.last_synced_at||new Date().toISOString()), fmtDhaka(e.completed_at), ...(e._derived || derivedCells(e, null)), e.import_batch||'', fmtDhaka(e.layer1_response_time), fmtDhaka(e.layer2_response_time), fmtDhaka(e.layer3_response_time)];
}

// Legacy zone-sheet column U (Response Within) is formula-owned and is not written here.
// Division-sheet U is separate: it is calculated in Postgres and mirrored by the response-within cron.
// Derived sheet columns AG-AI are implemented once in lib/derivedCells.mjs and re-exported above.
const ZONE_SLA_COL = { ISD: 'sla_isd', OSD: 'sla_osd', CTG: 'sla_ctg' };

// Adds _derived (AG-AI values) to an escalation, reading its category SLA from category_master.
export async function withDerived(e, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  let slaHours = null;
  const col = ZONE_SLA_COL[e.zone];
  if (col && e.issue_category) {
    let q = supabaseAdmin({ timeoutMs }).from('category_master').select(col).eq('category', e.issue_category).eq('side', 'requester').eq('is_active', true);
    q = e.issue_sub_category ? q.eq('sub_category', e.issue_sub_category) : q.is('sub_category', null);
    const { data } = await q.limit(1);
    const n = Number(data?.[0]?.[col]);
    // category_master sla_isd/osd/ctg are in DAYS (matches lib/categorySla.js); convert to hours.
    if (Number.isFinite(n) && n > 0) slaHours = n * 24;
  }
  return { ...e, _derived: derivedCells(e, slaHours) };
}
// Issues that are not routed to the hub sheet (IR-only, Sort/TNL-only) never get a zone row.
// Archived issues stay out of the sheets: their row was blanked at archive time and must not return.
export async function pushToSheet(input, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (input.is_archived) return { row: input.sheet_row_number ?? null, action: 'skipped' };
  if (input.route_hub === false) return { row: null, action: 'skipped' };
  const esc = await withDerived(input, { timeoutMs });
  const sid = sheetIdForZone(esc.zone);
  if (!sid) throw new Error(`No sheet for zone ${esc.zone}`);
  // Hub sheets mirror DB layer times in AK:AM (zone-sync point 4); other zones keep the old layout.
  return writeEscToSheet(esc, sid, { includeLayerTimes: LAYER_TIME_ZONES.includes(esc.zone), timeoutMs });
}

// Central Sort / TNL: same 35-column layout as the hub response sheet, chosen by route rather than zone.
// Central Sort / TNL: the row goes to that sheet's own Apps Script web app (doPost in the .gs file), which finds or appends the row.
export async function pushRouteToSheet(input, route, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (input.is_archived) return { row: input[`${route}_sheet_row`] ?? null, action: 'skipped' };
  const esc = await withDerived(input, { timeoutMs });
  if (usesDirectWrite(route)) {
    // TNL: the same Sheets API write as the hub (find by Issue ID, update or append, then confirm).
    const sid = sortTnlSheetId(route);
    if (!sid) throw new Error(`No sheet ID set for ${route}`);
    return writeEscToSheet(esc, sid, { timeoutMs });
  }
  const res = await callRouteScript(route, { action: 'upsert', issue_id: esc.issue_id, cells: rowToCells(escToRow(esc), { includeLayerTimes: false }) }, { timeoutMs });
  return { row: res.row, action: res.action };
}

async function writeEscToSheet(esc, sid, { includeLayerTimes = false, timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const sheets = await getSheetsClient({ timeoutMs });
  // Idempotent: search by Issue ID in col A
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: 'Active!A:A' });
  const rows = res.data.values || [];
  const found = findIssueRow(rows, esc.issue_id);
  const row = escToRow(esc);
  if (found) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sid, requestBody: { valueInputOption: 'USER_ENTERED', data: rowRanges(found, row, { includeLayerTimes }) } });
    return { row: found, action: 'updated' };
  } else {
    // Next row = after the last row with an Issue ID (not rows.length + 1, which depends on how the API trims blanks).
    const nextRow = lastFilledRow(rows) + 1;
    // Explicit row write: values.append shifted rows into the derived columns on the live sheets.
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sid, requestBody: { valueInputOption: 'USER_ENTERED', data: rowRanges(nextRow, row, { includeLayerTimes }) } });
    const check = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: `Active!A${nextRow}` });
    if (cellText([check.data.values?.[0]?.[0]]) !== esc.issue_id) throw new Error(`Row ${nextRow} write not confirmed for ${esc.issue_id}`);
    return { row: nextRow, action: 'appended' };
  }
}

// Writes a batch of issues (OLD and new) to one zone's Active tab in one pass.
// Reads column A once, plans the rows (planAppend), writes them in one batchUpdate, then reads back to confirm.
// Returns [{ issue_id, row, action }]. Callers must pass escalations with _derived already set (withDerived).
export async function appendLegacyRows(zone, escs, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!escs.length) return [];
  const sid = sheetIdForZone(zone);
  if (!sid) throw new Error(`No sheet for zone ${zone}`);
  const sheets = await getSheetsClient({ timeoutMs });
  const read = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: 'Active!A:A' });
  const colA = read.data.values || [];
  const plan = planAppend(colA, escs.map(e => e.issue_id));
  const byId = new Map(escs.map(e => [e.issue_id, e]));
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sid,
    requestBody: {
      valueInputOption: 'USER_ENTERED',
      data: plan.flatMap(p => rowRanges(p.row, escToRow(byId.get(p.issue_id)), { includeLayerTimes: zone === 'OSD' })),
    },
  });
  const after = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: 'Active!A:A' });
  const colAfter = after.data.values || [];
  for (const p of plan) {
    if (findIssueRow(colAfter, p.issue_id) !== p.row) throw new Error(`Write check failed for ${p.issue_id} at row ${p.row}`);
  }
  return plan;
}
// 0-based column index -> A1 column letters (0 -> A, 25 -> Z, 26 -> AA, 30 -> AE).

// Cells to write for the changed DB fields, using the same formatting as a full row.
// row_version and last_synced_at are always included so reconcile stays accurate.
export function cellPlan(esc, fields) {
  const row = escToRow(esc);
  const changed = [...(fields || [])];
  // A hub-sheet response edit must also mirror the timestamp returned by the DB for that layer.
  if (LAYER_TIME_ZONES.includes(esc.zone)) {
    for (const field of [...changed]) {
      const timeField = layerTimeFieldForResponse(field);
      if (timeField) changed.push(timeField);
    }
  }
  const wanted = new Set([...changed, 'row_version', 'last_synced_at', 'issue_pick_check', 'issue_resolution_check', 'overall_validation']);
  if (!LAYER_TIME_ZONES.includes(esc.zone)) {
    for (const { time } of LAYER_RESPONSE_TIME_FIELDS) wanted.delete(time);
  }
  return COLS
    .map((field, idx) => ({ field, idx }))
    .filter(({ field }) => wanted.has(field))
    .map(({ field, idx }) => ({ field, col: colLetter(idx), value: row[idx] }));
}

// Write only the changed cells of an existing row, so a stale DB value cannot overwrite
// a hub edit in another column. Falls back to a full append if the Issue ID is not on the sheet yet.
export async function pushFields(input, fields, route = null, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (input.is_archived) return { row: input.sheet_row_number ?? null, action: 'skipped' };
  if (route) return pushRouteFields(input, fields, route, { timeoutMs });
  if (input.route_hub === false) return { row: null, action: 'skipped' };
  const esc = await withDerived(input, { timeoutMs });
  const sid = sheetIdForZone(esc.zone);
  if (!sid) throw new Error(`No sheet for zone ${esc.zone}`);
  const sheets = await getSheetsClient({ timeoutMs });
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: 'Active!A:A' });
  const rows = res.data.values || [];
  const rowNum = findIssueRow(rows, esc.issue_id);
  if (!rowNum) return pushToSheet(input, { timeoutMs });
  const plan = cellPlan(esc, fields);
  if (plan.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sid,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: plan.map(c => ({ range: `Active!${c.col}${rowNum}`, values: [[c.value]] }))
      }
    });
  }
  return { row: rowNum, action: 'cells', fields: plan.map(c => c.field) };
}

// Central Sort / TNL: refresh the changed cells on that route's own sheet, through its Apps Script web app.
// Never appends a row: the row is written when the issue is raised (pushRouteToSheet). A missing row is reported, not created.
async function pushRouteFields(input, fields, route, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const esc = await withDerived(input, { timeoutMs });
  const plan = cellPlan(esc, fields);
  if (usesDirectWrite(route)) {
    // TNL: update only the changed cells of the existing row. A missing row is reported, never created.
    const sid = sortTnlSheetId(route);
    if (!sid) throw new Error(`No sheet ID set for ${route}`);
    const sheets = await getSheetsClient({ timeoutMs });
    const read = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: 'Active!A:A' });
    const row = findIssueRow(read.data.values || [], esc.issue_id);
    if (!row) return { row: null, action: 'not_on_sheet', fields: [] };
    if (plan.length) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sid,
        requestBody: {
          valueInputOption: 'USER_ENTERED',
          data: plan.map(c => ({ range: `Active!${c.col}${row}`, values: [[c.value === undefined || c.value === null ? '' : c.value]] })),
        },
      });
    }
    return { row, action: 'cells', fields: plan.map(c => c.field) };
  }
  const res = await callRouteScript(route, { action: 'update', issue_id: esc.issue_id, cells: cellsFromPlan(plan) }, { timeoutMs });
  return { row: res.row, action: res.action, fields: plan.map(c => c.field) };
}

export async function readSheetOps(sid, { includeLayerTimes = false } = {}) {
  const sheets = await getSheetsClient();
  const range = includeLayerTimes ? 'Active!A1:AM5000' : 'Active!A1:AI5000';
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range });
  return res.data.values || [];
}

// Read-only: returns every row of one tab (used by the KAM funnel upload). Never writes to the sheet.
export async function readSheetTab(sid, tab) {
  const sheets = await getSheetsClient();
  const safeTab = String(tab).replace(/'/g, "''");
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: `'${safeTab}'!A:D`, valueRenderOption: 'FORMATTED_VALUE' });
  return res.data.values || [];
}

// One-time backfill of Layer 1 (column Q) and Layer 2 (column R) on existing Active rows.
// items: [{ id, row, layer1, layer2 }]. A cell is written only if it is blank and column A still holds the same
// Issue ID at that row. Never appends, never overwrites a hub value. Values are RAW so nothing is parsed as a formula.
export async function fillLayerCells(zone, items, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const sid = sheetIdForZone(zone);
  if (!sid) throw new Error(`No sheet for zone ${zone}`);
  const sheets = await getSheetsClient({ timeoutMs });
  const result = { written: [], skipped: [], mismatch: [] };
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    const got = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: sid, ranges: chunk.map((it) => `Active!A${it.row}:R${it.row}`),
    });
    const data = [];
    (got.data.valueRanges || []).forEach((vr, k) => {
      const it = chunk[k];
      const cur = (vr.values && vr.values[0]) || [];
      if (String(cur[0] || '').trim() !== it.id) { result.mismatch.push(it.id); return; }
      const fields = [];
      if (it.layer1 && !String(cur[16] || '').trim()) { data.push({ range: `Active!Q${it.row}`, values: [[it.layer1]] }); fields.push('layer1'); }
      if (it.layer2 && !String(cur[17] || '').trim()) { data.push({ range: `Active!R${it.row}`, values: [[it.layer2]] }); fields.push('layer2'); }
      (fields.length ? result.written : result.skipped).push({ id: it.id, fields });
    });
    if (data.length) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sid, requestBody: { valueInputOption: 'RAW', data },
      });
    }
  }
  return result;
}

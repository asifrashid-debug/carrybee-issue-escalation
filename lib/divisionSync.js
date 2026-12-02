import { google } from 'googleapis';
import { supabaseAdmin } from './supabase';
import {
  DIVISIONS, divisionSheetEnv, divisionSheetId, hubsForDivision, activeCells, activeWrites,
  opsCells, opsHelperCells, planNewRows,
} from './divisionRows.mjs';
import { opsFormulaRows, hasOpsFormulaTemplate } from './opsFormulaRows.mjs';

// DB -> division sheets (OSD sub-sheets). One sheet per division, ID in SHEET_OSD_<DIVISION>.
// Routing: concern_hub is an active OSD hub whose hub_master.division is that division.
//
// Behaviour (first version):
//   - Adds issues that are NOT yet on the division sheet (Active and Ops Issues tabs). Appends only.
//   - Never overwrites an existing row. Division responses are typed on the sheet and are not written back to the DB yet,
//     so a DB refresh would erase them.
//   - Never writes column U (Response Within, a formula) or AG:AM.
//   - Active writes use RAW so text such as "=..." is stored as text. Ops appends copy existing N:P SLA formulas when available.
//   - Reads back every new row to confirm it landed on the planned row.

const CHUNK = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function sheetsClient() {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN not set');
  }
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  return google.sheets({ version: 'v4', auth });
}

// Retries Google quota (429) and server (5xx) errors with a growing pause. Other errors are thrown at once.
export async function withRetry(fn, attempts = 4) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const code = Number(e?.code || e?.response?.status || 0);
      if ((code === 429 || code >= 500) && i < attempts - 1) {
        await sleep(2000 * (i + 1));
        continue;
      }
      throw e;
    }
  }
}

// Grows a tab when a write would go past its last row (Google rejects writes beyond the grid).
async function ensureRows(sheets, sid, tab, lastRowNeeded) {
  const meta = await withRetry(() => sheets.spreadsheets.get({
    spreadsheetId: sid, fields: 'sheets(properties(sheetId,title,gridProperties(rowCount)))',
  }));
  const t = (meta.data.sheets || []).find((x) => x.properties.title === tab);
  if (!t) throw new Error(`${tab} tab not found`);
  const { sheetId, gridProperties } = t.properties;
  if (lastRowNeeded <= gridProperties.rowCount) return;
  const length = lastRowNeeded - gridProperties.rowCount + 50;
  await withRetry(() => sheets.spreadsheets.batchUpdate({
    spreadsheetId: sid,
    requestBody: { requests: [{ appendDimension: { sheetId, dimension: 'ROWS', length } }] },
  }));
}

async function readColumnA(sheets, sid, tab) {
  const res = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: `'${tab}'!A:A` }));
  return res.data.values || [];
}

async function readOpsRows(sheets, sid) {
  const res = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: "'Ops Issues'!A1:P", valueRenderOption: 'FORMULA' }));
  return res.data.values || [];
}

// Reads every row of a query. build() must return a fresh query each call.
async function pageAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if ((data || []).length < 1000) break;
  }
  return out;
}

// Writes a plan of new rows in chunks, then reads back column A to confirm each row.
// enteredFor can supply formula/helper writes, kept separate from RAW user-owned values.
async function appendPlan(sheets, sid, tab, plan, cellsFor, rangesFor, enteredFor = null) {
  if (!plan.length) return 0;
  for (let i = 0; i < plan.length; i += CHUNK) {
    const chunk = plan.slice(i, i + CHUNK);
    await ensureRows(sheets, sid, tab, Math.max(...chunk.map((p) => p.row)));
    const data = chunk.flatMap((p) => rangesFor(p.row, cellsFor(p)));
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sid, requestBody: { valueInputOption: 'RAW', data },
    }));
    if (enteredFor) {
      const entered = chunk.flatMap((p) => enteredFor(p));
      if (entered.length) await withRetry(() => sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: sid, requestBody: { valueInputOption: 'USER_ENTERED', data: entered },
      }));
    }
  }
  const after = await readColumnA(sheets, sid, tab);
  const rowById = new Map();
  after.forEach((r, i) => { const id = String(r?.[0] ?? '').trim(); if (id && !rowById.has(id)) rowById.set(id, i + 1); });
  const bad = plan.filter((p) => rowById.get(p.issue_id) !== p.row).map((p) => p.issue_id);
  if (bad.length) throw new Error(`${tab}: write check failed for ${bad.length} row(s), first ${bad[0]}`);
  return plan.length;
}

// Syncs one division. dryRun: builds the plan and reports counts, writes nothing.
export async function syncDivision(division, { dryRun = false } = {}) {
  const envName = divisionSheetEnv(division);
  const sid = divisionSheetId(division);
  if (!DIVISIONS.includes(division)) throw new Error(`Unknown division ${division}`);
  if (!sid) return { division, skipped: `${envName} not set` };

  const sb = supabaseAdmin();
  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubErr) throw new Error(`hub_master: ${hubErr.message}`);
  const hubs = [...hubsForDivision(hubRows, division)];
  if (!hubs.length) return { division, hubs: 0, note: 'no active OSD hubs in this division' };

  const escs = await pageAll(() => sb.from('escalations').select('*')
    .eq('zone', 'OSD').eq('is_archived', false).in('concern_hub', hubs)
    .order('submitted_at', { ascending: true }).order('issue_id', { ascending: true }));
  const opsRows = await pageAll(() => sb.from('ops_issues')
    .select('issue_id, raised_at, consignment_id, merchant_name, issue_category, issue_sub_category, hub_feedback, hub_name, kam_name, issue_status, validation, kam_feedback, picked_at, closed_at')
    .in('hub_name', hubs).order('issue_id', { ascending: true }));

  const sheets = sheetsClient();
  const activeCol = await readColumnA(sheets, sid, 'Active');
  const opsRowsOnSheet = await readOpsRows(sheets, sid);
  const opsCol = opsRowsOnSheet.map((row) => [row?.[0]]);
  const activeOnSheet = new Set(activeCol.map((r) => String(r?.[0] ?? '').trim()));
  const opsOnSheet = new Set(opsCol.map((r) => String(r?.[0] ?? '').trim()));

  const activePlan = planNewRows(activeCol, escs.map((e) => e.issue_id));
  const opsPlan = planNewRows(opsCol, opsRows.map((o) => o.issue_id));
  const summary = {
    division, hubs: hubs.length, dryRun,
    activeInDb: escs.length, activeAlreadyOnSheet: escs.filter((e) => activeOnSheet.has(e.issue_id)).length,
    activeToAppend: activePlan.length,
    opsInDb: opsRows.length, opsAlreadyOnSheet: opsRows.filter((o) => opsOnSheet.has(o.issue_id)).length,
    opsToAppend: opsPlan.length,
  };
  if (dryRun) return summary;

  const escById = new Map(escs.map((e) => [e.issue_id, e]));
  summary.activeAppended = await appendPlan(
    sheets, sid, 'Active', activePlan,
    (p) => activeCells(escById.get(p.issue_id), division),
    (row, cells) => activeWrites(row, cells),
  );

  const opsById = new Map(opsRows.map((o) => [o.issue_id, o]));
  const formulaTemplateIndex = opsRowsOnSheet.findIndex((row, i) => i > 0 && String(row?.[0] ?? '').trim() && String(row?.[13] ?? '').trim().startsWith('='));
  const copyOpsFormulas = hasOpsFormulaTemplate(opsRowsOnSheet);
  summary.opsAppended = await appendPlan(
    sheets, sid, 'Ops Issues', opsPlan,
    (p) => opsCells(opsById.get(p.issue_id)),
    (row, cells) => [{ range: `'Ops Issues'!A${row}:L${row}`, values: [cells] }],
    (p) => {
      const entered = [];
      if (copyOpsFormulas) entered.push({
        range: `'Ops Issues'!N${p.row}:P${p.row}`,
        values: [opsFormulaRows(opsRowsOnSheet[formulaTemplateIndex], formulaTemplateIndex + 1, p.row)],
      });
      const helpers = opsHelperCells(opsById.get(p.issue_id));
      if (helpers.some(Boolean)) entered.push({ range: `'Ops Issues'!Q${p.row}:R${p.row}`, values: [helpers] });
      return entered;
    },
  );
  return summary;
}



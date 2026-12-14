// DB -> OSD master mirror for Ops Issues. The DB row keeps its original
// division/zone source pointer; this module only maintains the OSD projection.

import { supabaseAdmin } from './supabase.js';
import { getSheetsClient } from './sheets.js';
import { OPS_HEADERS, OPS_LAST_COL, OPS_DIVISION_SOURCES, checkOpsHeader } from './opsIssues.mjs';
import { divisionSheetId, opsCells, opsHelperCells } from './divisionRows.mjs';
import { opsFormulaRows } from './opsFormulaRows.mjs';

const PAGE = 1000;
const textCell = (v) => String(v ?? '').trim();

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const code = Number(e?.code ?? e?.response?.status ?? 0);
      if (![429, 500, 502, 503, 504].includes(code)) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

async function fetchAll(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1);
    if (error) throw new Error('DB read failed: ' + error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function ensureOpsRows(sheets, sid, lastRowNeeded) {
  const meta = await withRetry(() => sheets.spreadsheets.get({
    spreadsheetId: sid,
    fields: 'sheets(properties(sheetId,title,gridProperties(rowCount)))',
  }));
  const tab = (meta.data.sheets || []).find((s) => s.properties.title === 'Ops Issues');
  if (!tab) throw new Error('Ops Issues tab not found');
  const rowCount = tab.properties.gridProperties?.rowCount || 0;
  if (lastRowNeeded <= rowCount) return;
  await withRetry(() => sheets.spreadsheets.batchUpdate({
    spreadsheetId: sid,
    requestBody: { requests: [{ appendDimension: { sheetId: tab.properties.sheetId, dimension: 'ROWS', length: lastRowNeeded - rowCount + 50 } }] },
  }));
}

// Mirrors the supplied DB records into the OSD master Ops Issues tab. Existing
// rows keep their sheet-owned Issue Raise Time (column B); C:L come from the DB.
// M and N:R are never overwritten. The DB row keeps its original division/zone source pointer.
export async function mirrorOpsRecordsToOsd({ sheets, records = [], dryRun = false, osdHubNames = null }) {
  const sid = process.env.SHEET_OSD;
  if (!sid) return { skipped: 'SHEET_OSD not set' };
  const divisionIds = new Set(OPS_DIVISION_SOURCES
    .map((s) => divisionSheetId(s.division))
    .filter(Boolean));
  const hubs = osdHubNames instanceof Set ? osdHubNames : new Set((osdHubNames || []).map(textCell));
  const eligible = records.filter((r) => divisionIds.has(r.sheet_spreadsheet_id) || (r.hub_name && hubs.has(textCell(r.hub_name))));
  if (!eligible.length) return { records: 0, appended: 0, updated: 0, unchanged: 0, duplicates: [], written: 0 };

  const tab = 'Ops Issues';
  const read = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: `'${tab}'!A1:P`, valueRenderOption: 'FORMULA' }));
  const values = (read.data.values || []).map((row) => [...row]);
  const header = checkOpsHeader(values[0], OPS_HEADERS);
  if (!header.ok) throw new Error(`OSD Ops Issues header row does not match the expected layout (${header.problems.join('; ')})`);
  if (header.repairs.length && !dryRun) {
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sid, requestBody: {
      valueInputOption: 'RAW', data: header.repairs.map((r) => ({ range: `'${tab}'!${r.cell}`, values: [[r.value]] })),
    } }));
  }

  const rowById = new Map();
  const duplicates = [];
  let lastRow = 1;
  for (let i = 1; i < values.length; i++) {
    const id = textCell(values[i]?.[0]);
    if (!id) continue;
    lastRow = i + 1;
    if (rowById.has(id)) duplicates.push(id);
    else rowById.set(id, i + 1);
  }

  // If a template row already carries N:P formulas, repeat those formulas
  // onto new rows instead of inserting static/blank derived columns. Existing
  // rows are never touched outside A:L.
  const templateIndex = values.findIndex((row, i) => i > 0 && textCell(row[0]) && String(row[13] || '').trim().startsWith('='));
  const templateRow = templateIndex === -1 ? null : values[templateIndex];
  const formulaRows = (rowNumber) => opsFormulaRows(templateRow || [], templateIndex + 1, rowNumber);

  const rawData = [];
  const enteredData = [];
  let appended = 0;
  let updated = 0;
  let unchanged = 0;
  let nextRow = lastRow + 1;
  for (const record of eligible) {
    const cells = [...opsCells(record).map((v) => String(v ?? '')), ''];
    const existingRow = rowById.get(record.issue_id);
    if (existingRow) {
      const current = values[existingRow - 1] || [];
      // B is stamped by the sheet/import process and is not owned by the DB sync.
      const currentRaiseTime = textCell(current[1]);
      if (currentRaiseTime) cells[1] = currentRaiseTime;
      // B and M are sheet-owned. A and C:L are compared against the DB projection.
      const same = cells.every((v, i) => i === 12 || textCell(v) === textCell(current[i]));
      if (same) { unchanged++; continue; }
      rawData.push({ range: `'${tab}'!A${existingRow}:L${existingRow}`, values: [cells.slice(0, 12)] });
      updated++;
    } else {
      rawData.push({ range: `'${tab}'!A${nextRow}:${OPS_LAST_COL}${nextRow}`, values: [cells.slice(0, 12)] });
      const formulas = formulaRows(nextRow);
      if (formulas.some(Boolean)) {
        enteredData.push({ range: `'${tab}'!N${nextRow}:P${nextRow}`, values: [formulas] });
      }
      const helpers = opsHelperCells(record);
      if (helpers.some(Boolean)) {
        enteredData.push({ range: `'${tab}'!Q${nextRow}:R${nextRow}`, values: [helpers] });
      }
      rowById.set(record.issue_id, nextRow);
      nextRow++;
      appended++;
    }
  }

  if (!dryRun && rawData.length) {
    await ensureOpsRows(sheets, sid, nextRow - 1);
    // A:L stay RAW so user text such as "=..." cannot become a formula.
    // Only copied N:P formulas and generated Q:R timestamps use USER_ENTERED.
    for (const [list, valueInputOption] of [[rawData, 'RAW'], [enteredData, 'USER_ENTERED']]) {
      for (let i = 0; i < list.length; i += 200) {
        await withRetry(() => sheets.spreadsheets.values.batchUpdate({
          spreadsheetId: sid,
          requestBody: { valueInputOption, data: list.slice(i, i + 200) },
        }));
      }
    }
    const check = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: `'${tab}'!A:A` }));
    const after = check.data.values || [];
    for (const [id, row] of rowById) {
      if (textCell(after[row - 1]?.[0]) !== id) throw new Error(`OSD Ops Issues write check failed for ${id} at row ${row}`);
    }
  }

  return {
    records: eligible.length,
    appended: dryRun ? 0 : appended,
    updated: dryRun ? 0 : updated,
    unchanged,
    duplicates,
    written: dryRun ? 0 : rawData.length,
    wouldWrite: rawData.length,
  };
}

// Best-effort immediate mirror after a KAM action. The scheduled sync retries any failure.
export async function mirrorOpsIssueToOsd(issueId) {
  const sb = supabaseAdmin();
  const { data, error } = await sb.from('ops_issues').select('*').eq('issue_id', issueId).maybeSingle();
  if (error) throw new Error('DB read failed: ' + error.message);
  if (!data) return { skipped: 'issue not found' };
  const { data: hubs, error: hubErr } = await sb.from('hub_master').select('hub_name').eq('zone', 'OSD').eq('is_active', true);
  if (hubErr) throw new Error('hub_master: ' + hubErr.message);
  const sheets = await getSheetsClient();
  return mirrorOpsRecordsToOsd({ sheets, records: [data], osdHubNames: (hubs || []).map((h) => h.hub_name) });
}

// The mirror is a read-modify-write of the shared OSD tab. Serialize immediate
// mirrors so two post-response jobs cannot append the same missing row or let
// an older read overwrite a newer lifecycle state.
let opsIssueMirrorQueue = Promise.resolve();
export function mirrorOpsIssueToOsdQueued(issueId) {
  const job = opsIssueMirrorQueue.then(() => mirrorOpsIssueToOsd(issueId));
  opsIssueMirrorQueue = job.catch(() => {});
  return job;
}

// Bulk version, after an Ops-KAM bulk action: one read-modify-write of the OSD tab for all the issues.
export async function mirrorOpsIssuesToOsd(issueIds) {
  const ids = [...new Set((issueIds || []).filter(Boolean))];
  if (!ids.length) return { skipped: 'no issues' };
  const sb = supabaseAdmin();
  const { data, error } = await sb.from('ops_issues').select('*').in('issue_id', ids);
  if (error) throw new Error('DB read failed: ' + error.message);
  if (!data?.length) return { skipped: 'issues not found' };
  const { data: hubs, error: hubErr } = await sb.from('hub_master').select('hub_name').eq('zone', 'OSD').eq('is_active', true);
  if (hubErr) throw new Error('hub_master: ' + hubErr.message);
  const sheets = await getSheetsClient();
  return mirrorOpsRecordsToOsd({ sheets, records: data, osdHubNames: (hubs || []).map((h) => h.hub_name) });
}

export function mirrorOpsIssuesToOsdQueued(issueIds) {
  const job = opsIssueMirrorQueue.then(() => mirrorOpsIssuesToOsd(issueIds));
  opsIssueMirrorQueue = job.catch(() => {});
  return job;
}

// Mirrors every division-owned issue (and every issue routed to an active OSD hub)
// into the OSD master Ops Issues tab.
export async function mirrorOpsToOsd({ sb, sheets, dryRun = false }) {
  const divisionIds = OPS_DIVISION_SOURCES
    .map((s) => divisionSheetId(s.division))
    .filter(Boolean);
  const hubs = await fetchAll(() => sb.from('hub_master').select('hub_name').eq('zone', 'OSD').eq('is_active', true).order('hub_name'));
  const hubNames = (hubs || []).map((h) => h.hub_name).filter(Boolean);
  const filters = [];
  if (divisionIds.length) filters.push(`sheet_spreadsheet_id.in.(${divisionIds.join(',')})`);
  if (hubNames.length) filters.push(`hub_name.in.(${hubNames.join(',')})`);
  if (!filters.length) return { skipped: 'no division sheets or active OSD hubs configured' };
  const records = await fetchAll(() => sb.from('ops_issues').select('*').order('issue_id').or(filters.join(',')));
  return mirrorOpsRecordsToOsd({ sheets, records, dryRun, osdHubNames: hubNames });
}

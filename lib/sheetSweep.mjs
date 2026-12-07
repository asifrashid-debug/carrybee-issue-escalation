// One-off sweep of every Active tab: delete rows that are fully blank (left behind by the old
// archive "clear values in place" path) and rows whose Issue ID is archived in the DB (the old
// path never reached division sheets, and a few hub blanks failed on quota).
//
// Safety rules:
//   - Row 1 (header) is never read or deleted: classification starts at row 2.
//   - An ID-less row is only deleted after a full-row read confirms every cell is empty;
//     rows with data but no Issue ID are reported as orphans and kept.
//   - Deletions are applied bottom-up (highest sheet row first), so the indices computed from
//     the snapshot stay valid while rows shift.
//   - The whole pass is idempotent: a second run finds nothing to delete.
import { sheetsClient, withRetry } from './divisionSync.js';
import { DIVISIONS, divisionSheetId } from './divisionRows.mjs';

export const SWEEP_TAB = 'Active';
export const SWEEP_FIRST_DATA_ROW = 2; // row 1 is the header
const ROW_READ_CHUNK = 60; // row ranges per values.batchGet call
const FULL_ROW_RANGE_END = 'AZ'; // layout is 39 cols (A:AM); AZ leaves margin
const SLEEP_BETWEEN_READS_MS = 150;
const SLEEP_BETWEEN_DELETES_MS = 300;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every spreadsheet the sweep covers, resolved from env (division sheets use
// SHEET_OSD_<DIVISION> with the checked-in Mymensingh fallback). Deduped by id.
export function inventorySheetIds(env = process.env) {
  const out = [];
  const add = (label, id) => {
    const value = String(id || '').trim();
    if (value) out.push({ label, spreadsheetId: value });
  };
  add('OSD', env.SHEET_OSD);
  add('ISD', env.SHEET_ISD);
  add('CTG', env.SHEET_CTG);
  for (const division of DIVISIONS) add(division, divisionSheetId(division, env));
  add('IR', env.IR_SHEET_ID);
  add('Central Sort', env.SHEET_CENTRAL_SORT);
  add('TNL', env.SHEET_TNL);
  const seen = new Set();
  return out.filter((sheet) => !seen.has(sheet.spreadsheetId) && seen.add(sheet.spreadsheetId));
}

export function isBlankCell(value) {
  return String(value ?? '').trim() === '';
}

// A row is deletable as "blank" only when every cell is empty.
export function isFullBlankRow(cells) {
  if (!cells || !cells.length) return true;
  return cells.every(isBlankCell);
}

function cellValue(row) {
  if (Array.isArray(row)) return row[0];
  return row;
}

// colValues: the values of A{firstRow}:A{lastRow} (index 0 = sheet row 2). Each entry may be
// [value], [] or a bare value depending on how the API trims empty cells.
// Returns the rows to classify: candidates (no Issue ID - need a full-row check), archived
// (Issue ID present in archivedIds) and the live keep count.
export function planSweepRows(colValues, archivedIds, { firstRow = SWEEP_FIRST_DATA_ROW } = {}) {
  const candidates = [];
  const archived = [];
  let live = 0;
  (colValues || []).forEach((entry, index) => {
    const row = firstRow + index;
    const id = String(cellValue(entry) ?? '').trim();
    if (!id) {
      candidates.push(row);
      return;
    }
    if (archivedIds && archivedIds.has(id)) archived.push(row);
    else live += 1;
  });
  return { candidates, archived, live };
}

// Groups sorted sheet rows into contiguous runs and returns them BOTTOM-UP (highest rows
// first): deleting a lower row would shift the indices of every row below it.
export function runsDescending(rows) {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const runs = [];
  for (const row of sorted) {
    const last = runs[runs.length - 1];
    if (last && row === last.endRow + 1) last.endRow = row;
    else runs.push({ startRow: row, endRow: row });
  }
  return runs.reverse();
}

function pickTab(sheetsMeta) {
  const all = sheetsMeta || [];
  const active = all.find((s) => s.properties?.title === SWEEP_TAB && s.properties?.sheetType === 'GRID');
  if (active) return { tab: active, fallback: false };
  const visible = all.filter((s) => s.properties?.sheetType === 'GRID' && !s.properties?.hidden);
  if (visible.length === 1) return { tab: visible[0], fallback: true };
  return { tab: null, fallback: false, tabs: all.map((s) => s.properties?.title).filter(Boolean) };
}

// Sweeps one spreadsheet's Active tab. dryRun classifies and reports without deleting.
export async function sweepSpreadsheet({
  label, spreadsheetId, archivedIds, dryRun = false, timeoutMs,
}) {
  const report = {
    label,
    spreadsheetId,
    tab: null,
    tabFallback: false,
    rowsBefore: 0,
    idRows: 0,
    live: 0,
    candidates: 0,
    blanks: 0,
    archived: 0,
    orphans: [],
    toDelete: 0,
    runs: 0,
    deleted: 0,
    errors: [],
  };
  const sheets = sheetsClient(timeoutMs);

  const meta = await withRetry(() => sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(sheetId,title,sheetType,gridProperties(rowCount),hidden))',
  }));
  const picked = pickTab(meta.data.sheets);
  if (!picked.tab) {
    report.errors.push(`tab "${SWEEP_TAB}" not found; tabs: ${(picked.tabs || []).join(', ') || 'none'}`);
    return report;
  }
  report.tab = picked.tab.properties.title;
  report.tabFallback = picked.fallback;
  const sheetId = picked.tab.properties.sheetId;
  const rowCount = picked.tab.properties.gridProperties?.rowCount || 2000;
  report.rowsBefore = rowCount;

  const colRes = await withRetry(() => sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${report.tab}'!A${SWEEP_FIRST_DATA_ROW}:A${rowCount}`,
  }));
  const colValues = colRes.data.values || [];
  report.idRows = colValues.filter((entry) => String(cellValue(entry) ?? '').trim() !== '').length;
  const plan = planSweepRows(colValues, archivedIds);
  report.candidates = plan.candidates.length;
  report.archived = plan.archived.length;
  report.live = plan.live;

  // Confirm each ID-less row is truly empty across the full width before deleting it.
  const blanks = [];
  for (let i = 0; i < plan.candidates.length; i += ROW_READ_CHUNK) {
    const chunk = plan.candidates.slice(i, i + ROW_READ_CHUNK);
    const res = await withRetry(() => sheets.spreadsheets.values.batchGet({
      spreadsheetId,
      ranges: chunk.map((row) => `'${report.tab}'!A${row}:${FULL_ROW_RANGE_END}${row}`),
    }));
    const valueRanges = res.data.valueRanges || [];
    chunk.forEach((row, j) => {
      const cells = valueRanges[j]?.values?.[0];
      if (isFullBlankRow(cells)) blanks.push(row);
      else {
        const sample = (cells || []).find((cell) => !isBlankCell(cell));
        report.orphans.push({ row, sample: String(sample ?? '').slice(0, 80) });
      }
    });
    await sleep(SLEEP_BETWEEN_READS_MS);
  }
  report.blanks = blanks.length;

  const deleteRows = [...blanks, ...plan.archived];
  const runs = runsDescending(deleteRows);
  report.toDelete = deleteRows.length;
  report.runs = runs.length;
  if (dryRun || !runs.length) return report;

  for (const run of runs) {
    await withRetry(() => sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [{
          deleteDimension: {
            range: { sheetId, dimension: 'ROWS', startIndex: run.startRow - 1, endIndex: run.endRow },
          },
        }],
      },
    }));
    report.deleted += run.endRow - run.startRow + 1;
    await sleep(SLEEP_BETWEEN_DELETES_MS);
  }
  return report;
}

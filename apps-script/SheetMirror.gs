/**
 * Mirrors every tab in the OSD issue-escalation workbook to the private
 * public.google_sheet_rows table through the Cloudflare Worker API.
 *
 * Setup in the spreadsheet: Extensions > Apps Script > add this file.
 * In Project Settings > Script properties, set SHEET_MIRROR_SECRET to the
 * same random value stored as the Worker secret SHEET_MIRROR_SECRET.
 * Run installSheetMirrorTriggers() once and approve permissions.
 * Run syncAllSheetTabs() once for the initial backfill; an hourly trigger
 * reconciles deletions and an edit trigger sends changed rows promptly.
 */
const SHEET_MIRROR_URL = 'https://carrybee-escalation-tracker.carrybee-tracker.workers.dev/api/webhook/sheet-mirror';
const SHEET_MIRROR_SPREADSHEET_ID = '10gHOAFJYA8jL7ykbhYUiBu-YsixOnmzJ3v5UbwNpK7g';
const SHEET_MIRROR_BATCH_SIZE = 100;
const SHEET_MIRROR_EDIT_HANDLER = 'handleSheetMirrorEdit';
const SHEET_MIRROR_FULL_HANDLER = 'syncAllSheetTabs';

function sheetMirrorSecret_() {
  const secret = PropertiesService.getScriptProperties().getProperty('SHEET_MIRROR_SECRET');
  if (!secret) throw new Error('Set SHEET_MIRROR_SECRET in Apps Script Project Settings > Script properties.');
  return secret;
}

function sheetMirrorPost_(payload) {
  const response = UrlFetchApp.fetch(SHEET_MIRROR_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-sheet-mirror-secret': sheetMirrorSecret_() },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const status = response.getResponseCode();
  const text = response.getContentText() || '{}';
  let json;
  try { json = JSON.parse(text); } catch (err) { json = { error: text.slice(0, 300) }; }
  if (status < 200 || status >= 300 || json.error) {
    throw new Error(`Sheet mirror HTTP ${status}: ${json.error || text.slice(0, 300)}`);
  }
  return json;
}

function sheetMirrorAssertWorkbook_(spreadsheet) {
  if (spreadsheet.getId() !== SHEET_MIRROR_SPREADSHEET_ID) {
    throw new Error('This script is only authorized for the configured OSD spreadsheet.');
  }
}

function sheetMirrorValues_(sheet, firstRow, rowCount, lastColumn) {
  return sheet.getRange(firstRow, 1, rowCount, lastColumn).getDisplayValues();
}

function sheetMirrorRowIsBlank_(values) {
  return values.every((value) => String(value == null ? '' : value).trim() === '');
}

function sheetMirrorSyncOne_(sheet) {
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();
  if (!lastRow || !lastColumn) return { title: sheet.getName(), synced: 0 };

  const sheetId = sheet.getSheetId();
  const startedAt = sheetMirrorPost_({
    mode: 'begin_snapshot', spreadsheet_id: SHEET_MIRROR_SPREADSHEET_ID,
    sheet_id: sheetId, sheet_title: sheet.getName(),
  }).started_at;
  const headers = sheetMirrorValues_(sheet, 1, 1, lastColumn)[0];
  let synced = 0;

  for (let firstRow = 1; firstRow <= lastRow; firstRow += SHEET_MIRROR_BATCH_SIZE) {
    const count = Math.min(SHEET_MIRROR_BATCH_SIZE, lastRow - firstRow + 1);
    const values = sheetMirrorValues_(sheet, firstRow, count, lastColumn);
    const rows = values
      .map((row, index) => ({ row_number: firstRow + index, values: row }))
      .filter((row) => !sheetMirrorRowIsBlank_(row.values));
    if (!rows.length) continue;
    const result = sheetMirrorPost_({
      mode: 'upsert', spreadsheet_id: SHEET_MIRROR_SPREADSHEET_ID,
      sheet_id: sheetId, sheet_title: sheet.getName(), headers, rows,
    });
    synced += result.upserted || 0;
  }

  sheetMirrorPost_({
    mode: 'finalize_snapshot', spreadsheet_id: SHEET_MIRROR_SPREADSHEET_ID,
    sheet_id: sheetId, sheet_title: sheet.getName(), started_at: startedAt,
  });
  return { title: sheet.getName(), synced };
}

/** Initial import and periodic reconciliation: includes hidden tabs. */
function syncAllSheetTabs() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  sheetMirrorAssertWorkbook_(spreadsheet);
  sheetMirrorSecret_();
  const results = spreadsheet.getSheets().map(sheetMirrorSyncOne_);
  Logger.log(JSON.stringify({ syncedAt: new Date().toISOString(), tabs: results }, null, 2));
}

/** Install one edit trigger and one hourly full snapshot, without creating duplicates. */
function installSheetMirrorTriggers() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  sheetMirrorAssertWorkbook_(spreadsheet);
  sheetMirrorSecret_();
  const triggers = ScriptApp.getProjectTriggers();
  if (!triggers.some((t) => t.getHandlerFunction() === SHEET_MIRROR_EDIT_HANDLER)) {
    ScriptApp.newTrigger(SHEET_MIRROR_EDIT_HANDLER).forSpreadsheet(spreadsheet).onEdit().create();
  }
  if (!triggers.some((t) => t.getHandlerFunction() === SHEET_MIRROR_FULL_HANDLER)) {
    ScriptApp.newTrigger(SHEET_MIRROR_FULL_HANDLER).timeBased().everyHours(1).create();
  }
  Logger.log('Sheet mirror edit and hourly reconciliation triggers are installed.');
}

/** Send edited rows from any tab. Row 1 changes trigger a full resync of that tab. */
function handleSheetMirrorEdit(e) {
  if (!e || !e.range) return;
  const spreadsheet = e.source || SpreadsheetApp.getActiveSpreadsheet();
  sheetMirrorAssertWorkbook_(spreadsheet);
  const sheet = e.range.getSheet();
  const firstRow = e.range.getRow();
  const lastRow = e.range.getLastRow();
  if (firstRow === 1) {
    sheetMirrorSyncOne_(sheet);
    return;
  }

  const lastColumn = sheet.getLastColumn();
  if (!lastColumn) return;
  const headers = sheetMirrorValues_(sheet, 1, 1, lastColumn)[0];
  const rows = sheetMirrorValues_(sheet, firstRow, lastRow - firstRow + 1, lastColumn);
  rows.forEach((values, index) => {
    const rowNumber = firstRow + index;
    const common = {
      spreadsheet_id: SHEET_MIRROR_SPREADSHEET_ID,
      sheet_id: sheet.getSheetId(),
      sheet_title: sheet.getName(),
    };
    if (sheetMirrorRowIsBlank_(values)) {
      sheetMirrorPost_(Object.assign({ mode: 'delete_row', row_number: rowNumber }, common));
      return;
    }
    sheetMirrorPost_(Object.assign({
      mode: 'upsert', headers, rows: [{ row_number: rowNumber, values }],
    }, common));
  });
}

function removeSheetMirrorTriggers() {
  ScriptApp.getProjectTriggers()
    .filter((t) => [SHEET_MIRROR_EDIT_HANDLER, SHEET_MIRROR_FULL_HANDLER].includes(t.getHandlerFunction()))
    .forEach((t) => ScriptApp.deleteTrigger(t));
  Logger.log('Sheet mirror triggers removed.');
}

/**
 * Division sheet sync (OSD sub-sheets, one per division).
 *
 * Both directions run on Google's own trigger scheduler, so no Vercel cron and no Hobby-plan limit:
 *
 *   sheet -> DB   onDivisionEdit(e)      on-edit trigger. POSTs the edited Active row to the app.
 *   DB -> sheet   syncDivisionFromDb()   time-driven trigger. GETs the missing rows and appends them
 *                                         itself with SpreadsheetApp (internal API: no OAuth service
 *                                         account, no Sheets API quota, no sheet sharing).
 *
 * Install, once per division sheet - the same file works on all 8 division sheets unchanged:
 *   1. Paste this file into the sheet's Apps Script editor (Extensions > Apps Script).
 *   2. The division is read from the spreadsheet name. If the name has no division in it, set
 *      DIVISION below or add a DIVISION script property.
 *   3. Project Settings > Script Properties > add  DIVISION_SYNC_SECRET = <CRON_SECRET from Vercel>
 *   4. Run checkDivisionSetup() and confirm which division it detected.
 *   5. Run installDivisionSync() once and authorise it.
 */

var API = 'https://carrybee-escalation-tracker.vercel.app';
var SHEET_TAB = 'Active';
var HEADER_ROW = 1;
var ACTIVE_WIDTH = 39;          // A:AM
var SECRET_PROP = 'DIVISION_SYNC_SECRET';
var DIVISION_PROP = 'DIVISION';
var DIVISION = 'Sylhet';        // fallback only, used when no division is found in the name
var PULL_MINUTES = 15;          // time-driven cadence for DB -> sheet
var MAX_ATTEMPTS = 3;

// Every division this sync covers. Used to read the division off the spreadsheet name.
var DIVISIONS = ['Sylhet', 'Rangpur', 'Rajshahi', 'Mymensingh', 'Khulna', 'Meghna', 'Barishal', 'Dhaka'];

// Writable columns (1-based A1) on Active: Q,R,S,T (responses), V,W (ISSUE STATUS, Remarks),
// AA,AB,AC (Ops Status, Validation, Issue Category (Ops Type)). Everything else is read-only.
var EDIT_COLS = [17, 18, 19, 20, 22, 23, 27, 28, 29];

/**
 * Which division this sheet is, in priority order:
 *   1. the DIVISION script property, if set (wins over everything)
 *   2. a division name found inside the spreadsheet's file name
 *   3. the DIVISION constant above
 * Returns { division, source } so checkDivisionSetup() can say where it came from.
 */
function division_() {
  var prop = PropertiesService.getScriptProperties().getProperty(DIVISION_PROP);
  if (prop) return { division: prop, source: 'script property ' + DIVISION_PROP };

  var name = String(SpreadsheetApp.getActiveSpreadsheet().getName() || '');
  for (var i = 0; i < DIVISIONS.length; i++) {
    if (name.indexOf(DIVISIONS[i]) >= 0) return { division: DIVISIONS[i], source: 'spreadsheet name "' + name + '"' };
  }
  return { division: DIVISION, source: 'DIVISION constant (no division in the name)' };
}

function secret_() {
  return PropertiesService.getScriptProperties().getProperty(SECRET_PROP);
}

// ---------------------------------------------------------------- sheet -> DB

/** Installable on-edit trigger. Only writable columns are sent; other edits are logged and ignored. */
function onDivisionEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_TAB) return;
  if (EDIT_COLS.indexOf(e.range.getColumn()) < 0) return;
  var row = e.range.getRow();
  if (row <= HEADER_ROW) return;

  var secret = secret_();
  if (!secret) { Logger.log('Division sync: ' + SECRET_PROP + ' is not set'); return; }

  var values = sheet.getRange(row, 1, 1, ACTIVE_WIDTH).getValues()[0];
  var issueId = String(values[0] || '').trim();
  if (!issueId) return;

  sendRow(issueId, row, values, secret);
}

/** POST one Active row to the app, with retry. The whole row is sent so a multi-cell paste is one request. */
function sendRow(issueId, row, values, secret) {
  var options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ secret: secret, division: division_().division, row: row, values: values }),
    muteHttpExceptions: true
  };
  var label = SHEET_TAB + ' row ' + row + ' [' + issueId + ']';

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(API + '/api/webhook/division-sheet', options);
      var code = res.getResponseCode();
      var json = {};
      try { json = JSON.parse(res.getContentText() || '{}'); } catch (err) { json = { error: res.getContentText().slice(0, 200) }; }

      if (code === 200) {
        if (json.ok === false) { Logger.log('REJECTED ' + label + ': ' + (json.error || '')); return false; }
        if (json.skipped) { Logger.log('SKIPPED ' + label + ': ' + json.skipped); return true; }
        Logger.log('SYNCED ' + label + ': ' + (json.changes || 0) + ' change(s)' +
                   (json.conflicts ? ', ' + json.conflicts + ' conflict(s)' : ''));
        return true;
      }
      if (code >= 400 && code < 500) { Logger.log('REJECTED ' + label + ': HTTP ' + code + ' ' + (json.error || '')); return false; }
      Logger.log('RETRY ' + label + ': HTTP ' + code + ' (attempt ' + attempt + ')');
    } catch (err) {
      Logger.log('RETRY ' + label + ': ' + err + ' (attempt ' + attempt + ')');
    }
    Utilities.sleep(1000 * attempt);
  }
  Logger.log('FAILED ' + label + ' after ' + MAX_ATTEMPTS + ' attempts');
  return false;
}

// ---------------------------------------------------------------- DB -> sheet

/** Time-driven trigger. Asks the app which Active rows are missing, then appends them. */
function syncDivisionFromDb() {
  var secret = secret_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_TAB);
  if (!sheet) { Logger.log('Division sync: no ' + SHEET_TAB + ' tab'); return; }
  if (!secret) { Logger.log('Division sync: ' + SECRET_PROP + ' is not set'); return; }

  var lastRow = sheet.getLastRow();
  var ids = [];
  if (lastRow > HEADER_ROW) {
    ids = sheet.getRange(HEADER_ROW + 1, 1, lastRow - HEADER_ROW, 1).getValues()
             .map(function (r) { return String(r[0] || '').trim(); })
             .filter(function (v) { return v; });
  }

  var rows = fetchMissing('active', ids, secret);
  if (rows === null) return;
  appendRows(sheet, lastRow, rows, 'Active');
}

/** Same as syncDivisionFromDb() for the Ops Issues tab (A:L). */
function syncDivisionOpsFromDb() {
  var secret = secret_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('Ops Issues');
  if (!sheet) { Logger.log('Division sync: no Ops Issues tab'); return; }
  if (!secret) { Logger.log('Division sync: ' + SECRET_PROP + ' is not set'); return; }

  var lastRow = sheet.getLastRow();
  var ids = [];
  if (lastRow > HEADER_ROW) {
    ids = sheet.getRange(HEADER_ROW + 1, 1, lastRow - HEADER_ROW, 1).getValues()
             .map(function (r) { return String(r[0] || '').trim(); })
             .filter(function (v) { return v; });
  }

  var rows = fetchMissing('ops', ids, secret);
  if (rows === null) return;
  appendRows(sheet, lastRow, rows, 'Ops Issues');
}

/** GET/POST the feed endpoint. Returns the missing rows, or null when it failed (already logged). */
function fetchMissing(tab, ids, secret) {
  var payload = JSON.stringify({ division: division_().division, tab: tab, have: ids });
  var options = {
    method: 'post',                 // POST, not GET: the id list is too long for a URL
    contentType: 'application/json',
    payload: payload,
    headers: { Authorization: 'Bearer ' + secret },
    muteHttpExceptions: true
  };

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(API + '/api/divisions/feed', options);
      var code = res.getResponseCode();
      var json = {};
      try { json = JSON.parse(res.getContentText() || '{}'); } catch (err) { json = { error: res.getContentText().slice(0, 200) }; }

      if (code === 200 && json.ok !== false) return json.rows || [];
      if (code >= 400 && code < 500) { Logger.log('FEED REJECTED: HTTP ' + code + ' ' + (json.error || '')); return null; }
      Logger.log('FEED RETRY: HTTP ' + code + ' (attempt ' + attempt + ')');
    } catch (err) {
      Logger.log('FEED RETRY: ' + err + ' (attempt ' + attempt + ')');
    }
    Utilities.sleep(1000 * attempt);
  }
  Logger.log('FEED FAILED after ' + MAX_ATTEMPTS + ' attempts');
  return null;
}

/**
 * Append rows under the last filled row.
 * insertRows first: getRange() past the current grid throws "Range not found", which is what bites on the
 * first real run when the sheet is still empty.
 */
function appendRows(sheet, lastRow, rows, tabName) {
  if (!rows.length) return;
  var width = rows[0].length;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].length !== width) {
      Logger.log('FEED ABORTED: row ' + i + ' has ' + rows[i].length + ' cells, expected ' + width);
      return;
    }
  }
  var start = lastRow + 1;
  sheet.insertRows(start, rows.length);
  sheet.getRange(start, 1, rows.length, width).setValues(rows);
  Logger.log('APPENDED ' + rows.length + ' row(s) to ' + tabName);
}

// ---------------------------------------------------------------- install / check

/** Run once per sheet. Creates the on-edit trigger and the DB -> sheet timer. */
function installDivisionSync() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.newTrigger('onDivisionEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('syncDivisionFromDb').timeBased().everyMinutes(PULL_MINUTES).create();
  ScriptApp.newTrigger('syncDivisionOpsFromDb').timeBased().everyMinutes(PULL_MINUTES).create();
  Logger.log('Installed for ' + division_().division + ' (' + division_().source + '): on-edit + every ' + PULL_MINUTES + ' min');
}

/** Run once per sheet to undo installDivisionSync(). */
function removeDivisionSync() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'onDivisionEdit' ||
        t.getHandlerFunction() === 'syncDivisionFromDb' ||
        t.getHandlerFunction() === 'syncDivisionOpsFromDb') {
      ScriptApp.deleteTrigger(t);
    }
  });
  Logger.log('Removed division sync triggers for ' + division_().division);
}

/** Logs what is configured. Run this first if anything looks wrong. */
function checkDivisionSetup() {
  var props = PropertiesService.getScriptProperties();
  var detected = division_();
  var division = detected.division;
  var secret = props.getProperty(SECRET_PROP);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  Logger.log('Spreadsheet : ' + ss.getName() + ' (' + ss.getId() + ')');
  Logger.log('Division    : ' + division);
  Logger.log('  detected  : ' + detected.source);
  if (DIVISIONS.indexOf(division) < 0) {
    Logger.log('  WARNING   : "' + division + '" is not one of the 8 divisions the app knows: ' + DIVISIONS.join(', '));
  }
  Logger.log('Secret      : ' + (secret ? 'set (' + secret.length + ' chars)' : 'MISSING - add ' + SECRET_PROP));
  Logger.log('API         : ' + API);

  ['Active', 'Ops Issues'].forEach(function (tab) {
    var sheet = ss.getSheetByName(tab);
    if (!sheet) { Logger.log(tab + ' tab   : MISSING'); return; }
    var width = sheet.getLastColumn();
    var header = width >= 1 ? String(sheet.getRange(1, 1, 1, Math.min(width, 39)).getValues()[0][0] || '') : '';
    Logger.log(tab + ' tab   : ' + sheet.getLastRow() + ' row(s), ' + width + ' col(s), A1="' + header + '"');
  });

  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  Logger.log('Triggers    : ' + (handlers.length ? handlers.join(', ') : 'NONE - run installDivisionSync()'));

  // Header sanity: A1 must be Issue ID, or the layout is not what the app expects.
  var active = ss.getSheetByName(SHEET_TAB);
  if (active && active.getLastColumn() >= 1) {
    var a1 = String(active.getRange(1, 1).getValue() || '').trim();
    if (a1 !== 'Issue ID') Logger.log('WARNING: Active!A1 is "' + a1 + '", expected "Issue ID"');
  }
}

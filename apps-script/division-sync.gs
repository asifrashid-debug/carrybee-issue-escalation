/**
 * Division sheet sync (OSD sub-sheets, one per division).
 *
 * Both directions run on Google's own trigger scheduler, so no Vercel cron and no Hobby-plan limit:
 *
 *   sheet -> DB   onDivisionEdit(e)      on-edit trigger. POSTs the edited Active row to the app, with the
 *                                         indexes of the cells the edit touched.
 *   sheet -> DB   onDivisionOpsEdit(e)   on-edit trigger for the Ops Issues tab (J, K, L, M). The app writes
 *                                         those cells to the OSD master sheet row and the mirrored Ops Issue.
 *   DB -> sheet   syncDivisionFromDb()   time-driven trigger. GETs the missing rows and appends them
 *                                         itself with SpreadsheetApp (internal API: no OAuth service
 *                                         account, no Sheets API quota, no sheet sharing).
 *   DB -> sheet   refreshDivisionFromDb()  fills blank editable cells on existing rows and replaces Q/R/S
 *                                         only with field-level audit evidence newer than that row's AE.
 *                                         All other non-blank differences remain protected and reported.
 *
 * Install, once per division sheet - the same file works on all 8 division sheets unchanged:
 *   1. Paste this file into the sheet's Apps Script editor (Extensions > Apps Script).
 *   2. The division is read from the spreadsheet name. If the name has no division in it, set
 *      DIVISION below or add a DIVISION script property.
 *   3. Project Settings > Script Properties > add  DIVISION_SYNC_SECRET = <DIVISION_SYNC_SECRET from Vercel>
 *   4. Run checkDivisionSetup() and confirm which division it detected.
 *   5. Run installDivisionSync() once and authorise it. This installs the Active webhook trigger,
 *      Ops Issues raise-time trigger, all three timers, and owner-only column protections.
 *   6. Run formatOpsIssueTimestamps() once to change existing Ops Issues B cells from
 *      date-only to date + time. It does not alter the stored values.
 *   7. Run installDivisionRefresh() once to schedule the guarded refresh every 15 minutes. It is
 *      idempotent and will not create a duplicate timer.
 *   7. Run installDivisionOpsEdit() once for the Ops Issues write-back. Do Sylhet first and check
 *      Apps Script > Executions before installing it on the other seven sheets.
 *   8. On an existing install, run installDivisionProtections() once to apply only the protection
 *      rules without reinstalling triggers.
 *
 * To test against a Vercel Preview deployment instead of production, set two script properties on that one
 * sheet: API_URL = the preview URL (covers every call, webhooks included) and VERCEL_BYPASS = the project's
 * Deployment Protection bypass token. Delete both afterwards.
 */

var API = 'https://carrybee-escalation-tracker.vercel.app';
var SHEET_TAB = 'Active';
var OPS_ISSUES_SHEET = 'Ops Issues';
var HEADER_ROW = 1;
var ACTIVE_WIDTH = 39;          // A:AM
var OPS_COL = { RAISE: 2, CONSIGNMENT: 3, MERCHANT: 4, STATUS: 10, PICK_DONE: 17, RESOLVED: 18 };
var OPS_LAST_COL = 18;
var OPS_TIME_FORMAT = 'dd-MMM-yyyy hh:mm AM/PM';
var SECRET_PROP = 'DIVISION_SYNC_SECRET';
var REFRESH_API_PROP = 'REFRESH_API'; // optional Preview URL; refresh and audit calls use it
var API_PROP = 'API_URL'; // optional Preview URL for EVERY call, including the two on-edit webhooks
var REFRESH_RECEIPTS_PREFIX = 'DIVISION_REFRESH_RECEIPTS_'; // pending OSD -> sheet audit receipts (no secret)
var VERCEL_BYPASS_PROP = 'VERCEL_BYPASS'; // optional Vercel Preview Deployment Protection bypass token
var DIVISION_PROP = 'DIVISION';
var DIVISION = 'Sylhet';        // fallback only, used when no division is found in the name
var PULL_MINUTES = 15;          // time-driven cadence for DB -> sheet
var MAX_ATTEMPTS = 3;

// Owner-only protected columns. External editors keep access only to Active Q:T and AA:AB,
// and Ops Issues C:H. The owner and owner-run sync scripts can still write every cell.
var DIVISION_PROTECTION_PREFIX = 'Division sync protected columns';
var DIVISION_PROTECTED_RANGES = {
  Active: ['A:P', 'U:Z', 'AC:AM'],
  'Ops Issues': ['A:B', 'I:R']
};

// Every division this sync covers. Used to read the division off the spreadsheet name.
var DIVISIONS = ['Sylhet', 'Rangpur', 'Rajshahi', 'Mymensingh', 'Khulna', 'Meghna', 'Barishal', 'Dhaka'];

// Approved Ops Issues dropdowns (columns E and F). Keep in sync with data/ops_categories.json.
var OPS_CATEGORIES = ['Entry Issue', 'Forcefully Taken', 'Pickup Issue', 'Product Issue', 'Return Issue', 'Unprofessional Behave'];
var OPS_CATEGORY_SUBCATEGORIES = {
  'Entry Issue': ['Delay Entry', 'No Entry'],
  'Forcefully Taken': ['Product Issue', 'Merchant misbehaved with customer'],
  'Pickup Issue': ['Pickup Delay', 'Merchant not providing approval', 'Merchant not responding to calls'],
  'Product Issue': ['Unethical Product', 'Illegal Product', 'Bulk Parcel'],
  'Return Issue': ['Fake Customer', 'Wrong address', 'Customer Unreachable', 'QC done for return', 'Product Issue'],
  'Unprofessional Behave': ['Misbehave from merchant', 'Misbehave from POC', 'Unethical request by merchant']
};
// Set from Supabase hub_master by scripts/sync-ops-category-dropdowns.mjs. The installer
// replaces this placeholder with the active OSD hubs for this sheet's division.
var OPS_HUB_NAMES = [];
var OPS_CATEGORY_LISTS_SHEET = 'Ops Category Lists';
var OPS_SUBCATEGORY_FORMULA = '=IFERROR(INDIRECT("OPS_SUB_"&SUBSTITUTE(UPPER(INDEX($E:$E,ROW()))," ","_")),INDIRECT("OPS_SUB_EMPTY"))';

// Owner edits that trigger sheet -> DB sync on Active: Q,R,S,T (responses), V,W (ISSUE STATUS,
// Remarks), AA,AB,AC (Ops Status, Validation, Issue Category). Protected columns remain
// owner-editable; external editors are blocked by the owner-only protected ranges below.
var EDIT_COLS = [17, 18, 19, 20, 22, 23, 27, 28, 29];

// Ops Issues tab (A:M): J Issue Status, K Validation, L KAM Feedback, M Team Lead Feedback are writable.
// N (Response Within), O and P (SLA) are formulas and Q, R are hidden helpers; never sent, never written.
// A team lead's edit here is written by the app to the OSD master sheet row and to the mirrored Ops Issue.
var OPS_TAB = 'Ops Issues';
var OPS_WIDTH = 13;
var OPS_EDIT_COLS = [10, 11, 12, 13];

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

/**
 * Production Vercel API by default. Set the API_URL script property to point every call - including the
 * two on-edit webhooks, which REFRESH_API does not cover - at a Preview deployment for a test. Delete the
 * property afterwards, or the sheet keeps posting to a deployment that Vercel will retire.
 */
function api_() {
  var prop = PropertiesService.getScriptProperties().getProperty(API_PROP);
  if (!prop) return API;
  var base = String(prop).replace(/\/+$/, '');
  if (base.indexOf('.workers.dev') >= 0) {
    Logger.log('Ignoring legacy Cloudflare ' + API_PROP + '; using ' + API);
    return API;
  }
  Logger.log(API_PROP + ' override active: ' + base);
  return base;
}

/** Optional Preview override. Never fall back to the retired Cloudflare Worker. */
function refreshApi_() {
  var prop = PropertiesService.getScriptProperties().getProperty(REFRESH_API_PROP);
  var base = prop ? String(prop).replace(/\/+$/, '') : API;
  if (base.indexOf('.workers.dev') >= 0) {
    Logger.log('Ignoring legacy Cloudflare REFRESH_API; using ' + API);
    return API;
  }
  return base;
}

/**
 * Auth headers for every app call: the division secret as a Bearer token, plus the Vercel Deployment
 * Protection bypass when VERCEL_BYPASS is set. The bypass token is never logged. A Preview deployment
 * needs it, because Vercel otherwise answers the trigger with its login page instead of running the route.
 */
function authHeaders_(secret) {
  var headers = { Authorization: 'Bearer ' + secret };
  var bypass = PropertiesService.getScriptProperties().getProperty(VERCEL_BYPASS_PROP);
  if (bypass) headers['x-vercel-protection-bypass'] = bypass;
  return headers;
}

// ---------------------------------------------------------------- sheet -> DB

/** Installable on-edit trigger. Only writable columns are sent; other edits are logged and ignored. */
function onDivisionEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_TAB) return;
  var row = e.range.getRow();
  if (row <= HEADER_ROW) return;
  // Which editable cells this event touched. A paste across read-only columns sends nothing.
  var changed = changedCols_(e.range, EDIT_COLS);
  if (!changed.length) return;

  var secret = secret_();
  if (!secret) { Logger.log('Division sync: ' + SECRET_PROP + ' is not set'); return; }

  var values = sheet.getRange(row, 1, 1, ACTIVE_WIDTH).getValues()[0];
  var issueId = String(values[0] || '').trim();
  if (!issueId) return;

  sendRow(issueId, row, values, secret, changed);
}

/** Installable on-edit trigger for the Ops Issues tab: J, K, L and M only. */
function onDivisionOpsEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== OPS_TAB) return;
  var row = e.range.getRow();
  if (row <= HEADER_ROW) return;
  var changed = changedCols_(e.range, OPS_EDIT_COLS);
  if (!changed.length) return;

  var secret = secret_();
  if (!secret) { Logger.log('Division sync: ' + SECRET_PROP + ' is not set'); return; }

  var values = sheet.getRange(row, 1, 1, OPS_WIDTH).getValues()[0];
  var issueId = String(values[0] || '').trim();
  if (!issueId) return;

  sendOpsRow(issueId, row, values, secret, changed);
}

/**
 * 0-based indexes of the writable columns inside an edited range.
 * getLastColumn() covers a paste or a fill across several cells; a single-cell edit reports one index.
 * The app uses them to write back only the cells this edit touched.
 */
function changedCols_(range, editCols) {
  var first = range.getColumn();
  var last = typeof range.getLastColumn === 'function' ? range.getLastColumn() : first;
  var out = [];
  for (var c = first; c <= last; c++) {
    if (editCols.indexOf(c) >= 0) out.push(c - 1);
  }
  return out;
}

function filledValue_(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/**
 * Pure Ops Issues timestamp rule. rowVals is indexed by 1-based column number.
 * B is the only authoritative sheet timestamp; Q:R helpers are deprecated and
 * must never be created. Existing helper values, if any, are preserved.
 */
function divisionOpsStampsForRow_(rowVals, now) {
  var out = {};
  if (!filledValue_(rowVals[OPS_COL.RAISE]) &&
      (filledValue_(rowVals[OPS_COL.CONSIGNMENT]) || filledValue_(rowVals[OPS_COL.MERCHANT]))) {
    out[OPS_COL.RAISE] = now;
  }
  return out;
}

/**
 * Deprecated compatibility shim retained for older callers. It returns only
 * missing Q:R helper timestamps implied by status; it never changes B or an
 * existing Q:R value. The active on-edit trigger does not call this shim, and
 * division SLA values now come from the DB in N:P.
 */
function divisionOpsLegacyStampsForRow_(rowVals, now) {
  var out = {};
  var raiseNow = filledValue_(rowVals[OPS_COL.RAISE]) ? rowVals[OPS_COL.RAISE] : now;
  var status = filledValue_(rowVals[OPS_COL.STATUS]) ? String(rowVals[OPS_COL.STATUS]).trim() : '';
  if (raiseNow && status !== '' && status !== 'Raised') {
    if (!filledValue_(rowVals[OPS_COL.PICK_DONE])) out[OPS_COL.PICK_DONE] = now;
    if ((status === 'Resolved' || status === 'Not Resolved') && !filledValue_(rowVals[OPS_COL.RESOLVED])) {
      out[OPS_COL.RESOLVED] = now;
    }
  }
  return out;
}

/** Installable on-edit trigger for Ops Issues timestamps on division sheets. */
function divisionOpsIssuesOnEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== OPS_ISSUES_SHEET) return;
  var r0 = e.range.getRow();
  var r1 = e.range.getLastRow();
  if (r0 < 2) return;
  var cLo = e.range.getColumn();
  var cHi = e.range.getLastColumn();
  var relevant = [OPS_COL.CONSIGNMENT, OPS_COL.MERCHANT, OPS_COL.STATUS];
  var touches = relevant.some(function (c) { return c >= cLo && c <= cHi; });
  if (!touches) return;

  var now = new Date();
  var n = r1 - r0 + 1;
  var data = sheet.getRange(r0, 1, n, OPS_LAST_COL).getValues();
  for (var i = 0; i < n; i++) {
    var rowVals = {};
    for (var c = 1; c <= OPS_LAST_COL; c++) rowVals[c] = data[i][c - 1];
    var stamps = divisionOpsStampsForRow_(rowVals, now);
    Object.keys(stamps).forEach(function (c) {
      var cell = sheet.getRange(r0 + i, Number(c));
      cell.setValue(stamps[c]);
      cell.setNumberFormat(OPS_TIME_FORMAT);
    });
    // Also normalise an existing raise time on the edited row; older division
    // sheets used a date-only format even when the value contained a time.
    if (filledValue_(rowVals[OPS_COL.RAISE])) {
      sheet.getRange(r0 + i, OPS_COL.RAISE).setNumberFormat(OPS_TIME_FORMAT);
    }
    // Status edits still only repair a missing B timestamp. Q:R are deprecated
    // and are never created, cleared, or normalized by this trigger.
  }
}

/** One-time repair: show existing B values as date + time, without changing them. */
function formatOpsIssueTimestamps() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(OPS_ISSUES_SHEET);
  if (!sheet) throw new Error(OPS_ISSUES_SHEET + ' tab not found');
  var rows = Math.max(1, sheet.getMaxRows() - 1);
  sheet.getRange(2, OPS_COL.RAISE, rows, 1).setNumberFormat(OPS_TIME_FORMAT);
  Logger.log('Formatted Ops Issues B as date + time through row ' + sheet.getMaxRows());
}

/** POST one Active row to the app, with retry. The whole row is sent so a multi-cell paste is one request. */
function sendRow(issueId, row, values, secret, changed) {
  var payload = { secret: secret, division: division_().division, row: row, values: values };
  if (changed && changed.length) payload.changed = changed;
  return postToApp_('/api/webhook/division-sheet', payload, SHEET_TAB + ' row ' + row + ' [' + issueId + ']', secret, function (json) {
    return (json.changes || 0) + ' change(s)' + (json.conflicts ? ', ' + json.conflicts + ' conflict(s)' : '');
  });
}

/** POST one Ops Issues row (A:M) to the app, with retry. */
function sendOpsRow(issueId, row, values, secret, changed) {
  var payload = { secret: secret, division: division_().division, row: row, values: values };
  if (changed && changed.length) payload.changed = changed;
  return postToApp_('/api/webhook/division-ops', payload, OPS_TAB + ' row ' + row + ' [' + issueId + ']', secret, function (json) {
    return (json.applied || 0) + ' change(s)' +
           (json.blocked && json.blocked.length ? ', ' + json.blocked.length + ' rejected' : '') +
           (json.mirror_error ? ', mirror error: ' + json.mirror_error : '');
  });
}

/** The reason a rejected response gives: its error message, or the cells the app refused and why. */
function rejectedText_(json) {
  if (json.error) return json.error;
  if (json.blocked && json.blocked.length) {
    return json.blocked.map(function (b) { return (b.cell || b.field) + ': ' + b.error; }).join('; ');
  }
  return '';
}

/**
 * One POST to the app with retry, shared by both on-edit triggers.
 * summarize(json) turns an accepted response into the log line for that tab.
 */function postToApp_(path, payload, label, secret, summarize) {
  var options = {
    method: 'post',
    contentType: 'application/json',
    headers: authHeaders_(secret),
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(api_() + path, options);
      var code = res.getResponseCode();
      var json = {};
      try { json = JSON.parse(res.getContentText() || '{}'); } catch (err) { json = { error: res.getContentText().slice(0, 200) }; }

      if (code === 200) {
        if (json.ok === false) { Logger.log('REJECTED ' + label + ': ' + rejectedText_(json)); return false; }
        if (json.skipped) { Logger.log('SKIPPED ' + label + ': ' + json.skipped); return true; }
        Logger.log('SYNCED ' + label + ': ' + summarize(json));
        return true;
      }
      if (code >= 400 && code < 500) { Logger.log('REJECTED ' + label + ': HTTP ' + code + ' ' + rejectedText_(json)); return false; }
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

/** Same as syncDivisionFromDb() for the Ops Issues tab (A:P, with static N:P values). */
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
      var res = UrlFetchApp.fetch(api_() + '/api/divisions/feed', options);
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

// ---------------------------------------------------------------- existing-row refresh (blank fills + guarded Q/R/S)

/** Normalize an AE Date to the exact Dhaka text the API and conflict guard compare. */
function refreshBaseline_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, 'Asia/Dhaka', 'dd-MMM-yyyy h:mm a');
  }
  return String(value === null || value === undefined ? '' : value).trim();
}

function refreshText_(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

/** Collect Active A:AF for rows that have an Issue ID. */
function refreshContext_() {
  var secret = secret_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_TAB);
  if (!sheet) { Logger.log('Division refresh: no ' + SHEET_TAB + ' tab'); return null; }
  if (!secret) { Logger.log('Division refresh: ' + SECRET_PROP + ' is not set'); return null; }

  var lastRow = sheet.getLastRow();
  var rows = [];
  if (lastRow > HEADER_ROW) {
    var values = sheet.getRange(HEADER_ROW + 1, 1, lastRow - HEADER_ROW, 32).getValues();
    for (var i = 0; i < values.length; i++) {
      var issueId = String(values[i][0] || '').trim();
      if (issueId) {
        values[i][30] = refreshBaseline_(values[i][30]);
        rows.push({ row: HEADER_ROW + 1 + i, values: values[i] });
      }
    }
  }
  if (rows.length > 2000) {
    Logger.log('Division refresh: ' + rows.length + ' rows exceeds the 2000-row request limit');
    return null;
  }
  return { sheet: sheet, secret: secret, rows: rows, division: division_().division };
}

/** POST the current rows to the refresh planner. Writes nothing; returns the plan or null. */
function fetchRefresh_(rows, secret, division) {
  var options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ secret: secret, division: division, rows: rows }),
    headers: authHeaders_(secret),
    muteHttpExceptions: true
  };

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(refreshApi_() + '/api/divisions/refresh', options);
      var code = res.getResponseCode();
      var json = {};
      try { json = JSON.parse(res.getContentText() || '{}'); } catch (err) { json = { error: res.getContentText().slice(0, 200) }; }
      if (code === 200 && json.ok !== false) return json;
      if (code >= 400 && code < 500) {
        Logger.log('REFRESH REJECTED: HTTP ' + code + ' ' + (json.error || ''));
        return null;
      }
      Logger.log('REFRESH RETRY: HTTP ' + code + ' (attempt ' + attempt + ')');
    } catch (err) {
      Logger.log('REFRESH RETRY: ' + err + ' (attempt ' + attempt + ')');
    }
    Utilities.sleep(1000 * attempt);
  }
  Logger.log('REFRESH FAILED after ' + MAX_ATTEMPTS + ' attempts');
  return null;
}

/** Rows the planner refused because Division (Z) was blank. These need metadata repair, not a response write. */
function refreshBlankDivisionRows_(json) {
  return ((json && json.skipped_rows) || []).filter(function (s) {
    return s && s.reason === 'blank_division';
  });
}

/** Make metadata gaps visible in both preview and scheduled-refresh logs. */
function logRefreshBlankDivisionRows_(json, prefix) {
  var rows = refreshBlankDivisionRows_(json);
  if (!rows.length) return;
  Logger.log(prefix + ': ' + rows.length + ' row(s) skipped because Division (Z) is blank');
  rows.slice(0, 100).forEach(function (s) {
    Logger.log('  row ' + s.row + ' [' + s.issue_id + ']: blank Division (Z)');
  });
  if (rows.length > 100) Logger.log('  ... ' + (rows.length - 100) + ' more blank-Division row(s)');
}

/** Preview only: asks the app what would fill/overwrite and writes nothing. */
function previewDivisionRefresh() {
  var ctx = refreshContext_();
  if (!ctx) return null;
  if (!ctx.rows.length) { Logger.log('REFRESH PREVIEW: no issue rows'); return { ok: true, updates: [], differs: [], skipped: 0 }; }

  var json = fetchRefresh_(ctx.rows, ctx.secret, ctx.division);
  if (!json) return null;
  var updates = json.updates || [];
  var differs = json.differs || [];
  var cells = 0;
  var overwrites = 0;
  updates.forEach(function (u) {
    (u.cells || []).forEach(function (c) { cells++; if (c.overwrite) overwrites++; });
  });
  Logger.log('REFRESH PREVIEW ' + ctx.division + ': ' + updates.length + ' row(s), ' + cells +
             ' cell(s), ' + overwrites + ' guarded Q/R/S overwrite(s), ' + differs.length +
             ' protected difference(s), ' + (json.skipped || 0) + ' skipped');
  logRefreshBlankDivisionRows_(json, 'REFRESH PREVIEW ' + ctx.division);
  updates.forEach(function (u) {
    Logger.log('  row ' + u.row + ' [' + u.issue_id + ']: ' + (u.cells || []).map(function (c) {
      return (c.overwrite ? 'OVERWRITE ' : 'fill ') + c.col + (c.overwrite ? ' [' + c.from + ' -> ' + c.value + ']' : '');
    }).join('; '));
  });
  differs.forEach(function (d) {
    Logger.log('  row ' + d.row + ' [' + d.issue_id + ']: keeps sheet value for ' + d.field);
  });
  return json;
}

function refreshPending_() {
  var props = PropertiesService.getDocumentProperties();
  var all = props.getProperties();
  var keys = Object.keys(all).filter(function (k) { return k.indexOf(REFRESH_RECEIPTS_PREFIX) === 0; });
  if (!keys.length) return { receipts: [], stamps: [] };
  var receipts = [];
  var stamps = [];
  try {
    keys.forEach(function (key) {
      var item = JSON.parse(all[key]);
      var match = /_([rs])(\d+)$/.exec(key);
      if (!match) return;
      item._order = Number(match[2]);
      (match[1] === 'r' ? receipts : stamps).push(item);
    });
    receipts.sort(function (a, b) { return a._order - b._order; });
    stamps.sort(function (a, b) { return a._order - b._order; });
    receipts.forEach(function (r) { delete r._order; });
    stamps.forEach(function (s) { delete s._order; });
    return { receipts: receipts, stamps: stamps };
  } catch (err) {
    Logger.log('REFRESH: cannot parse pending audit receipts; leaving them untouched');
    return null;
  }
}

function saveRefreshPending_(pending) {
  var props = PropertiesService.getDocumentProperties();
  var old = props.getProperties();
  Object.keys(old).forEach(function (key) {
    if (key.indexOf(REFRESH_RECEIPTS_PREFIX) === 0) props.deleteProperty(key);
  });
  // One property per item avoids the per-property size limit on long division notes.
  (pending.receipts || []).forEach(function (r, i) {
    props.setProperty(REFRESH_RECEIPTS_PREFIX + 'r' + i, JSON.stringify(r));
  });
  (pending.stamps || []).forEach(function (s, i) {
    props.setProperty(REFRESH_RECEIPTS_PREFIX + 's' + i, JSON.stringify(s));
  });
}

function fetchRefreshCommit_(ctx, pending) {
  var options = {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ division: ctx.division, receipts: pending.receipts }),
    headers: authHeaders_(ctx.secret)
  };
  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(refreshApi_() + '/api/divisions/refresh/commit', options);
      var code = res.getResponseCode();
      var json = {};
      try { json = JSON.parse(res.getContentText() || '{}'); } catch (err) { json = {}; }
      if (code === 200 && json.ok !== false) return json;
      if (code >= 400 && code < 500) {
        Logger.log('REFRESH AUDIT REJECTED: HTTP ' + code + ' ' + (json.error || ''));
        return false;
      }
      Logger.log('REFRESH AUDIT RETRY: HTTP ' + code + ' (attempt ' + attempt + ')');
    } catch (err) {
      Logger.log('REFRESH AUDIT RETRY: ' + err + ' (attempt ' + attempt + ')');
    }
    Utilities.sleep(1000 * attempt);
  }
  return false;
}

function refreshStampStillCurrent_(sheet, stamp) {
  var ad = sheet.getRange(stamp.row, 30);
  var ae = sheet.getRange(stamp.row, 31);
  return !ad.getFormula() && !ae.getFormula() &&
    refreshText_(ad.getValue()) === refreshText_(stamp.baseline_ad) &&
    refreshBaseline_(ae.getValue()) === refreshText_(stamp.baseline_ae);
}

function writeRefreshStamp_(sheet, stamp) {
  if (!refreshStampStillCurrent_(sheet, stamp)) return false;
  sheet.getRange(stamp.row, 30).setValue(String(stamp.row_version));
  sheet.getRange(stamp.row, 31).setValue(stamp.stamp);
  return true;
}

/** Retry audit receipts left by an earlier failed commit, then apply their guarded stamps. */
function flushRefreshReceipts_(ctx) {
  var pending = refreshPending_();
  if (pending === null) return false;
  if (!pending.receipts.length) {
    var stamped = 0;
    pending.stamps.forEach(function (s) { if (writeRefreshStamp_(ctx.sheet, s)) stamped++; });
    if (pending.stamps.length) saveRefreshPending_({ receipts: [], stamps: [] });
    return true;
  }
  var result = fetchRefreshCommit_(ctx, pending);
  if (!result) return false;
  var rejected = (result.skipped || []).filter(function (s) { return s.reason !== 'already_recorded'; });
  if (rejected.length) {
    // The DB moved after planning. Drop only those stale receipts, keep their AE baseline, and let
    // the next refresh plan again from the newer DB value instead of blocking forever.
    pending.receipts = pending.receipts.filter(function (r) {
      return !rejected.some(function (x) {
        return x.issue_id === r.issue_id && x.row === r.row && x.field === r.field;
      });
    });
    pending.stamps = pending.stamps.filter(function (s) {
      return !rejected.some(function (x) { return x.row === s.row; });
    });
    saveRefreshPending_(pending);
    Logger.log('REFRESH AUDIT: ' + rejected.length + ' stale receipt(s) discarded; baseline unchanged');
    return false;
  }
  var stamped = 0;
  pending.stamps.forEach(function (s) { if (writeRefreshStamp_(ctx.sheet, s)) stamped++; });
  saveRefreshPending_({ receipts: [], stamps: [] });
  Logger.log('REFRESH AUDIT: recorded ' + pending.receipts.length + ' overwrite(s); stamped ' + stamped + ' row(s)');
  return true;
}

function refreshRowStillCurrent_(sheet, update) {
  var a = sheet.getRange(update.row, 1);
  var z = sheet.getRange(update.row, 26);
  var ad = sheet.getRange(update.row, 30);
  var ae = sheet.getRange(update.row, 31);
  return !a.getFormula() && !z.getFormula() && !ad.getFormula() && !ae.getFormula() &&
    refreshText_(a.getValue()) === refreshText_(update.issue_id) &&
    refreshText_(z.getValue()) === refreshText_(update.division) &&
    refreshText_(ad.getValue()) === refreshText_(update.baseline_ad) &&
    refreshBaseline_(ae.getValue()) === refreshText_(update.baseline_ae);
}

/** Fill blanks, and overwrite Q/R/S only when the planner supplied field-level post-AE evidence. */
function refreshDivisionFromDb() {
  var ctx = refreshContext_();
  if (!ctx) return null;
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) { Logger.log('REFRESH: another refresh is running'); return null; }
  try {
    if (!flushRefreshReceipts_(ctx)) {
      Logger.log('REFRESH: pending audit commit is still failing; no new writes attempted');
      return null;
    }
    if (!ctx.rows.length) { Logger.log('REFRESH: no issue rows'); return { ok: true, filledRows: 0, filledCells: 0 }; }

    var json = fetchRefresh_(ctx.rows, ctx.secret, ctx.division);
    if (!json) return null;
    var updates = json.updates || [];
    var differs = json.differs || [];
    logRefreshBlankDivisionRows_(json, 'REFRESH ' + ctx.division);
    var diffRows = {};
    differs.forEach(function (d) { diffRows[d.row] = true; });

    var filledRows = 0;
    var filledCells = 0;
    var overwrittenCells = 0;
    var blockedCells = 0;
    var stampedRows = 0;
    updates.forEach(function (u) {
      u.division = ctx.division;
      var cells = u.cells || [];
      var blockedHere = false;
      // Preflight the whole row: a stale cell, formula, Issue ID, Division, AD or AE blocks every write.
      cells.forEach(function (c) {
        var range = ctx.sheet.getRange(u.row, c.col);
        var current = refreshText_(range.getValue());
        var expected = c.overwrite ? refreshText_(c.expected) : '';
        if (range.getFormula() || current !== expected ||
            (c.overwrite && [17, 18, 19].indexOf(Number(c.col)) < 0)) {
          blockedHere = true;
          blockedCells++;
        }
      });
      if (blockedHere || !refreshRowStillCurrent_(ctx.sheet, u)) {
        if (!blockedHere) blockedCells++;
        Logger.log('REFRESH GUARD: row ' + u.row + ' changed since planning; no cells written');
        return;
      }

      var receipts = [];
      cells.forEach(function (c) {
        var range = ctx.sheet.getRange(u.row, c.col);
        var current = refreshText_(range.getValue());
        var expected = c.overwrite ? refreshText_(c.expected) : '';
        if (range.getFormula() || current !== expected || !refreshRowStillCurrent_(ctx.sheet, u)) {
          throw new Error('row ' + u.row + ' changed during refresh');
        }
        if (c.overwrite) {
          receipts.push({
            issue_id: u.issue_id, row: u.row, field: c.field,
            old_value: current, new_value: c.value, row_version: u.db_row_version
          });
        }
        range.setValue(c.value);
        filledCells++;
        if (c.overwrite) overwrittenCells++;
      });
      filledRows++;

      if (receipts.length) {
        // Persist the receipt before asking the app to audit it. A failed commit is retried by the
        // next refresh, and AD/AE do not advance until that audit has been recorded.
        var pending = refreshPending_();
        if (pending === null) throw new Error('pending receipt state is unreadable');
        pending.receipts = pending.receipts.concat(receipts);
        if (u.stamp && !diffRows[u.row]) {
          pending.stamps.push({
            row: u.row, row_version: u.row_version, stamp: u.stamp,
            baseline_ad: u.baseline_ad, baseline_ae: u.baseline_ae
          });
        }
        saveRefreshPending_(pending);
        if (!flushRefreshReceipts_(ctx)) {
          Logger.log('REFRESH AUDIT: row ' + u.row + ' written; receipt pending, baseline unchanged');
          return;
        }
        if (u.stamp && !diffRows[u.row]) stampedRows++;
      } else if (u.stamp && !diffRows[u.row]) {
        if (writeRefreshStamp_(ctx.sheet, {
          row: u.row, row_version: u.row_version, stamp: u.stamp,
          baseline_ad: u.baseline_ad, baseline_ae: u.baseline_ae
        })) stampedRows++;
      }
    });

    // DB-owned cells: Y only where blank; AG:AI are derived SLA values; AK:AM mirror
    // the per-layer response timestamps stored on escalations.
    var derivedRows = 0;
    (json.derived || []).forEach(function (d) {
      if (!d || !d.row) return;
      if (d.y) {
        var yRange = ctx.sheet.getRange(d.row, 25);
        if (refreshText_(yRange.getValue()) === '' && !yRange.getFormula()) yRange.setValue(d.y);
      }
      if (d.cells && d.cells.length === 3) {
        ctx.sheet.getRange(d.row, 33, 1, 3).setValues([d.cells]);
      }
      if (d.layer_times && d.layer_times.length === 3) {
        ctx.sheet.getRange(d.row, 37, 1, 3).setValues([d.layer_times]);
      }
      derivedRows++;
    });

    Logger.log('REFRESH ' + ctx.division + ': derived AG:AI on ' + derivedRows + ' row(s)');
    Logger.log('REFRESH ' + ctx.division + ': filled ' + filledCells + ' cell(s) on ' + filledRows +
             ' row(s), including ' + overwrittenCells + ' audited Q/R/S overwrite(s); stamped ' + stampedRows +
             '; blocked ' + blockedCells + '; differences ' + differs.length + '; skipped ' + (json.skipped || 0));
    return { ok: true, filledRows: filledRows, filledCells: filledCells, overwrittenCells: overwrittenCells,
             blockedCells: blockedCells, stampedRows: stampedRows, differences: differs.length, skipped: json.skipped || 0,
             blankDivisionRows: refreshBlankDivisionRows_(json).length };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- install / check

function opsCategoryListValues_() {
  var max = 0;
  OPS_CATEGORIES.forEach(function (category) {
    max = Math.max(max, OPS_CATEGORY_SUBCATEGORIES[category].length);
  });
  var rows = [OPS_CATEGORIES.slice()];
  for (var i = 0; i < max; i++) {
    rows.push(OPS_CATEGORIES.map(function (category) {
      return OPS_CATEGORY_SUBCATEGORIES[category][i] || '';
    }));
  }
  return rows;
}

function opsSubcategoryRangeName_(category) {
  return 'OPS_SUB_' + category.toUpperCase().replace(/ /g, '_');
}

function opsNamedRangeDefinitions_() {
  var definitions = OPS_CATEGORIES.map(function (category, columnIndex) {
    return {
      name: opsSubcategoryRangeName_(category),
      startRowIndex: 1,
      endRowIndex: OPS_CATEGORY_SUBCATEGORIES[category].length + 1,
      startColumnIndex: columnIndex,
      endColumnIndex: columnIndex + 1
    };
  });
  definitions.push({
    name: 'OPS_SUB_EMPTY', startRowIndex: 0, endRowIndex: 1,
    startColumnIndex: OPS_CATEGORIES.length, endColumnIndex: OPS_CATEGORIES.length + 1
  });
  return definitions;
}

/**
 * Apply the approved Ops Issues dropdowns to E:F and H, rows 2-5000 (or the
 * current grid height, whichever is larger). OPS_HUB_NAMES must contain the active
 * OSD hubs for this sheet's division; an empty list fails closed.
 * Requires the Google Sheets API advanced service (Services > Sheets API), because
 * SpreadsheetApp's DataValidationBuilder cannot express a formula-based list.
 */
function installOpsCategoryDropdowns() {
  if (typeof Sheets === 'undefined') {
    throw new Error('Enable the Google Sheets API advanced service (Services > Sheets API), then run this again.');
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('Ops Issues');
  if (!sheet) throw new Error('Ops Issues tab not found');
  if (!OPS_HUB_NAMES.length) throw new Error('No active OSD hubs configured. Run scripts/sync-ops-category-dropdowns.mjs first.');
  var lastRow = Math.max(5000, sheet.getMaxRows());
  if (sheet.getMaxRows() < lastRow) sheet.insertRowsAfter(sheet.getMaxRows(), lastRow - sheet.getMaxRows());

  var helper = ss.getSheetByName(OPS_CATEGORY_LISTS_SHEET);
  if (!helper) helper = ss.insertSheet(OPS_CATEGORY_LISTS_SHEET);
  var values = opsCategoryListValues_();
  if (helper.getMaxRows() < values.length) helper.insertRowsAfter(helper.getMaxRows(), values.length - helper.getMaxRows());
  if (!helper.isSheetHidden()) helper.hideSheet();
  helper.getRange(1, 1, values.length, values[0].length).setValues(values);
  helper.getRange(1, OPS_CATEGORIES.length + 1).clearContent(); // G1: empty/unknown-category fallback

  var existingNamedRanges = ss.getNamedRanges();
  opsNamedRangeDefinitions_().forEach(function (definition) {
    var range = helper.getRange(
      definition.startRowIndex + 1,
      definition.startColumnIndex + 1,
      definition.endRowIndex - definition.startRowIndex,
      definition.endColumnIndex - definition.startColumnIndex
    );
    var existing = null;
    for (var i = 0; i < existingNamedRanges.length; i++) {
      if (existingNamedRanges[i].getName() === definition.name) { existing = existingNamedRanges[i]; break; }
    }
    if (existing) existing.setRange(range);
    else ss.setNamedRange(definition.name, range);
  });

  var sheetId = sheet.getSheetId();
  var categoryRule = {
    condition: {
      type: 'ONE_OF_LIST',
      values: OPS_CATEGORIES.map(function (value) { return { userEnteredValue: value }; })
    },
    inputMessage: 'Select an approved Ops issue category.',
    showCustomUi: true,
    strict: true
  };
  var subcategoryRule = {
    condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: OPS_SUBCATEGORY_FORMULA }] },
    inputMessage: 'Select a category in column E, then choose one of its sub-categories.',
    showCustomUi: true,
    strict: true
  };
  var hubRule = {
    condition: {
      type: 'ONE_OF_LIST',
      values: OPS_HUB_NAMES.map(function (value) { return { userEnteredValue: value }; })
    },
    inputMessage: 'Choose an active ' + division_().division + ' OSD hub.',
    showCustomUi: true,
    strict: true
  };
  Sheets.Spreadsheets.batchUpdate({
    requests: [
      {
        setDataValidation: {
          range: { sheetId: sheetId, startRowIndex: 1, endRowIndex: lastRow, startColumnIndex: 4, endColumnIndex: 5 },
          rule: categoryRule
        }
      },
      {
        setDataValidation: {
          range: { sheetId: sheetId, startRowIndex: 1, endRowIndex: lastRow, startColumnIndex: 5, endColumnIndex: 6 },
          rule: subcategoryRule
        }
      },
      {
        setDataValidation: {
          range: { sheetId: sheetId, startRowIndex: 1, endRowIndex: lastRow, startColumnIndex: 7, endColumnIndex: 8 },
          rule: hubRule
        }
      }
    ]
  }, ss.getId());
  Logger.log('Installed Ops Issues dropdowns on E:F and H, rows 2-' + lastRow + ' (' + OPS_HUB_NAMES.length + ' active OSD hubs)');
}

function divisionProtectionDescription_(tab, a1) {
  return DIVISION_PROTECTION_PREFIX + ': ' + tab + '!' + a1;
}

function divisionManagedProtection_(protection) {
  return String(protection.getDescription() || '').indexOf(DIVISION_PROTECTION_PREFIX) === 0;
}

/** Keep the sheet owner as the only editor; domain/group/user grants are removed. */
function ownerOnlyProtection_(protection, ownerEmail) {
  protection.setWarningOnly(false);
  protection.setDomainEdit(false);
  var owner = String(ownerEmail || '').trim().toLowerCase();
  var editors = protection.getEditors();
  var hasOwner = false;
  for (var i = 0; i < editors.length; i++) {
    var email = String(editors[i].getEmail() || '').trim().toLowerCase();
    if (owner && email === owner) hasOwner = true;
    else protection.removeEditor(editors[i]);
  }
  if (owner && !hasOwner) protection.addEditor(ownerEmail);
}

/**
 * Idempotently install owner-only protections on the columns external editors must not change.
 * Existing protections created by this function are updated in place; unrelated protections are
 * left alone. Run as the spreadsheet owner.
 */
function installDivisionProtections() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var owner = ss.getOwner();
  var ownerEmail = owner ? owner.getEmail() : '';
  if (!ownerEmail) throw new Error('Could not determine the spreadsheet owner');

  var installed = [];
  var tabs = Object.keys(DIVISION_PROTECTED_RANGES);
  for (var t = 0; t < tabs.length; t++) {
    var tab = tabs[t];
    var sheet = ss.getSheetByName(tab);
    if (!sheet) throw new Error(tab + ' tab not found');
    var existing = sheet.getProtections();
    var ranges = DIVISION_PROTECTED_RANGES[tab];
    for (var r = 0; r < ranges.length; r++) {
      var a1 = ranges[r];
      var description = divisionProtectionDescription_(tab, a1);
      var matches = existing.filter(function (p) { return p.getDescription() === description; });
      var exact = existing.filter(function (p) {
        return p.getRange().getA1Notation() === a1 && matches.indexOf(p) < 0;
      });
      if (exact.length) {
        throw new Error('An unmanaged protection already exists for ' + tab + '!' + a1 + '; rename or remove it before installing division protections');
      }
      if (matches.length > 1) {
        for (var d = 1; d < matches.length; d++) matches[d].remove();
      }
      var protection = matches[0];
      if (!protection) {
        protection = sheet.getRange(a1).protect();
        protection.setDescription(description);
      } else if (protection.getRange().getA1Notation() !== a1) {
        throw new Error('Managed protection for ' + tab + '!' + a1 + ' has an unexpected range: ' + protection.getRange().getA1Notation());
      }
      ownerOnlyProtection_(protection, ownerEmail);
      installed.push(tab + '!' + a1);
    }
  }
  Logger.log('Owner-only protections installed: ' + installed.join(', '));
  return installed;
}

/** Remove only protections created by installDivisionProtections(). */
function removeDivisionProtections() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var removed = [];
  [SHEET_TAB, OPS_ISSUES_SHEET].forEach(function (tab) {
    var sheet = ss.getSheetByName(tab);
    if (!sheet) return;
    sheet.getProtections().forEach(function (protection) {
      if (divisionManagedProtection_(protection)) {
        removed.push(protection.getRange().getA1Notation());
        protection.remove();
      }
    });
  });
  Logger.log('Removed division protections: ' + (removed.join(', ') || 'none'));
}

/** Run once per sheet. Idempotently installs triggers and owner-only column protections. */
function installDivisionSync() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  if (handlers.indexOf('onDivisionEdit') < 0) ScriptApp.newTrigger('onDivisionEdit').forSpreadsheet(ss).onEdit().create();
  if (handlers.indexOf('divisionOpsIssuesOnEdit') < 0) ScriptApp.newTrigger('divisionOpsIssuesOnEdit').forSpreadsheet(ss).onEdit().create();
  ['syncDivisionFromDb', 'syncDivisionOpsFromDb', 'refreshDivisionFromDb'].forEach(function (fn) {
    if (handlers.indexOf(fn) < 0) ScriptApp.newTrigger(fn).timeBased().everyMinutes(PULL_MINUTES).create();
  });
  installDivisionProtections();
  Logger.log('Installed for ' + division_().division + ' (' + division_().source + '): Active + Ops Issues on-edit, every ' + PULL_MINUTES + ' min sync/refresh, owner-only protections');
}

/** Run once per sheet to undo installDivisionSync(). */
function removeDivisionSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['onDivisionEdit', 'divisionOpsIssuesOnEdit', 'syncDivisionFromDb', 'syncDivisionOpsFromDb', 'refreshDivisionFromDb'].indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
    }
  });
  Logger.log('Removed division sync triggers for ' + division_().division);
}

/**
 * Idempotent install of the Ops Issues on-edit trigger (J, K, L, M).
 * Run it once per division sheet, after installDivisionSync(). Install it on Sylhet first and check
 * Apps Script > Executions before adding it to the other seven sheets.
 */
function installDivisionOpsEdit() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(OPS_TAB)) { Logger.log('Division sync: no ' + OPS_TAB + ' tab, nothing to install'); return; }
  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'onDivisionOpsEdit';
  });
  if (!exists) ScriptApp.newTrigger('onDivisionOpsEdit').forSpreadsheet(ss).onEdit().create();
  Logger.log((exists ? 'Already installed' : 'Installed') + ' ' + OPS_TAB + ' on-edit trigger for ' + division_().division);
}

/** Remove only the Ops Issues on-edit trigger. The Active sync keeps running. */
function removeDivisionOpsEdit() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'onDivisionOpsEdit') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Removed ' + OPS_TAB + ' on-edit trigger for ' + division_().division);
}

/** Idempotent guarded-refresh timer. Safe to run on every division sheet. */
function installDivisionRefresh() {
  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'refreshDivisionFromDb';
  });
  if (!exists) ScriptApp.newTrigger('refreshDivisionFromDb').timeBased().everyMinutes(PULL_MINUTES).create();
  Logger.log((exists ? 'Already installed' : 'Installed') + ' guarded refresh for ' + division_().division + ' every ' + PULL_MINUTES + ' min');
}

/** Remove only the blank-cell refresh timer. */
function removeDivisionRefresh() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'refreshDivisionFromDb') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Removed blank-cell refresh trigger for ' + division_().division);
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
  Logger.log('API         : ' + api_() + (api_() === API ? '' : ' (OVERRIDE - ' + API_PROP + ' is set)'));
  Logger.log('Refresh API : ' + refreshApi_() + (refreshApi_() === API ? '' : ' (override)'));
  Logger.log('Vercel bypass: ' + (props.getProperty(VERCEL_BYPASS_PROP) ? 'set (' + props.getProperty(VERCEL_BYPASS_PROP).length + ' chars)' : 'not set'));

  ['Active', 'Ops Issues'].forEach(function (tab) {
    var sheet = ss.getSheetByName(tab);
    if (!sheet) { Logger.log(tab + ' tab   : MISSING'); return; }
    var width = sheet.getLastColumn();
    var header = width >= 1 ? String(sheet.getRange(1, 1, 1, Math.min(width, 39)).getValues()[0][0] || '') : '';
    Logger.log(tab + ' tab   : ' + sheet.getLastRow() + ' row(s), ' + width + ' col(s), A1="' + header + '"');
    var managed = sheet.getProtections().filter(divisionManagedProtection_).map(function (p) {
      return p.getRange().getA1Notation() + (p.getWarningOnly() ? ' (warning only)' : ' (owner only)');
    });
    Logger.log('  protections: ' + (managed.length ? managed.join(', ') : 'NONE - run installDivisionProtections()'));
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

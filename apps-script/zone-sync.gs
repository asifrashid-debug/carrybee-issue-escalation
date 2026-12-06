/**
 * Zone sheet sync (ISD & CTG hub sheets) - the sheet half of the five-point zone sync spec.
 * See docs/zone-sync.md for the architecture and the test matrix.
 *
 * Both directions run on Google's own trigger scheduler, so no Vercel cron for the pull side:
 *
 *   sheet -> DB   onZoneEdit(e)            on-edit trigger. POSTs the edited Active row to the app, with the
 *                                         indexes of the cells the edit touched (Q,R,S,T,AA,AB win - spec point 2).
 *   DB -> sheet   syncZoneFromDb()         time-driven trigger. Asks the app which rows are missing and appends
 *                                         them itself with SpreadsheetApp (spec point 1).
 *   DB -> sheet   refreshZoneFromDb()      fills blank editable cells on existing rows, stamps AD/AE, and writes
 *                                         the DB-owned cells: Y when blank, AG:AI derived in the DB (spec point 3)
 *                                         and AK:AM layer times (spec point 4). Sheet values are never overwritten.
 *   DB -> sheet   zone cron (Vercel)       /api/cron/zone-response-times mirrors U (spec point 5) and AK:AM
 *                                         every 15 minutes independently of this script.
 *
 * Install, once per zone sheet - the same file works on the ISD and CTG sheets unchanged:
 *   1. Paste this file into the sheet's Apps Script editor (Extensions > Apps Script).
 *   2. Project Settings > Script Properties > add  DIVISION_SYNC_SECRET = <DIVISION_SYNC_SECRET from Vercel>
 *      (the same secret the division sheets use).
 *   3. The zone is read from the spreadsheet name (ISD / CTG). If the name has neither, set the
 *      ZONE script property to ISD or CTG.
 *   4. Run checkZoneSetup() and confirm the zone, secret, width (must be >= 39 columns) and triggers.
 *   5. Run installZoneSync() once and authorise it. This installs the Active on-edit trigger plus the
 *      15-minute feed and refresh timers, and is idempotent (no duplicate triggers).
 *   6. Run previewZoneRefresh() once to see what the refresh would write before the first timer run.
 *
 * To test against a Vercel Preview deployment instead of production, set two script properties on that
 * one sheet: API_URL = the preview URL and VERCEL_BYPASS = the project's Deployment Protection bypass
 * token. Delete both afterwards, or the sheet keeps posting to a deployment Vercel will retire.
 */

var API = 'https://carrybee-escalation-tracker.vercel.app';
var SHEET_TAB = 'Active';
var HEADER_ROW = 1;
var ACTIVE_WIDTH = 39;          // A:AM
var SECRET_PROP = 'DIVISION_SYNC_SECRET';
var API_PROP = 'API_URL';       // optional Preview URL for EVERY call, including the on-edit webhook
var VERCEL_BYPASS_PROP = 'VERCEL_BYPASS'; // optional Vercel Preview Deployment Protection bypass token
var ZONE_PROP = 'ZONE';         // fallback when the spreadsheet name contains neither ISD nor CTG
var ZONES = ['ISD', 'CTG'];
var PULL_MINUTES = 15;          // time-driven cadence for DB -> sheet
var MAX_ATTEMPTS = 3;

// Owner-editable Active columns (1-based): Q,R,S,T responses, V,W status/remarks, AA,AB,AC.
// A paste across read-only columns sends nothing. Keep in sync with PULL_FIELDS in lib/divisionPull.mjs.
var EDIT_COLS = [17, 18, 19, 20, 22, 23, 27, 28, 29];

/**
 * Which zone this sheet is, in priority order:
 *   1. the ZONE script property, if set (wins over everything)
 *   2. a zone code found inside the spreadsheet's file name
 * Returns { zone, source } so checkZoneSetup() can say where it came from; zone is null when
 * neither worked - every entry point then logs and stops instead of guessing.
 */
function zone_() {
  var prop = PropertiesService.getScriptProperties().getProperty(ZONE_PROP);
  if (prop) {
    prop = String(prop).trim().toUpperCase();
    if (ZONES.indexOf(prop) >= 0) return { zone: prop, source: 'script property ' + ZONE_PROP };
    Logger.log('ZONE script property "' + prop + '" is not one of ' + ZONES.join(', '));
  }
  var name = String(SpreadsheetApp.getActiveSpreadsheet().getName() || '');
  for (var i = 0; i < ZONES.length; i++) {
    if (name.toUpperCase().indexOf(ZONES[i]) >= 0) return { zone: ZONES[i], source: 'spreadsheet name "' + name + '"' };
  }
  return { zone: null, source: 'not found in the name; set the ' + ZONE_PROP + ' script property' };
}

function secret_() {
  return PropertiesService.getScriptProperties().getProperty(SECRET_PROP);
}

/**
 * Production Vercel API by default. Set the API_URL script property to point every call - including
 * the on-edit webhook - at a Preview deployment for a test. Delete the property afterwards.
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

/**
 * Auth headers for every app call: the shared division/zone secret as a Bearer token, plus the
 * Vercel Deployment Protection bypass when VERCEL_BYPASS is set. The bypass token is never logged.
 */
function authHeaders_(secret) {
  var headers = { Authorization: 'Bearer ' + secret };
  var bypass = PropertiesService.getScriptProperties().getProperty(VERCEL_BYPASS_PROP);
  if (bypass) headers['x-vercel-protection-bypass'] = bypass;
  return headers;
}

// ---------------------------------------------------------------- sheet -> DB

/** Installable on-edit trigger. Only writable columns are sent; other edits are logged and ignored. */
function onZoneEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_TAB) return;
  var row = e.range.getRow();
  if (row <= HEADER_ROW) return;
  var changed = changedCols_(e.range, EDIT_COLS);
  if (!changed.length) return;

  var zone = zone_();
  if (!zone.zone) { Logger.log('Zone sync: zone not detected (' + zone.source + ')'); return; }
  var secret = secret_();
  if (!secret) { Logger.log('Zone sync: ' + SECRET_PROP + ' is not set'); return; }

  var values = sheet.getRange(row, 1, 1, ACTIVE_WIDTH).getValues()[0];
  var issueId = String(values[0] || '').trim();
  if (!issueId) return;

  sendRow(issueId, row, values, secret, changed, zone.zone);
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

/** POST one Active row to the app, with retry. The whole row is sent so a multi-cell paste is one request. */
function sendRow(issueId, row, values, secret, changed, zone) {
  var payload = { secret: secret, zone: zone, row: row, values: values };
  if (changed && changed.length) payload.changed = changed;
  return postToApp_('/api/webhook/zone-sheet', payload, SHEET_TAB + ' row ' + row + ' [' + issueId + ']', secret, function (json) {
    return (json.changes || 0) + ' change(s)' + (json.conflicts ? ', ' + json.conflicts + ' conflict(s)' : '');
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
 * One POST to the app with retry, shared by the on-edit trigger.
 * summarize(json) turns an accepted response into the log line.
 */
function postToApp_(path, payload, label, secret, summarize) {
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

// ---------------------------------------------------------------- DB -> sheet (row feed, spec point 1)

/** Time-driven trigger. Asks the app which Active rows are missing, then appends them. */
function syncZoneFromDb() {
  var zone = zone_();
  if (!zone.zone) { Logger.log('Zone feed: zone not detected (' + zone.source + ')'); return; }
  var secret = secret_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_TAB);
  if (!sheet) { Logger.log('Zone feed: no ' + SHEET_TAB + ' tab'); return; }
  if (!secret) { Logger.log('Zone feed: ' + SECRET_PROP + ' is not set'); return; }

  var lastRow = sheet.getLastRow();
  var ids = [];
  if (lastRow > HEADER_ROW) {
    ids = sheet.getRange(HEADER_ROW + 1, 1, lastRow - HEADER_ROW, 1).getValues()
             .map(function (r) { return String(r[0] || '').trim(); })
             .filter(function (v) { return v; });
  }

  var rows = fetchMissing(ids, secret, zone.zone);
  if (rows === null) return;
  appendRows(sheet, lastRow, rows, SHEET_TAB);
}

/** POST the ids already on the sheet to the feed endpoint. Returns the missing rows, or null when it failed. */
function fetchMissing(ids, secret, zone) {
  var options = {
    method: 'post',                 // POST, not GET: the id list is too long for a URL
    contentType: 'application/json',
    payload: JSON.stringify({ zone: zone, have: ids }),
    headers: { Authorization: 'Bearer ' + secret },
    muteHttpExceptions: true
  };

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(api_() + '/api/zones/feed', options);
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

// ---------------------------------------------------------------- existing-row refresh (blank fills + DB-owned cells)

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
  var zone = zone_();
  if (!zone.zone) { Logger.log('Zone refresh: zone not detected (' + zone.source + ')'); return null; }
  var secret = secret_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_TAB);
  if (!sheet) { Logger.log('Zone refresh: no ' + SHEET_TAB + ' tab'); return null; }
  if (!secret) { Logger.log('Zone refresh: ' + SECRET_PROP + ' is not set'); return null; }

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
    Logger.log('Zone refresh: ' + rows.length + ' rows exceeds the 2000-row request limit');
    return null;
  }
  return { sheet: sheet, secret: secret, rows: rows, zone: zone.zone };
}

/** POST the current rows to the refresh planner. Writes nothing; returns the plan or null. */
function fetchRefresh_(rows, secret, zone) {
  var options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ secret: secret, zone: zone, rows: rows }),
    headers: authHeaders_(secret),
    muteHttpExceptions: true
  };

  for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      var res = UrlFetchApp.fetch(api_() + '/api/zones/refresh', options);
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

/** Rows the planner refused because they do not belong to this zone (or have no DB row). */
function refreshSkippedRows_(json) {
  return (json && json.skipped_rows) || [];
}

/** Make skips visible in both preview and scheduled-refresh logs. */
function logRefreshSkippedRows_(json, prefix) {
  var rows = refreshSkippedRows_(json);
  if (!rows.length) return;
  Logger.log(prefix + ': ' + rows.length + ' row(s) skipped');
  rows.slice(0, 100).forEach(function (s) {
    Logger.log('  row ' + s.row + ' [' + s.issue_id + ']: ' + s.reason);
  });
  if (rows.length > 100) Logger.log('  ... ' + (rows.length - 100) + ' more skipped row(s)');
}

/** Preview only: asks the app what would fill and which DB-owned cells would be written; writes nothing. */
function previewZoneRefresh() {
  var ctx = refreshContext_();
  if (!ctx) return null;
  if (!ctx.rows.length) { Logger.log('REFRESH PREVIEW: no issue rows'); return { ok: true, updates: [], differs: [], skipped: 0 }; }

  var json = fetchRefresh_(ctx.rows, ctx.secret, ctx.zone);
  if (!json) return null;
  var updates = json.updates || [];
  var differs = json.differs || [];
  var derived = json.derived || [];
  var cells = 0;
  updates.forEach(function (u) { (u.cells || []).forEach(function () { cells++; }); });
  Logger.log('REFRESH PREVIEW ' + ctx.zone + ': ' + updates.length + ' row(s), ' + cells +
             ' blank cell(s), ' + derived.length + ' derived row(s) (Y/AG:AI/AK:AM), ' + differs.length +
             ' protected difference(s), ' + (json.skipped || 0) + ' skipped');
  logRefreshSkippedRows_(json, 'REFRESH PREVIEW ' + ctx.zone);
  updates.forEach(function (u) {
    Logger.log('  row ' + u.row + ' [' + u.issue_id + ']: fill ' + (u.cells || []).map(function (c) {
      return c.col;
    }).join(', ') + (u.stamp ? ' + stamp AD/AE' : ''));
  });
  differs.forEach(function (d) {
    Logger.log('  row ' + d.row + ' [' + d.issue_id + ']: keeps sheet value for ' + d.field);
  });
  return json;
}

/** The row still matches what the planner saw: Issue ID, AD and AE. (Column Z is not checked: hub rows leave it blank.) */
function refreshRowStillCurrent_(sheet, update) {
  var a = sheet.getRange(update.row, 1);
  var ad = sheet.getRange(update.row, 30);
  var ae = sheet.getRange(update.row, 31);
  return !a.getFormula() && !ad.getFormula() && !ae.getFormula() &&
    refreshText_(a.getValue()) === refreshText_(update.issue_id) &&
    refreshText_(ad.getValue()) === refreshText_(update.baseline_ad) &&
    refreshBaseline_(ae.getValue()) === refreshText_(update.baseline_ae);
}

/** The stamp is only written when AD/AE still hold exactly the baselines the planner saw. */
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

/**
 * Fill blanks and stamp AD/AE; then write the DB-owned cells: Y only where blank, AG:AI derived in
 * the DB (spec point 3), AK:AM layer times (spec point 4). The planner never returns overwrites for
 * zone sheets - the sheet owns Q/R/S/T/AA/AB - so a non-blank difference is only reported.
 */
function refreshZoneFromDb() {
  var ctx = refreshContext_();
  if (!ctx) return null;
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) { Logger.log('REFRESH: another refresh is running'); return null; }
  try {
    if (!ctx.rows.length) { Logger.log('REFRESH: no issue rows'); return { ok: true, filledRows: 0, filledCells: 0 }; }

    var json = fetchRefresh_(ctx.rows, ctx.secret, ctx.zone);
    if (!json) return null;
    var updates = json.updates || [];
    var differs = json.differs || [];
    logRefreshSkippedRows_(json, 'REFRESH ' + ctx.zone);
    var diffRows = {};
    differs.forEach(function (d) { diffRows[d.row] = true; });

    var filledRows = 0;
    var filledCells = 0;
    var blockedCells = 0;
    var stampedRows = 0;
    updates.forEach(function (u) {
      var cells = u.cells || [];
      var blockedHere = false;
      // Preflight the whole row: a stale cell, a formula, the Issue ID, AD or AE blocks every write.
      cells.forEach(function (c) {
        var range = ctx.sheet.getRange(u.row, c.col);
        if (range.getFormula() || refreshText_(range.getValue()) !== '') {
          blockedHere = true;
          blockedCells++;
        }
      });
      if (blockedHere || !refreshRowStillCurrent_(ctx.sheet, u)) {
        if (!blockedHere) blockedCells++;
        Logger.log('REFRESH GUARD: row ' + u.row + ' changed since planning; no cells written');
        return;
      }

      cells.forEach(function (c) {
        var range = ctx.sheet.getRange(u.row, c.col);
        if (range.getFormula() || refreshText_(range.getValue()) !== '' || !refreshRowStillCurrent_(ctx.sheet, u)) {
          throw new Error('row ' + u.row + ' changed during refresh');
        }
        range.setValue(c.value);
        filledCells++;
      });
      filledRows++;

      if (u.stamp && !diffRows[u.row]) {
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

    Logger.log('REFRESH ' + ctx.zone + ': derived Y/AG:AI/AK:AM on ' + derivedRows + ' row(s)');
    Logger.log('REFRESH ' + ctx.zone + ': filled ' + filledCells + ' cell(s) on ' + filledRows +
             ' row(s); stamped ' + stampedRows + '; blocked ' + blockedCells + '; differences ' +
             differs.length + '; skipped ' + (json.skipped || 0));
    return { ok: true, filledRows: filledRows, filledCells: filledCells,
             blockedCells: blockedCells, stampedRows: stampedRows, differences: differs.length,
             skipped: json.skipped || 0 };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- install / check

/** Run once per sheet. Idempotently installs the on-edit trigger and the two DB -> sheet timers. */
function installZoneSync() {
  var zone = zone_();
  if (!zone.zone) { Logger.log('Zone sync: zone not detected (' + zone.source + '); nothing installed'); return; }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  if (handlers.indexOf('onZoneEdit') < 0) ScriptApp.newTrigger('onZoneEdit').forSpreadsheet(ss).onEdit().create();
  ['syncZoneFromDb', 'refreshZoneFromDb'].forEach(function (fn) {
    if (handlers.indexOf(fn) < 0) ScriptApp.newTrigger(fn).timeBased().everyMinutes(PULL_MINUTES).create();
  });
  Logger.log('Installed for ' + zone.zone + ' (' + zone.source + '): Active on-edit, every ' +
             PULL_MINUTES + ' min feed + refresh. Run checkZoneSetup() to confirm.');
}

/** Run once per sheet to undo installZoneSync(). */
function removeZoneSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['onZoneEdit', 'syncZoneFromDb', 'refreshZoneFromDb'].indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
    }
  });
  var zone = zone_();
  Logger.log('Removed zone sync triggers for ' + (zone.zone || 'unknown zone'));
}

/** Logs what is configured. Run this first if anything looks wrong. */
function checkZoneSetup() {
  var props = PropertiesService.getScriptProperties();
  var detected = zone_();
  var zone = detected.zone;
  var secret = props.getProperty(SECRET_PROP);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  Logger.log('Spreadsheet : ' + ss.getName() + ' (' + ss.getId() + ')');
  Logger.log('Zone        : ' + (zone || 'NOT DETECTED'));
  Logger.log('  detected  : ' + detected.source);
  if (!zone) Logger.log('  WARNING   : set the ' + ZONE_PROP + ' script property to ISD or CTG');
  Logger.log('Secret      : ' + (secret ? 'set (' + secret.length + ' chars)' : 'MISSING - add ' + SECRET_PROP));
  Logger.log('API         : ' + api_() + (api_() === API ? '' : ' (OVERRIDE - ' + API_PROP + ' is set)'));
  Logger.log('Vercel bypass: ' + (props.getProperty(VERCEL_BYPASS_PROP) ? 'set (' + props.getProperty(VERCEL_BYPASS_PROP).length + ' chars)' : 'not set'));

  var sheet = ss.getSheetByName(SHEET_TAB);
  if (!sheet) {
    Logger.log(SHEET_TAB + ' tab   : MISSING');
  } else {
    var width = sheet.getLastColumn();
    Logger.log(SHEET_TAB + ' tab   : ' + sheet.getLastRow() + ' row(s), ' + width + ' col(s)');
    if (width < 39) {
      Logger.log('  WARNING   : only ' + width + ' columns; the sync needs A:AM (39). ' +
                 'Layer times (AK:AM) and derived cells cannot be written until the grid is wide enough.');
    }
    var a1 = String(sheet.getRange(1, 1).getValue() || '').trim();
    if (a1 !== 'Issue ID') Logger.log('WARNING: ' + SHEET_TAB + '!A1 is "' + a1 + '", expected "Issue ID"');
  }

  var handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  Logger.log('Triggers    : ' + (handlers.length ? handlers.join(', ') : 'NONE - run installZoneSync()'));
}

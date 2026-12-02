import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Runs apps-script/division-sync.gs in a VM with the Apps Script globals stubbed, so the trigger logic
// is actually executed rather than eyeballed.
//
// This exists because of a real bug: the file header comment was left unterminated, which swallows the
// entire file. node --check passes on that (a file containing only a comment is valid), and nothing else
// looked at the .gs, so PR #32 shipped a script that defined zero functions. The first test below is the
// guard against that happening again.

const SRC = readFileSync(new URL('../apps-script/division-sync.gs', import.meta.url), 'utf8');
const PROTECTION_PREFIX = 'Division sync protected columns';
const EXPECTED_PROTECTIONS = [
  ['Active', 'A:P'], ['Active', 'U:Z'], ['Active', 'AC:AM'],
  ['Ops Issues', 'A:B'], ['Ops Issues', 'I:R'],
];

const ACTIVE_HEADERS = ['Issue ID', 'Timestamp', 'Email Address'];

// A minimal but honest Apps Script double: enough SpreadsheetApp / UrlFetchApp / ScriptApp to run the
// functions under test, and a record of what was written.
function load({ name = 'OSD Sylhet', props = {}, docProps = {}, tabs = {}, fetch = null, triggers = [], protections: initialProtections = {} } = {}) {
  const logs = [];
  const calls = { fetch: [], inserted: [], written: [], cellWrites: [], formats: [], deletedTriggers: [] };
  const created = [];
  const documentProperties = { ...docProps };
  const protectionCalls = [];
  const protections = Object.fromEntries(Object.entries(initialProtections).map(([tab, list]) => [tab, [...list]]));

  function protectionOf(sheetName, a1) {
    const list = protections[sheetName] ||= [];
    const existing = list.find((p) => p.a1 === a1 || p.getDescription() === divisionProtectionDescription(sheetName, a1));
    if (existing) return existing;
    const p = {
      a1,
      description: '',
      warningOnly: true,
      domainEdit: true,
      editors: [],
      removed: false,
      getRange: () => ({ getA1Notation: () => a1 }),
      getDescription: () => p.description,
      setDescription(value) { protectionCalls.push(['setDescription', sheetName, a1, value]); p.description = value; },
      getWarningOnly: () => p.warningOnly,
      setWarningOnly(value) { protectionCalls.push(['setWarningOnly', sheetName, a1, value]); p.warningOnly = value; },
      getDomainEdit: () => p.domainEdit,
      setDomainEdit(value) { protectionCalls.push(['setDomainEdit', sheetName, a1, value]); p.domainEdit = value; },
      getEditors: () => p.editors,
      addEditor(email) { protectionCalls.push(['addEditor', sheetName, a1, email]); p.editors.push(user(email)); },
      removeEditor(editor) { protectionCalls.push(['removeEditor', sheetName, a1, editor.getEmail()]); p.editors = p.editors.filter((e) => e !== editor); },
      remove() { protectionCalls.push(['remove', sheetName, a1]); p.removed = true; protections[sheetName] = list.filter((item) => item !== p); },
    };
    list.push(p);
    return p;
  }
  const user = (email) => ({ getEmail: () => email });

  function range(sheetName, r, c, nr = 1, nc = 1) {
    const cells = (tabs[sheetName] && tabs[sheetName].rows) || [];
    return {
      getValues() {
        if (c === 1 && nc === 1) return cells.slice(r - 1, r - 1 + nr).map((row) => [row[0] ?? '']);
        const row = cells[r - 1] || [];
        return [row.slice(c - 1, c - 1 + nc)];
      },
      getValue() { return (cells[r - 1] || [])[c - 1] ?? ''; },
      getFormula() { return ((tabs[sheetName] && tabs[sheetName].formulas) || [])[r - 1]?.[c - 1] || ''; },
      setValue(value) { calls.cellWrites.push({ sheet: sheetName, row: r, col: c, value }); },
      setNumberFormat(format) { calls.formats.push({ sheet: sheetName, row: r, col: c, rows: nr, cols: nc, format }); },
      setValues(values) { calls.written.push({ sheet: sheetName, row: r, col: c, rows: nr, cols: nc, values }); },
      getRow() { return r; },
      getColumn() { return c; },
      getSheet() { return sheetOf(sheetName); },
    };
  }

  function sheetOf(sheetName) {
    const t = tabs[sheetName] || { rows: [] };
    return {
      getName: () => sheetName,
      getLastRow: () => t.rows.length,
      getLastColumn: () => (t.rows[0] || []).length,
      getMaxRows: () => Math.max(1, t.rows.length),
      getRange: (...a) => range(sheetName, ...a),
      getProtections: () => (protections[sheetName] || []).filter((p) => !p.removed),
      insertRows(at, n) { calls.inserted.push({ sheet: sheetName, at, n }); },
    };
  }
  const originalRange = range;
  range = function (sheetName, ...args) {
    const result = originalRange(sheetName, ...args);
    result.protect = () => protectionOf(sheetName, args[0]);
    return result;
  };

  const ss = {
    getName: () => name,
    getId: () => 'ss-test',
    getOwner: () => user('Owner@Example.com'),
    getSheetByName: (t) => (tabs[t] ? sheetOf(t) : null),
  };

  const sandbox = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => props[k] }),
      getDocumentProperties: () => ({
        getProperties: () => ({ ...documentProperties }),
        getProperty: (k) => documentProperties[k] || null,
        setProperty: (k, v) => { documentProperties[k] = String(v); },
        deleteProperty: (k) => { delete documentProperties[k]; },
      }),
    },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      newTrigger: (fn) => ({ forSpreadsheet: () => ({ onEdit: () => ({ create: () => created.push(['onEdit', fn]) }) }),
        timeBased: () => ({ everyMinutes: (m) => ({ create: () => created.push(['time', fn, m]) }) }) }),
      getProjectTriggers: () => triggers,
      deleteTrigger: (t) => calls.deletedTriggers.push(t),
    },
    UrlFetchApp: { fetch: (url, opts) => { calls.fetch.push({ url, opts }); return fetch(url, opts); } },
    Utilities: {
      sleep: () => {},
      formatDate: (d, tz, fmt) => `${String(d.getUTCDate()).padStart(2, '0')}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()} ${String((d.getUTCHours() + 6) % 24).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${((d.getUTCHours() + 6) % 24) < 12 ? 'AM' : 'PM'}`,
    },
    Logger: { log: (m) => logs.push(String(m)) },
    // The script's JSON.parse must build Node-realm arrays, or deepStrictEqual (which compares
    // prototypes) rejects every payload that crosses out of the VM.
    JSON,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'division-sync.gs' });
  return { ctx: sandbox, logs, calls, created, ss, sheetOf, protectionCalls };
}

const okJson = (obj) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(obj) });
const http = (code, obj = {}) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });

// An on-edit event. The range's sheet must be the real stub, because onDivisionEdit reads the whole
// row back off it with getRange(). getLastColumn() is what a paste across several cells reports; the
// script turns the edited span into the 0-based `changed` indexes it sends to the app.
const editEvent = (sheet, col, row, lastCol = col) => ({
  range: { getSheet: () => sheet, getColumn: () => col, getRow: () => row, getLastRow: () => row, getLastColumn: () => lastCol },
});

// ---------------------------------------------------------------- the guard

test('the script defines its functions (an unterminated header comment would swallow the file)', () => {
  const { ctx } = load();
  for (const fn of ['onDivisionEdit', 'onDivisionOpsEdit', 'divisionOpsStampsForRow_', 'divisionOpsLegacyStampsForRow_',
    'divisionOpsIssuesOnEdit', 'formatOpsIssueTimestamps', 'sendRow', 'sendOpsRow', 'postToApp_',
    'changedCols_', 'rejectedText_', 'installDivisionOpsEdit', 'removeDivisionOpsEdit',
    'syncDivisionFromDb', 'syncDivisionOpsFromDb',
    'fetchMissing', 'appendRows', 'refreshContext_', 'fetchRefresh_', 'previewDivisionRefresh',
    'refreshBlankDivisionRows_', 'logRefreshBlankDivisionRows_',
    'refreshDivisionFromDb', 'installDivisionSync', 'removeDivisionSync', 'installDivisionRefresh',
    'installDivisionProtections', 'removeDivisionProtections',
    'removeDivisionRefresh', 'checkDivisionSetup', 'division_', 'secret_', 'api_', 'refreshApi_', 'authHeaders_']) {
    assert.equal(typeof ctx[fn], 'function', `${fn} is not defined - the file may be all comment`);
  }
});

test('block comments are balanced', () => {
  const open = (SRC.match(/\/\*\*/g) || []).length;
  const close = (SRC.match(/\*\//g) || []).length;
  assert.equal(open, close, `${open} comment openers but ${close} closers`);
});

// ---------------------------------------------------------------- division detection

test('the division is read off the spreadsheet name, for all 8 divisions', () => {
  const cases = [
    ['OSD Sylhet', 'Sylhet'], ['Sylhet Division Sheet', 'Sylhet'], ['sylhet-osd', 'Sylhet'],
    ['OSD Rangpur', 'Rangpur'], ['Rajshahi OSD', 'Rajshahi'], ['Mymensingh', 'Mymensingh'],
    ['Khulna OSD', 'Khulna'], ['Meghna', 'Meghna'], ['Barishal OSD 2026', 'Barishal'], ['Dhaka', 'Dhaka'],
  ];
  for (const [sheetName, expected] of cases) {
    const { ctx } = load({ name: sheetName });
    assert.equal(ctx.division_().division, expected, `name "${sheetName}"`);
  }
});

test('a DIVISION script property wins over the spreadsheet name', () => {
  const { ctx } = load({ name: 'OSD Sylhet', props: { DIVISION: 'Khulna' } });
  assert.equal(ctx.division_().division, 'Khulna');
  assert.match(ctx.division_().source, /script property/);
});

test('falls back to the DIVISION constant when the name has no division in it', () => {
  const { ctx } = load({ name: 'Escalation Tracker' });
  assert.equal(ctx.division_().division, 'Sylhet');
  assert.match(ctx.division_().source, /constant/);
});

// ---------------------------------------------------------------- on-edit

test('on-edit posts the whole row for a writable column', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, applied: 1, changes: 1 }),
  });
  const active = sheetOf('Active');
  ctx.onDivisionEdit(editEvent(active, 17, 2)); // Q = layer1_response
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].url, /\/api\/webhook\/division-sheet$/);
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.division, 'Sylhet');
  assert.equal(body.row, 2);
  assert.equal(body.values.length, 39);
  assert.equal(body.values[0], 'OSD-1');
  assert.equal(typeof body.secret, 'string');
});

test('on-edit ignores every non-writable column', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } } });
  const active = sheetOf('Active');
  for (const col of [1, 2, 10, 16, 21, 25, 30, 31, 33, 39]) ctx.onDivisionEdit(editEvent(active, col, 2));
  assert.equal(calls.fetch.length, 0, 'read-only columns must not be sent');
});

test('on-edit ignores the header row and rows with no Issue ID', () => {
  const { ctx, calls, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, Array(39).fill('')] } } });
  const active = sheetOf('Active');
  ctx.onDivisionEdit(editEvent(active, 17, 1));
  ctx.onDivisionEdit(editEvent(active, 17, 2));
  assert.equal(calls.fetch.length, 0);
});

test('on-edit does nothing when the secret is missing', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, logs, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: {} });
  ctx.onDivisionEdit(editEvent(sheetOf('Active'), 17, 2));
  assert.equal(calls.fetch.length, 0);
  assert.ok(logs.some((l) => /DIVISION_SYNC_SECRET is not set/.test(l)));
});

test('a 4xx is not retried, a 5xx is', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const rejected = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => http(401, { error: 'unauthorized' }) });
  rejected.ctx.onDivisionEdit(editEvent(rejected.sheetOf('Active'), 17, 2));
  assert.equal(rejected.calls.fetch.length, 1, '401 must not be retried');

  const flaky = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => http(500, {}) });
  flaky.ctx.onDivisionEdit(editEvent(flaky.sheetOf('Active'), 17, 2));
  assert.equal(flaky.calls.fetch.length, 3, '500 retries up to MAX_ATTEMPTS');
});

test('a network throw is retried, not swallowed', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, logs, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => { throw new Error('dns'); },
  });
  ctx.onDivisionEdit(editEvent(sheetOf('Active'), 17, 2));
  assert.equal(calls.fetch.length, 3);
  assert.ok(logs.some((l) => /FAILED/.test(l)));
});

// ---------------------------------------------------------------- Ops Issues timestamps

test('Ops Issues stamps B when merchant or consignment is entered and never writes Q/R helpers', () => {
  const { ctx } = load();
  const now = new Date('2026-12-02T08:00:00Z');
  const row = [];
  row[3] = 'Shop';
  const stamps = ctx.divisionOpsStampsForRow_(row, now);
  assert.deepEqual(Object.keys(stamps), ['2']);
  assert.equal(stamps[2], now);

  row[2] = 'Shop';
  row[10] = 'Picked';
  assert.equal(Object.keys(ctx.divisionOpsStampsForRow_(row, now)).length, 0, 'raise time is stamped once');

  row[17] = now;
  row[10] = 'Not Resolved';
  assert.equal(Object.keys(ctx.divisionOpsStampsForRow_(row, now)).length, 0, 'status changes do not create helper timestamps');
});

test('legacy Apps Script shim still fills missing Q/R without changing B or existing helpers', () => {
  const { ctx } = load();
  const now = new Date('2026-12-02T08:00:00Z');
  const raisedAt = new Date('2026-12-02T07:00:00Z');
  const row = [];
  row[2] = raisedAt;
  row[10] = 'Not Resolved';
  const stamps = ctx.divisionOpsLegacyStampsForRow_(row, now);
  assert.deepEqual(Object.keys(stamps).sort(), ['17', '18']);
  assert.equal(stamps[17], now);
  assert.equal(stamps[18], now);
  assert.equal(row[2], raisedAt);

  const pickedAt = new Date('2026-12-02T07:30:00Z');
  row[17] = pickedAt;
  const existing = ctx.divisionOpsLegacyStampsForRow_(row, now);
  assert.deepEqual(Object.keys(existing), ['18']);
  assert.equal(row[17], pickedAt);

  row[10] = 'Raised';
  assert.equal(Object.keys(ctx.divisionOpsLegacyStampsForRow_(row, now)).length, 0);
});

test('Ops Issues on-edit writes date-time values and normalises an existing B cell', () => {
  const row = new Array(18).fill('');
  row[3] = 'Shop';
  row[1] = '02-Dec-2026';
  const { ctx, calls, sheetOf } = load({ tabs: { 'Ops Issues': { rows: [['Issue ID'], row] } } });
  ctx.divisionOpsIssuesOnEdit(editEvent(sheetOf('Ops Issues'), 4, 2));
  assert.equal(calls.cellWrites.length, 0, 'existing B value is preserved');
  assert.ok(calls.formats.some((f) => f.sheet === 'Ops Issues' && f.col === 2 && f.format === 'dd-MMM-yyyy hh:mm AM/PM'));
});

test('Ops Issues on-edit stamps a blank B cell with date-time format', () => {
  const row = new Array(18).fill('');
  row[3] = 'Shop';
  const { ctx, calls, sheetOf } = load({ tabs: { 'Ops Issues': { rows: [['Issue ID'], row] } } });
  ctx.divisionOpsIssuesOnEdit(editEvent(sheetOf('Ops Issues'), 4, 2));
  assert.equal(calls.cellWrites.length, 1);
  assert.equal(calls.cellWrites[0].col, 2);
  assert.equal(Object.prototype.toString.call(calls.cellWrites[0].value), '[object Date]');
  assert.equal(calls.formats[0].format, 'dd-MMM-yyyy hh:mm AM/PM');
});

test('Ops Issues status edits never create or normalize Q/R helper timestamps', () => {
  const row = new Array(18).fill('');
  row[1] = '02-Dec-2026 03:00 PM';
  row[10] = 'Picked';
  const { ctx, calls, sheetOf } = load({ tabs: { 'Ops Issues': { rows: [['Issue ID'], row] } } });
  ctx.divisionOpsIssuesOnEdit(editEvent(sheetOf('Ops Issues'), 10, 2));
  assert.equal(calls.cellWrites.length, 0);
  assert.deepEqual(calls.formats.map((f) => [f.col, f.cols]), [[2, 1]]);
});

test('formatOpsIssueTimestamps reformats B without changing values or touching Q/R', () => {
  const { ctx, calls } = load({ tabs: { 'Ops Issues': { rows: [['Issue ID'], ['OPS-1']] } } });
  ctx.formatOpsIssueTimestamps();
  assert.deepEqual(calls.formats.map((f) => [f.col, f.cols, f.format]), [
    [2, 1, 'dd-MMM-yyyy hh:mm AM/PM'],
  ]);
  assert.equal(calls.cellWrites.length, 0);
});

// ---------------------------------------------------------------- DB -> sheet

test('the feed is asked for only the ids already on the sheet', () => {
  const rows = [ACTIVE_HEADERS, ['OSD-1'], ['OSD-2'], [''], ['OSD-3']];
  const { ctx, calls } = load({
    tabs: { Active: { rows } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [] }),
  });
  ctx.syncDivisionFromDb();
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.deepEqual(body.have, ['OSD-1', 'OSD-2', 'OSD-3'], 'blank rows are skipped');
  assert.equal(body.tab, 'active');
  assert.match(calls.fetch[0].url, /\/api\/divisions\/feed$/);
});

test('the feed uses POST, not GET, because the id list is long', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, ['OSD-1']] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [] }),
  });
  ctx.syncDivisionFromDb();
  assert.equal(calls.fetch[0].opts.method, 'post');
  assert.equal(calls.fetch[0].opts.headers.Authorization, 'Bearer s');
});

test('appendRows inserts rows before writing (getRange past the grid throws)', () => {
  const newRows = [Array(39).fill('x'), Array(39).fill('y')];
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: newRows }),
  });
  ctx.syncDivisionFromDb();
  assert.deepEqual(calls.inserted, [{ sheet: 'Active', at: 2, n: 2 }], 'insertRows must come first');
  assert.equal(calls.written.length, 1);
  assert.deepEqual(calls.written[0].values, newRows);
});

test('appendRows aborts on a ragged payload instead of writing a broken block', () => {
  const { ctx, calls, logs } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [Array(39).fill('x'), Array(12).fill('y')] }),
  });
  ctx.syncDivisionFromDb();
  assert.equal(calls.written.length, 0, 'a ragged block must not be written');
  assert.equal(calls.inserted.length, 0);
  assert.ok(logs.some((l) => /FEED ABORTED/.test(l)));
});

test('an empty feed writes nothing at all', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [] }),
  });
  ctx.syncDivisionFromDb();
  assert.equal(calls.inserted.length, 0);
  assert.equal(calls.written.length, 0);
});

test('a failed feed leaves the sheet alone', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => http(500, {}),
  });
  ctx.syncDivisionFromDb();
  assert.equal(calls.written.length, 0);
  assert.equal(calls.inserted.length, 0);
});

test('the Ops Issues tab is fetched with tab=ops', () => {
  const { ctx, calls } = load({
    tabs: { 'Ops Issues': { rows: [['Issue ID'], ['OPS-1']] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [] }),
  });
  ctx.syncDivisionOpsFromDb();
  assert.equal(JSON.parse(calls.fetch[0].opts.payload).tab, 'ops');
});

// ---------------------------------------------------------------- existing-row refresh

const refreshRow = (over = {}) => Object.assign(Array(32).fill(''), {
  0: 'OSD-1', 25: 'Sylhet', 29: '5', 30: '22-Nov-2026 11:40 PM',
}, over);
const refreshPlan = (over = {}) => ({
  ok: true,
  updates: [{ row: 2, issue_id: 'OSD-1', cells: [{ col: 17, value: 'Return', field: 'layer1_response', expected: '' }],
    row_version: 6, db_row_version: 6, baseline_ad: '5', baseline_ae: '22-Nov-2026 11:40 PM',
    stamp: '30-Nov-2026 06:00 PM', stamp_col_ad: 30, stamp_col_ae: 31, ...over }],
  differs: [], skipped: 0,
});

test('the refresh API override affects refresh calls only', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } },
    props: { DIVISION_SYNC_SECRET: 's', REFRESH_API: 'https://preview.example/' },
    fetch: () => okJson({ ok: true, updates: [], differs: [], skipped: 0 }),
  });
  assert.equal(ctx.api_(), 'https://carrybee-escalation-tracker.vercel.app');
  assert.equal(ctx.refreshApi_(), 'https://preview.example');
  ctx.previewDivisionRefresh();
  assert.match(calls.fetch[0].url, /^https:\/\/preview\.example\/api\/divisions\/refresh$/);
});

test('refresh sends the optional Vercel bypass header without logging the token', () => {
  const { ctx, calls, logs } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } },
    props: { DIVISION_SYNC_SECRET: 's', VERCEL_BYPASS: 'bypass-token' },
    fetch: () => okJson({ ok: true, updates: [], differs: [], skipped: 0 }),
  });
  ctx.checkDivisionSetup();
  ctx.previewDivisionRefresh();
  assert.equal(calls.fetch[0].opts.headers['x-vercel-protection-bypass'], 'bypass-token');
  assert.ok(logs.every((l) => !l.includes('bypass-token')), 'the bypass token must never be logged');
});

test('previewDivisionRefresh sends A:AF and writes nothing', () => {
  const row = refreshRow({ 16: 'Already typed' });
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(refreshPlan()),
  });
  ctx.previewDivisionRefresh();
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.division, 'Sylhet');
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].row, 2);
  assert.equal(body.rows[0].values.length, 32);
  assert.equal(body.rows[0].values[16], 'Already typed');
  assert.equal(calls.cellWrites.length, 0);
  assert.equal(calls.written.length, 0);
});

test('preview and scheduled refresh report blank-Division metadata skips', () => {
  const plan = { ok: true, updates: [], differs: [], skipped: 1,
    skipped_rows: [{ row: 2, issue_id: 'OSD-1', reason: 'blank_division' }] };
  const { ctx, calls, logs } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 25: '' })] } },
    props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(plan),
  });
  ctx.previewDivisionRefresh();
  assert.ok(logs.some((l) => /REFRESH PREVIEW Sylhet: 1 row\(s\) skipped because Division \(Z\) is blank/.test(l)));
  assert.ok(logs.some((l) => /row 2 \[OSD-1\]: blank Division \(Z\)/.test(l)));
  const out = ctx.refreshDivisionFromDb();
  assert.equal(out.blankDivisionRows, 1);
  assert.equal(calls.cellWrites.length, 0);
  assert.equal(calls.written.length, 0);
});

test('refreshDivisionFromDb fills a blank cell and stamps AD/AE', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(refreshPlan()),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.deepEqual(calls.cellWrites, [
    { sheet: 'Active', row: 2, col: 17, value: 'Return' },
    { sheet: 'Active', row: 2, col: 30, value: '6' },
    { sheet: 'Active', row: 2, col: 31, value: '30-Nov-2026 06:00 PM' },
  ]);
  assert.equal(out.filledCells, 1);
  assert.equal(out.stampedRows, 1);
});

test('refresh writes DB response timestamps to AK:AM even when no editable cell needs filling', () => {
  const plan = refreshPlan({ cells: [] });
  plan.derived = [{ row: 2, issue_id: 'OSD-1', y: '', cells: ['Pending', 'Pending', 'escalation needed'],
    layer_times: ['22-Nov-2026 12:00 PM', '22-Nov-2026 01:00 PM', ''] }];
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Return' })] } },
    props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(plan),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(JSON.stringify(calls.written.find((w) => w.col === 37)), JSON.stringify({
    sheet: 'Active', row: 2, col: 37, rows: 1, cols: 3,
    values: [['22-Nov-2026 12:00 PM', '22-Nov-2026 01:00 PM', '']],
  }));
  assert.equal(out.filledCells, 0);
});

test('refresh never overwrites a non-blank cell and does not stamp a blocked row', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Typed on sheet' })] } },
    props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(refreshPlan()),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(calls.cellWrites.length, 0);
  assert.equal(out.filledCells, 0);
  assert.equal(out.blockedCells, 1);
  assert.equal(out.stampedRows, 0);
});

test('refresh never overwrites a formula, even when its displayed value is blank', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()], formulas: [[], Object.assign(Array(32).fill(''), { 16: '=IF(TRUE,"","")' })] } },
    props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(refreshPlan()),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(calls.cellWrites.length, 0);
  assert.equal(out.blockedCells, 1);
  assert.equal(out.stampedRows, 0);
});

test('a row reported as different is filled but not stamped', () => {
  const plan = refreshPlan();
  plan.differs = [{ row: 2, issue_id: 'OSD-1', field: 'remarks', sheet: 'sheet', db: 'db' }];
  delete plan.updates[0].stamp;
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(plan),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.deepEqual(calls.cellWrites, [{ sheet: 'Active', row: 2, col: 17, value: 'Return' }]);
  assert.equal(out.differences, 1);
  assert.equal(out.stampedRows, 0);
});

test('guarded Q/R/S overwrite is written, audited, then stamped', () => {
  const plan = refreshPlan({ cells: [{ col: 18, value: 'Delivered', field: 'layer2_response',
    overwrite: true, from: 'Old L2', expected: 'Old L2', db_changed_at: '2026-11-22T18:00:00Z' }] });
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 17: 'Old L2' })] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: (url) => url.endsWith('/commit') ? okJson({ ok: true, recorded: 1 }) : okJson(plan),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.deepEqual(calls.cellWrites, [
    { sheet: 'Active', row: 2, col: 18, value: 'Delivered' },
    { sheet: 'Active', row: 2, col: 30, value: '6' },
    { sheet: 'Active', row: 2, col: 31, value: '30-Nov-2026 06:00 PM' },
  ]);
  const commit = calls.fetch.find((f) => f.url.endsWith('/commit'));
  assert.ok(commit);
  const receipt = JSON.parse(commit.opts.payload).receipts[0];
  assert.deepEqual(receipt, { issue_id: 'OSD-1', row: 2, field: 'layer2_response',
    old_value: 'Old L2', new_value: 'Delivered', row_version: 6 });
  assert.equal(out.overwrittenCells, 1);
  assert.equal(out.stampedRows, 1);
});

test('a guarded overwrite never touches a formula or a concurrently changed cell', () => {
  const plan = refreshPlan({ cells: [{ col: 17, value: 'Delivered', field: 'layer1_response',
    overwrite: true, from: 'Old L1', expected: 'Old L1' }] });
  for (const tabs of [
    { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Old L1' })], formulas: [[], Object.assign(Array(32).fill(''), { 16: '=1' })] } },
    { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Changed by user' })] } },
  ]) {
    const { ctx, calls } = load({ tabs, props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(plan) });
    const out = ctx.refreshDivisionFromDb();
    assert.equal(calls.cellWrites.length, 0);
    assert.equal(calls.fetch.length, 1, 'no audit commit for a blocked row');
    assert.equal(out.overwrittenCells, 0);
    assert.equal(out.stampedRows, 0);
  }
});

test('a stale AE baseline blocks the entire row before any write', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 30: '01-Dec-2026 05:45 AM' })] } },
    props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson(refreshPlan()),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(calls.cellWrites.length, 0);
  assert.equal(out.blockedCells, 1);
  assert.equal(out.stampedRows, 0);
});

test('an audit commit failure leaves a durable receipt and does not advance AD/AE', () => {
  const plan = refreshPlan({ cells: [{ col: 17, value: 'Delivered', field: 'layer1_response',
    overwrite: true, from: 'Old L1', expected: 'Old L1' }] });
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Old L1' })] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: (url) => url.endsWith('/commit') ? http(500, {}) : okJson(plan),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(out.overwrittenCells, 1);
  assert.equal(out.stampedRows, 0);
  assert.deepEqual(calls.cellWrites, [{ sheet: 'Active', row: 2, col: 17, value: 'Delivered' }]);
  const props = ctx.PropertiesService.getDocumentProperties();
  const receipt = JSON.parse(props.getProperty('DIVISION_REFRESH_RECEIPTS_r0'));
  const stamp = JSON.parse(props.getProperty('DIVISION_REFRESH_RECEIPTS_s0'));
  assert.equal(receipt.old_value, 'Old L1');
  assert.equal(stamp.row, 2);
});

test('a DB change after planning discards the stale receipt and does not stamp', () => {
  const plan = refreshPlan({ cells: [{ col: 17, value: 'Delivered', field: 'layer1_response',
    overwrite: true, from: 'Old L1', expected: 'Old L1' }] });
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow({ 16: 'Old L1' })] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: (url) => url.endsWith('/commit')
      ? okJson({ ok: true, recorded: 0, skipped: [{ issue_id: 'OSD-1', row: 2, field: 'layer1_response', reason: 'db_changed_since_refresh' }] })
      : okJson(plan),
  });
  const out = ctx.refreshDivisionFromDb();
  assert.equal(out.overwrittenCells, 1);
  assert.equal(out.stampedRows, 0);
  assert.deepEqual(calls.cellWrites, [{ sheet: 'Active', row: 2, col: 17, value: 'Delivered' }]);
  const keys = Object.keys(ctx.PropertiesService.getDocumentProperties().getProperties());
  assert.equal(keys.filter((k) => k.startsWith('DIVISION_REFRESH_RECEIPTS_')).length, 0);
});

test('refresh does not call the API when the secret is missing', () => {
  const { ctx, calls, logs } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } }, props: {},
  });
  ctx.refreshDivisionFromDb();
  assert.equal(calls.fetch.length, 0);
  assert.ok(logs.some((l) => /DIVISION_SYNC_SECRET is not set/.test(l)));
});

test('refresh retries 5xx but not 4xx', () => {
  const rejected = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => http(401, { error: 'unauthorized' }),
  });
  rejected.ctx.previewDivisionRefresh();
  assert.equal(rejected.calls.fetch.length, 1);

  const flaky = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, refreshRow()] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => http(500, {}),
  });
  flaky.ctx.previewDivisionRefresh();
  assert.equal(flaky.calls.fetch.length, 3);
});

test('installDivisionRefresh creates only the refresh timer, and is idempotent', () => {
  const first = load();
  first.ctx.installDivisionRefresh();
  assert.deepEqual(first.created, [['time', 'refreshDivisionFromDb', 15]]);

  const existing = [{ getHandlerFunction: () => 'refreshDivisionFromDb' }];
  const second = load({ triggers: existing });
  second.ctx.installDivisionRefresh();
  assert.deepEqual(second.created, []);
});

test('legacy Cloudflare refresh override is ignored in favor of Vercel', () => {
  const { ctx } = load({ props: { REFRESH_API: 'https://old.carrybee-tracker.workers.dev/' } });
  assert.equal(ctx.refreshApi_(), 'https://carrybee-escalation-tracker.vercel.app');
});

// ---------------------------------------------------------------- install / check

test('installDivisionSync creates Active + Ops on-edit triggers and all three timers', () => {
  const { ctx, created, protectionCalls } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } } });
  ctx.installDivisionSync();
  assert.deepEqual(created.filter((c) => c[0] === 'onEdit').map((c) => c[1]).sort(), ['divisionOpsIssuesOnEdit', 'onDivisionEdit']);
  const timers = created.filter((c) => c[0] === 'time');
  assert.equal(timers.length, 3);
  assert.deepEqual(timers.map((t) => t[1]).sort(), ['refreshDivisionFromDb', 'syncDivisionFromDb', 'syncDivisionOpsFromDb']);
  assert.ok(timers.every((t) => t[2] === 15));
  assert.equal(protectionCalls.filter((c) => c[0] === 'setDescription').length, 5);
});

test('installDivisionSync does not duplicate existing triggers', () => {
  const triggers = ['onDivisionEdit', 'divisionOpsIssuesOnEdit', 'syncDivisionFromDb', 'syncDivisionOpsFromDb', 'refreshDivisionFromDb']
    .map((fn) => ({ getHandlerFunction: () => fn }));
  const { ctx, created } = load({
    triggers, tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } },
  });
  ctx.installDivisionSync();
  assert.deepEqual(created, []);
});

function divisionProtectionDescription(tab, a1) {
  return `${PROTECTION_PREFIX}: ${tab}!${a1}`;
}

function protectionDouble(a1, state = {}) {
  return {
    getRange: () => ({ getA1Notation: () => a1 }),
    getDescription: () => state.description ?? '',
    setDescription(value) { state.description = value; },
    getWarningOnly: () => state.warningOnly ?? false,
    setWarningOnly(value) { state.warningOnly = value; },
    getDomainEdit: () => state.domainEdit ?? false,
    setDomainEdit(value) { state.domainEdit = value; },
    getEditors: () => state.editors ?? [],
    addEditor(email) { state.editors = [...(state.editors || []), { getEmail: () => email }]; },
    removeEditor(editor) { state.editors = (state.editors || []).filter((e) => e !== editor); },
    remove() { state.removed = true; },
  };
}

test('installDivisionProtections creates exactly the five requested owner-only ranges', () => {
  const { ctx, protectionCalls } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } } });
  assert.deepEqual(Array.from(ctx.installDivisionProtections()), EXPECTED_PROTECTIONS.map(([tab, a1]) => `${tab}!${a1}`));
  assert.deepEqual(protectionCalls.filter((c) => c[0] === 'setDescription').map((c) => c[3]).sort(), EXPECTED_PROTECTIONS.map(([tab, a1]) => `${PROTECTION_PREFIX}: ${tab}!${a1}`).sort());
  for (const [tab, a1] of EXPECTED_PROTECTIONS) {
    assert.ok(protectionCalls.some((c) => c[0] === 'setWarningOnly' && c[1] === tab && c[2] === a1 && c[3] === false));
    assert.ok(protectionCalls.some((c) => c[0] === 'setDomainEdit' && c[1] === tab && c[2] === a1 && c[3] === false));
  }
});

test('installDivisionProtections is idempotent and leaves unrelated protections alone', () => {
  const unrelatedState = { description: 'Team protection' };
  const managedState = {
    description: `${PROTECTION_PREFIX}: Active!A:P`, warningOnly: true, domainEdit: true,
    editors: [{ getEmail: () => 'outsider@example.com' }],
  };
  const { ctx, protectionCalls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } },
    protections: { Active: [protectionDouble('Q:T', unrelatedState), protectionDouble('A:P', managedState)] },
  });
  ctx.installDivisionProtections();
  ctx.installDivisionProtections();
  assert.equal(protectionCalls.filter((c) => c[0] === 'setDescription').length, 4);
  assert.equal(unrelatedState.description, 'Team protection');
  assert.equal(unrelatedState.warningOnly, undefined);
  assert.equal(unrelatedState.domainEdit, undefined);
  assert.equal(managedState.warningOnly, false);
  assert.equal(managedState.domainEdit, false);
  assert.deepEqual(managedState.editors.map((e) => e.getEmail()), ['Owner@Example.com']);
});

test('installDivisionProtections rejects an unmanaged protection on a requested range', () => {
  const { ctx, protectionCalls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } },
    protections: { 'Ops Issues': [protectionDouble('I:R', { description: 'Existing team rule' })] },
  });
  assert.throws(() => ctx.installDivisionProtections(), /unmanaged protection already exists for Ops Issues!I:R/);
  assert.ok(protectionCalls.every((c) => c[0] !== 'remove'));
});

test('removeDivisionProtections removes only managed protections', () => {
  const managedState = { description: `${PROTECTION_PREFIX}: Active!A:P` };
  const unrelatedState = { description: 'Team protection' };
  const { ctx } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } },
    protections: { Active: [protectionDouble('A:P', managedState), protectionDouble('Q:T', unrelatedState)] },
  });
  ctx.removeDivisionProtections();
  assert.equal(managedState.removed, true);
  assert.equal(unrelatedState.removed, undefined);
});

test('installDivisionSync installs protections as well as triggers', () => {
  const { ctx, protectionCalls } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS] }, 'Ops Issues': { rows: [['Issue ID']] } } });
  ctx.installDivisionSync();
  assert.equal(protectionCalls.filter((c) => c[0] === 'setDescription').length, 5);
});

test('checkDivisionSetup reports the division and where it came from', () => {
  const { ctx, logs } = load({
    name: 'OSD Meghna', props: { DIVISION_SYNC_SECRET: 'abcdefgh' },
    tabs: { Active: { rows: [ACTIVE_HEADERS, ['OSD-1']] }, 'Ops Issues': { rows: [['Issue ID']] } },
  });
  ctx.checkDivisionSetup();
  assert.ok(logs.some((l) => /Division    : Meghna/.test(l)));
  assert.ok(logs.some((l) => /spreadsheet name "OSD Meghna"/.test(l)));
  assert.ok(logs.some((l) => /Secret      : set \(8 chars\)/.test(l)));
  assert.ok(logs.some((l) => /Triggers    : NONE/.test(l)));
  assert.ok(logs.some((l) => /protections: NONE - run installDivisionProtections\(\)/.test(l)));
});

test('checkDivisionSetup warns when the detected division is not one of the 8', () => {
  const { ctx, logs } = load({ name: 'Escalation Tracker', props: { DIVISION: 'Nowhere' } });
  ctx.checkDivisionSetup();
  assert.ok(logs.some((l) => /WARNING.*"Nowhere" is not one of the 8/.test(l)));
});

test('checkDivisionSetup warns when Active!A1 is not Issue ID', () => {
  const { ctx, logs } = load({ tabs: { Active: { rows: [['Something Else'], ['OSD-1']] } } });
  ctx.checkDivisionSetup();
  assert.ok(logs.some((l) => /WARNING: Active!A1 is "Something Else"/.test(l)));
});

// ---------------------------------------------------------------- Ops Issues on-edit

const OPS_HEADERS = ['Issue ID', 'Issue Raise Time', 'Consignment ID', 'Merchant Name', 'Issue Category',
  'Issue Sub Category', 'HUB Feedback', 'HUB Name', 'KAM Name', 'Issue Status', 'Validation', 'KAM Feedback',
  'Team Lead Feedback'];
// A 13-cell Ops Issues row (A:M) with overrides by index.
const opsRow = (over = {}) => Object.assign(
  ['OPS-1', '30-Nov-2026 2:32 PM', 'F11249JN33T', 'Anabiya', 'Return Issue', 'Fake Customer', 'hub text',
    'Moulvibazar-Kulaura', 'Md. Rasel', 'In Progress', '', 'kam text', ''],
  over,
);
const opsTabs = (over = {}) => ({ 'Ops Issues': { rows: [OPS_HEADERS, opsRow(over)] } });

test('the Ops Issues trigger posts A:M for an editable column, with the touched index', () => {
  const { ctx, calls, sheetOf } = load({
    tabs: opsTabs(), props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson({ ok: true, applied: 1 }),
  });
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 13, 2)); // M = Team Lead Feedback
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].url, /\/api\/webhook\/division-ops$/);
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.division, 'Sylhet');
  assert.equal(body.row, 2);
  assert.equal(body.values.length, 13);
  assert.equal(body.values[0], 'OPS-1');
  assert.equal(body.values[12], '');
  assert.deepEqual(body.changed, [12]);
});

test('the Ops Issues trigger reports every editable column a paste covered', () => {
  const { ctx, calls, sheetOf } = load({
    tabs: opsTabs(), props: { DIVISION_SYNC_SECRET: 's' }, fetch: () => okJson({ ok: true, applied: 4 }),
  });
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 10, 2, 13)); // J..M
  assert.deepEqual(JSON.parse(calls.fetch[0].opts.payload).changed, [9, 10, 11, 12]);
});

test('the Active trigger reports only the editable columns inside a wide paste', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, applied: 1, changes: 1 }),
  });
  ctx.onDivisionEdit(editEvent(sheetOf('Active'), 16, 2, 22)); // P..V: Q,R,S,T and V are editable, P and U are not
  assert.deepEqual(JSON.parse(calls.fetch[0].opts.payload).changed, [16, 17, 18, 19, 21]);
});

test('the Ops Issues trigger ignores read-only columns', () => {
  const { ctx, calls, sheetOf } = load({ tabs: opsTabs(), props: { DIVISION_SYNC_SECRET: 's' } });
  const ops = sheetOf('Ops Issues');
  // A (id), B (raise time), I (KAM name) and N (Response Within, a formula) are not writable.
  for (const col of [1, 2, 9, 14]) ctx.onDivisionOpsEdit(editEvent(ops, col, 2));
  assert.equal(calls.fetch.length, 0);
});

test('the Ops Issues trigger ignores the Active tab, the header row and rows with no Issue ID', () => {
  const { ctx, calls, sheetOf } = load({
    tabs: { ...opsTabs({ 0: '' }), Active: { rows: [ACTIVE_HEADERS, ['OSD-1']] } }, props: { DIVISION_SYNC_SECRET: 's' },
  });
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Active'), 13, 2));   // wrong tab
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 13, 1)); // header row
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 13, 2)); // no Issue ID
  assert.equal(calls.fetch.length, 0);
});

test('the Ops Issues trigger logs why the app rejected a cell', () => {
  const { ctx, logs, sheetOf } = load({
    tabs: opsTabs(), props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => http(422, { ok: false, applied: 0, blocked: [{ field: 'issue_status', cell: 'J', error: 'Issue Status must be one of: Raised, Picked' }] }),
  });
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 10, 2));
  assert.ok(logs.some((l) => /REJECTED Ops Issues row 2 \[OPS-1\]: HTTP 422 J: Issue Status must be one of/.test(l)), logs.join('|'));
});

test('the Ops Issues trigger logs an accepted write with its change count', () => {
  const { ctx, logs, sheetOf } = load({
    tabs: opsTabs(), props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, applied: 2, changes: [{ field: 'issue_status' }, { field: 'team_lead_feedback' }] }),
  });
  ctx.onDivisionOpsEdit(editEvent(sheetOf('Ops Issues'), 10, 2, 13));
  assert.ok(logs.some((l) => /SYNCED Ops Issues row 2 \[OPS-1\]: 2 change\(s\)/.test(l)), logs.join('|'));
});

test('installDivisionOpsEdit creates one on-edit trigger, and does not duplicate it', () => {
  const { ctx, created } = load({ tabs: opsTabs() });
  ctx.installDivisionOpsEdit();
  assert.deepEqual(created, [['onEdit', 'onDivisionOpsEdit']]);

  const again = load({ tabs: opsTabs(), triggers: [{ getHandlerFunction: () => 'onDivisionOpsEdit' }] });
  again.ctx.installDivisionOpsEdit();
  assert.deepEqual(again.created, []);
});

test('installDivisionOpsEdit does nothing on a sheet with no Ops Issues tab', () => {
  const { ctx, created, logs } = load({ tabs: {} });
  ctx.installDivisionOpsEdit();
  assert.deepEqual(created, []);
  assert.ok(logs.some((l) => /no Ops Issues tab/.test(l)));
});

test('removeDivisionOpsEdit deletes only the Ops Issues trigger', () => {
  const keep = { getHandlerFunction: () => 'onDivisionEdit' };
  const drop = { getHandlerFunction: () => 'onDivisionOpsEdit' };
  const timer = { getHandlerFunction: () => 'syncDivisionOpsFromDb' };
  const { ctx, calls } = load({ triggers: [keep, drop, timer] });
  ctx.removeDivisionOpsEdit();
  assert.deepEqual(calls.deletedTriggers, [drop]);
});

// ---------------------------------------------------------------- Preview override

test('api_() is the production URL unless API_URL is set', () => {
  assert.equal(load().ctx.api_(), 'https://carrybee-escalation-tracker.vercel.app');
  const over = load({ props: { API_URL: 'https://carrybee-escalation-tracker-abc123.vercel.app/' } });
  assert.equal(over.ctx.api_(), 'https://carrybee-escalation-tracker-abc123.vercel.app', 'trailing slash trimmed');
  assert.ok(over.logs.some((l) => /API_URL override active/.test(l)));
});

test('api_() ignores a retired Cloudflare Worker override', () => {
  const { ctx, logs } = load({ props: { API_URL: 'https://carrybee-escalation-tracker.carrybee-tracker.workers.dev' } });
  assert.equal(ctx.api_(), 'https://carrybee-escalation-tracker.vercel.app');
  assert.ok(logs.some((l) => /Ignoring legacy Cloudflare/.test(l)));
});

test('the on-edit webhooks post to the override, so a Preview deployment can be tested', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } },
    props: { DIVISION_SYNC_SECRET: 's', API_URL: 'https://preview-x.vercel.app' },
    fetch: () => okJson({ ok: true, applied: 1, changes: 1 }),
  });
  ctx.onDivisionEdit(editEvent(sheetOf('Active'), 17, 2));
  assert.equal(calls.fetch[0].url, 'https://preview-x.vercel.app/api/webhook/division-sheet');
});

test('webhook posts carry the Bearer secret and the Deployment Protection bypass, and never log the token', () => {
  const row = ['OSD-1', ...Array(38).fill('')];
  const { ctx, calls, logs, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } },
    props: { DIVISION_SYNC_SECRET: 'sekret', VERCEL_BYPASS: 'bypass-token' },
    fetch: () => okJson({ ok: true, applied: 1, changes: 1 }),
  });
  ctx.onDivisionEdit(editEvent(sheetOf('Active'), 17, 2));
  assert.equal(calls.fetch[0].opts.headers.Authorization, 'Bearer sekret');
  assert.equal(calls.fetch[0].opts.headers['x-vercel-protection-bypass'], 'bypass-token');
  assert.ok(!logs.some((l) => /bypass-token/.test(l)), 'the bypass token must not be logged');
});

test('checkDivisionSetup flags an active API_URL override', () => {
  const { ctx, logs } = load({
    name: 'OSD Sylhet', props: { DIVISION_SYNC_SECRET: 'abcdefgh', API_URL: 'https://preview-x.vercel.app' },
    tabs: { Active: { rows: [ACTIVE_HEADERS, ['OSD-1']] }, 'Ops Issues': { rows: [['Issue ID']] } },
  });
  ctx.checkDivisionSetup();
  assert.ok(logs.some((l) => /API         : https:\/\/preview-x\.vercel\.app \(OVERRIDE - API_URL is set\)/.test(l)), logs.join('|'));
});

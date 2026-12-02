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

const ACTIVE_HEADERS = ['Issue ID', 'Timestamp', 'Email Address'];

// A minimal but honest Apps Script double: enough SpreadsheetApp / UrlFetchApp / ScriptApp to run the
// functions under test, and a record of what was written.
function load({ name = 'OSD Sylhet', props = {}, docProps = {}, tabs = {}, fetch = null, triggers = [] } = {}) {
  const logs = [];
  const calls = { fetch: [], inserted: [], written: [], cellWrites: [], formats: [], deletedTriggers: [] };
  const created = [];
  const documentProperties = { ...docProps };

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
      insertRows(at, n) { calls.inserted.push({ sheet: sheetName, at, n }); },
    };
  }

  const ss = {
    getName: () => name,
    getId: () => 'ss-test',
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
  return { ctx: sandbox, logs, calls, created, ss, sheetOf };
}

const okJson = (obj) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(obj) });
const http = (code, obj = {}) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });

// An on-edit event. The range's sheet must be the real stub, because onDivisionEdit reads the whole
// row back off it with getRange().
const editEvent = (sheet, col, row, lastRow = row, lastCol = col) => ({
  range: { getSheet: () => sheet, getColumn: () => col, getRow: () => row, getLastRow: () => lastRow, getLastColumn: () => lastCol },
});

// ---------------------------------------------------------------- the guard

test('the script defines its functions (an unterminated header comment would swallow the file)', () => {
  const { ctx } = load();
  for (const fn of ['onDivisionEdit', 'divisionOpsStampsForRow_', 'divisionOpsIssuesOnEdit', 'formatOpsIssueTimestamps',
    'sendRow', 'syncDivisionFromDb', 'syncDivisionOpsFromDb',
    'fetchMissing', 'appendRows', 'refreshContext_', 'fetchRefresh_', 'previewDivisionRefresh',
    'refreshBlankDivisionRows_', 'logRefreshBlankDivisionRows_',
    'refreshDivisionFromDb', 'installDivisionSync', 'removeDivisionSync', 'installDivisionRefresh',
    'removeDivisionRefresh', 'checkDivisionSetup', 'division_', 'secret_', 'api_', 'refreshApi_', 'refreshHeaders_']) {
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

test('Ops Issues stamps B when merchant or consignment is entered, and Q/R on status changes', () => {
  const { ctx } = load();
  const now = new Date('2026-12-02T08:00:00Z');
  const row = [];
  row[3] = 'Shop';
  const stamps = ctx.divisionOpsStampsForRow_(row, now);
  assert.deepEqual(Object.keys(stamps), ['2']);
  assert.equal(stamps[2], now);

  row[2] = 'Shop';
  row[10] = 'Picked';
  const picked = ctx.divisionOpsStampsForRow_(row, now);
  assert.equal(picked[2], undefined, 'raise time is stamped once');
  assert.equal(picked[17], now);

  row[17] = now;
  row[10] = 'Not Resolved';
  const closed = ctx.divisionOpsStampsForRow_(row, now);
  assert.equal(closed[17], undefined, 'pick helper is stamped once');
  assert.equal(closed[18], now);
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

test('formatOpsIssueTimestamps reformats B/Q/R without changing values', () => {
  const { ctx, calls } = load({ tabs: { 'Ops Issues': { rows: [['Issue ID'], ['OPS-1']] } } });
  ctx.formatOpsIssueTimestamps();
  assert.deepEqual(calls.formats.map((f) => [f.col, f.cols, f.format]), [
    [2, 1, 'dd-MMM-yyyy hh:mm AM/PM'],
    [17, 2, 'dd-MMM-yyyy hh:mm AM/PM'],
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
  const { ctx, created } = load();
  ctx.installDivisionSync();
  assert.deepEqual(created.filter((c) => c[0] === 'onEdit').map((c) => c[1]).sort(), ['divisionOpsIssuesOnEdit', 'onDivisionEdit']);
  const timers = created.filter((c) => c[0] === 'time');
  assert.equal(timers.length, 3);
  assert.deepEqual(timers.map((t) => t[1]).sort(), ['refreshDivisionFromDb', 'syncDivisionFromDb', 'syncDivisionOpsFromDb']);
  assert.ok(timers.every((t) => t[2] === 15));
});

test('installDivisionSync does not duplicate existing triggers', () => {
  const triggers = ['onDivisionEdit', 'divisionOpsIssuesOnEdit', 'syncDivisionFromDb', 'syncDivisionOpsFromDb', 'refreshDivisionFromDb']
    .map((fn) => ({ getHandlerFunction: () => fn }));
  const { ctx, created } = load({ triggers });
  ctx.installDivisionSync();
  assert.deepEqual(created, []);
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Runs apps-script/zone-sync.gs in a VM with the Apps Script globals stubbed, so the trigger logic
// is actually executed rather than eyeballed. Same approach (and same real-bug motivation) as
// tests/divisionScript.test.mjs: an unterminated header comment swallows the whole file while
// node --check still passes, so the first test guards that the functions exist.

const SRC = readFileSync(new URL('../apps-script/zone-sync.gs', import.meta.url), 'utf8');

const ACTIVE_HEADERS = ['Issue ID', ...Array(38).fill('')];

// Minimal but honest Apps Script double: enough SpreadsheetApp / UrlFetchApp / ScriptApp to run the
// functions under test, recording every fetch, cell write and trigger.
function load({ name = 'ISD Hub Sheet', props = {}, tabs = {}, fetch = null, triggers = [] } = {}) {
  const logs = [];
  const calls = { fetch: [], inserted: [], written: [], cellWrites: [], deletedTriggers: [] };
  const created = [];

  function range(sheetName, r, c, nr = 1, nc = 1) {
    const cells = (tabs[sheetName] && tabs[sheetName].rows) || [];
    return {
      getValues() {
        if (c === 1 && nc === 1) return cells.slice(r - 1, r - 1 + nr).map((row) => [row[0] ?? '']);
        return cells.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc));
      },
      getValue() { return (cells[r - 1] || [])[c - 1] ?? ''; },
      getFormula() { return ((tabs[sheetName] && tabs[sheetName].formulas) || [])[r - 1]?.[c - 1] || ''; },
      setValue(value) { calls.cellWrites.push({ sheet: sheetName, row: r, col: c, value }); },
      setNumberFormat() {},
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
    getId: () => 'ss-zone-test',
    getSheetByName: (t) => (tabs[t] ? sheetOf(t) : null),
  };

  const sandbox = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => props[k] }),
      getDocumentProperties: () => ({ getProperties: () => ({}) }),
    },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      newTrigger: (fn) => ({
        forSpreadsheet: () => ({ onEdit: () => ({ create: () => created.push(['onEdit', fn]) }) }),
        timeBased: () => ({ everyMinutes: (m) => ({ create: () => created.push(['time', fn, m]) }) }),
      }),
      getProjectTriggers: () => triggers,
      deleteTrigger: (t) => calls.deletedTriggers.push(t),
    },
    UrlFetchApp: { fetch: (url, opts) => { calls.fetch.push({ url, opts }); return fetch(url, opts); } },
    Utilities: {
      sleep: () => {},
      formatDate: (d) => `${String(d.getUTCDate()).padStart(2, '0')}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()} ${String((d.getUTCHours() + 6) % 24).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${((d.getUTCHours() + 6) % 24) < 12 ? 'AM' : 'PM'}`,
    },
    Logger: { log: (m) => logs.push(String(m)) },
    JSON,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'zone-sync.gs' });
  return { ctx: sandbox, logs, calls, created, sheetOf };
}

const okJson = (obj) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(obj) });
const http = (code, obj = {}) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });

// An on-edit event; getLastColumn() is what a paste across several cells reports.
const editEvent = (sheet, col, row, lastCol = col) => ({
  range: { getSheet: () => sheet, getColumn: () => col, getRow: () => row, getLastRow: () => row, getLastColumn: () => lastCol },
});

// A 32-cell A:AF data row: Issue ID, AD (row_version), AE (baseline) at indexes 29/30.
function afRow(over = {}) {
  const r = Array(32).fill('');
  r[0] = 'ISD-1';
  r[29] = '4';
  r[30] = '05-Dec-2026 01:00 AM';
  return Object.assign(r, over);
}

// ---------------------------------------------------------------- the guard

test('the script defines its functions (an unterminated header comment would swallow the file)', () => {
  const { ctx } = load();
  for (const fn of ['zone_', 'secret_', 'api_', 'authHeaders_', 'onZoneEdit', 'changedCols_', 'sendRow',
    'rejectedText_', 'postToApp_', 'syncZoneFromDb', 'fetchMissing', 'appendRows',
    'refreshBaseline_', 'refreshText_', 'refreshContext_', 'fetchRefresh_', 'refreshSkippedRows_',
    'logRefreshSkippedRows_', 'previewZoneRefresh', 'refreshRowStillCurrent_', 'refreshStampStillCurrent_',
    'writeRefreshStamp_', 'refreshZoneFromDb', 'installZoneSync', 'removeZoneSync', 'checkZoneSetup']) {
    assert.equal(typeof ctx[fn], 'function', `${fn} is not defined - the file may be all comment`);
  }
});

test('block comments are balanced', () => {
  const open = (SRC.match(/\/\*\*/g) || []).length;
  const close = (SRC.match(/\*\//g) || []).length;
  assert.equal(open, close, `${open} comment openers but ${close} closers`);
});

// ---------------------------------------------------------------- zone detection

test('the zone is read off the spreadsheet name', () => {
  assert.equal(load({ name: 'ISD Hub Sheet' }).ctx.zone_().zone, 'ISD');
  assert.equal(load({ name: 'CTG Response Sheet' }).ctx.zone_().zone, 'CTG');
  assert.equal(load({ name: 'isd-master' }).ctx.zone_().zone, 'ISD');
});

test('a ZONE script property wins over the spreadsheet name', () => {
  const { ctx } = load({ name: 'ISD Hub Sheet', props: { ZONE: 'CTG' } });
  assert.equal(ctx.zone_().zone, 'CTG');
  assert.match(ctx.zone_().source, /script property/);
});

test('an undetected zone returns null instead of guessing', () => {
  const { ctx, logs } = load({ name: 'Escalation Tracker' });
  assert.equal(ctx.zone_().zone, null);
  ctx.syncZoneFromDb();
  assert.ok(logs.some((l) => /zone not detected/.test(l)));
});

// ---------------------------------------------------------------- on-edit (spec point 2)

test('on-edit posts the whole row to the zone webhook with the touched indexes', () => {
  const row = ['ISD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, applied: 1, changes: 1 }),
  });
  ctx.onZoneEdit(editEvent(sheetOf('Active'), 17, 2)); // Q = layer1_response
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].url, /\/api\/webhook\/zone-sheet$/);
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.zone, 'ISD');
  assert.equal(body.row, 2);
  assert.equal(body.values.length, 39);
  assert.equal(body.values[0], 'ISD-1');
  assert.deepEqual(body.changed, [16]);
  assert.equal(typeof body.secret, 'string');
});

test('on-edit ignores every non-writable column', () => {
  const row = ['ISD-1', ...Array(38).fill('')];
  const { ctx, calls, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } } });
  const active = sheetOf('Active');
  for (const col of [1, 2, 10, 16, 21, 25, 30, 31, 33, 39]) ctx.onZoneEdit(editEvent(active, col, 2));
  assert.equal(calls.fetch.length, 0, 'read-only columns must not be sent');
});

test('on-edit ignores the header row and rows with no Issue ID', () => {
  const { ctx, calls, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, Array(39).fill('')] } } });
  const active = sheetOf('Active');
  ctx.onZoneEdit(editEvent(active, 17, 1));
  ctx.onZoneEdit(editEvent(active, 17, 2));
  assert.equal(calls.fetch.length, 0);
});

test('on-edit does nothing when the secret is missing', () => {
  const row = ['ISD-1', ...Array(38).fill('')];
  const { ctx, calls, logs, sheetOf } = load({ tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: {} });
  ctx.onZoneEdit(editEvent(sheetOf('Active'), 17, 2));
  assert.equal(calls.fetch.length, 0);
  assert.ok(logs.some((l) => /DIVISION_SYNC_SECRET is not set/.test(l)));
});

test('a 4xx is not retried, a 5xx is', () => {
  const row = ['ISD-1', ...Array(38).fill('')];
  const base = { tabs: { Active: { rows: [ACTIVE_HEADERS, row] } }, props: { DIVISION_SYNC_SECRET: 's' } };
  const rejected = load({ ...base, fetch: () => http(401, { error: 'unauthorized' }) });
  rejected.ctx.onZoneEdit(editEvent(rejected.sheetOf('Active'), 17, 2));
  assert.equal(rejected.calls.fetch.length, 1, '401 must not be retried');

  const flaky = load({ ...base, fetch: () => http(500, {}) });
  flaky.ctx.onZoneEdit(editEvent(flaky.sheetOf('Active'), 17, 2));
  assert.equal(flaky.calls.fetch.length, 3, '500 retries up to MAX_ATTEMPTS');
});

// ---------------------------------------------------------------- feed (spec point 1)

test('the feed is asked for only the ids already on the sheet, via POST', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, ['ISD-1'], ['ISD-2']] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson({ ok: true, rows: [] }),
  });
  ctx.syncZoneFromDb();
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].url, /\/api\/zones\/feed$/);
  assert.equal(calls.fetch[0].opts.method, 'post');
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.zone, 'ISD');
  assert.deepEqual(body.have, ['ISD-1', 'ISD-2']);
});

test('appendRows inserts rows before writing (getRange past the grid throws)', () => {
  const calls = { inserted: [], written: [] };
  const sheet = { insertRows: (at, n) => calls.inserted.push({ at, n }), getRange: () => ({ setValues: (v) => calls.written.push(v) }) };
  const { ctx } = load();
  ctx.appendRows(sheet, 2, [['a', 'b'], ['c', 'd']], 'Active');
  assert.deepEqual(calls.inserted, [{ at: 3, n: 2 }]);
  assert.equal(calls.written.length, 1, 'one block write after the insert');
});

test('appendRows aborts on a ragged payload instead of writing a broken block', () => {
  const calls = { inserted: [], written: [] };
  const sheet = { insertRows: (at, n) => calls.inserted.push({ at, n }), getRange: () => ({ setValues: (v) => calls.written.push(v) }) };
  const { ctx, logs } = load();
  ctx.appendRows(sheet, 2, [['a', 'b'], ['c']], 'Active');
  assert.equal(calls.inserted.length, 0);
  assert.equal(calls.written.length, 0);
  assert.ok(logs.some((l) => /FEED ABORTED/.test(l)));
});

// ---------------------------------------------------------------- refresh (spec points 3, 4 + fills)

const REFRESH_PLAN = {
  ok: true,
  updates: [{
    row: 2, issue_id: 'ISD-1',
    cells: [{ col: 17, value: 'Filled', field: 'layer1_response', expected: '' }],
    db_row_version: 5, baseline_ad: '4', baseline_ae: '05-Dec-2026 01:00 AM',
    row_version: 5, stamp: '05-Dec-2026 02:00 AM',
  }],
  differs: [],
  derived: [{ row: 2, y: '05-Dec-2026 03:00 AM', cells: ['pick', 'res', 'overall'], layer_times: ['t1', 't2', 't3'] }],
  skipped: 0, skipped_rows: [],
};

test('preview sends A:AF and writes nothing', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, afRow()] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(REFRESH_PLAN),
  });
  const out = ctx.previewZoneRefresh();
  assert.ok(out.ok);
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].url, /\/api\/zones\/refresh$/);
  const body = JSON.parse(calls.fetch[0].opts.payload);
  assert.equal(body.zone, 'ISD');
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].values.length, 32, 'A:AF');
  assert.equal(calls.cellWrites.length, 0, 'preview must not write');
  assert.equal(calls.written.length, 0, 'preview must not write');
});

test('refresh fills a blank cell, stamps AD/AE, and writes Y/AG:AI/AK:AM', () => {
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, afRow()] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(REFRESH_PLAN),
  });
  const out = ctx.refreshZoneFromDb();
  assert.ok(out.ok);
  const writes = calls.cellWrites;
  assert.ok(writes.some((w) => w.row === 2 && w.col === 17 && w.value === 'Filled'), 'blank Q filled');
  assert.ok(writes.some((w) => w.row === 2 && w.col === 30 && w.value === '5'), 'AD stamped');
  assert.ok(writes.some((w) => w.row === 2 && w.col === 31 && w.value === '05-Dec-2026 02:00 AM'), 'AE stamped');
  assert.ok(writes.some((w) => w.row === 2 && w.col === 25 && w.value === '05-Dec-2026 03:00 AM'), 'Y filled only where blank');
  const blocks = calls.written;
  assert.ok(blocks.some((b) => b.row === 2 && b.col === 33 && b.cols === 3), 'AG:AI derived block');
  assert.ok(blocks.some((b) => b.row === 2 && b.col === 37 && b.cols === 3), 'AK:AM layer-time block');
});

test('refresh never writes a non-blank cell and blocks the whole row', () => {
  const occupied = afRow();
  occupied[16] = 'Typed on sheet';
  const plan = structuredClone(REFRESH_PLAN);
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, occupied] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(plan),
  });
  const out = ctx.refreshZoneFromDb();
  assert.ok(out);
  // Derived cells (Y/AG:AI/AK:AM) are server-owned and still land; fills and stamps do not.
  assert.ok(!calls.cellWrites.some((w) => w.col === 17), 'no fill on a guarded row');
  assert.ok(!calls.cellWrites.some((w) => w.col === 30 || w.col === 31), 'a blocked row is not stamped');
});

test('a stale AE baseline blocks the entire row before any write', () => {
  const plan = structuredClone(REFRESH_PLAN);
  plan.updates[0].baseline_ae = '04-Dec-2026 11:00 PM';
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, afRow()] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(plan),
  });
  ctx.refreshZoneFromDb();
  assert.ok(!calls.cellWrites.some((w) => w.col === 17), 'no fill');
  assert.ok(!calls.cellWrites.some((w) => w.col === 30 || w.col === 31), 'no stamp');
});

test('a row reported as different is filled but not stamped', () => {
  const plan = structuredClone(REFRESH_PLAN);
  plan.differs = [{ row: 2, issue_id: 'ISD-1', field: 'layer1_response', sheet: 'x', db: 'y' }];
  const { ctx, calls } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, afRow()] } },
    props: { DIVISION_SYNC_SECRET: 's' },
    fetch: () => okJson(plan),
  });
  ctx.refreshZoneFromDb();
  assert.ok(calls.cellWrites.some((w) => w.col === 17), 'the fill still lands');
  assert.ok(!calls.cellWrites.some((w) => w.col === 30 || w.col === 31), 'but AD/AE stay put');
});

test('refresh does not call the API when the secret is missing', () => {
  const { ctx, calls, logs } = load({
    tabs: { Active: { rows: [ACTIVE_HEADERS, afRow()] } }, props: {},
  });
  ctx.refreshZoneFromDb();
  assert.equal(calls.fetch.length, 0);
  assert.ok(logs.some((l) => /DIVISION_SYNC_SECRET is not set/.test(l)));
});

// ---------------------------------------------------------------- install / check

test('installZoneSync creates the on-edit trigger and both timers, and is idempotent', () => {
  const first = load({ props: { ZONE: 'ISD' } });
  first.ctx.installZoneSync();
  assert.deepEqual(first.created, [
    ['onEdit', 'onZoneEdit'],
    ['time', 'syncZoneFromDb', 15],
    ['time', 'refreshZoneFromDb', 15],
  ]);

  const again = load({
    props: { ZONE: 'ISD' },
    triggers: [{ getHandlerFunction: () => 'onZoneEdit' }, { getHandlerFunction: () => 'syncZoneFromDb' }, { getHandlerFunction: () => 'refreshZoneFromDb' }],
  });
  again.ctx.installZoneSync();
  assert.equal(again.created.length, 0, 'no duplicate triggers');
});

test('installZoneSync refuses to install when the zone is not detected', () => {
  const { ctx, created, logs } = load({ name: 'Mystery Sheet' });
  ctx.installZoneSync();
  assert.equal(created.length, 0);
  assert.ok(logs.some((l) => /zone not detected/.test(l)));
});

test('removeZoneSync deletes exactly the three zone triggers', () => {
  const triggers = [
    { getHandlerFunction: () => 'onZoneEdit' },
    { getHandlerFunction: () => 'syncZoneFromDb' },
    { getHandlerFunction: () => 'refreshZoneFromDb' },
    { getHandlerFunction: () => 'someoneElsesTrigger' },
  ];
  const { ctx, calls } = load({ props: { ZONE: 'CTG' }, triggers });
  ctx.removeZoneSync();
  assert.equal(calls.deletedTriggers.length, 3);
  assert.ok(!calls.deletedTriggers.some((t) => t.getHandlerFunction() === 'someoneElsesTrigger'));
});

test('checkZoneSetup reports the zone, the secret and a too-narrow grid', () => {
  const narrow = load({
    name: 'ISD Hub Sheet', props: { DIVISION_SYNC_SECRET: 'abcdef' },
    tabs: { Active: { rows: [['Issue ID', 'Timestamp', 'Email']] } },
  });
  narrow.ctx.checkZoneSetup();
  assert.ok(narrow.logs.some((l) => /Zone\s+: ISD/.test(l)));
  assert.ok(narrow.logs.some((l) => /Secret\s+: set \(6 chars\)/.test(l)));
  assert.ok(narrow.logs.some((l) => /only 3 columns/.test(l)), 'a narrow grid must warn');

  const wide = load({
    name: 'CTG Sheet', props: { DIVISION_SYNC_SECRET: 'abcdef' },
    tabs: { Active: { rows: [ACTIVE_HEADERS] } },
  });
  wide.ctx.checkZoneSetup();
  assert.ok(wide.logs.some((l) => /Zone\s+: CTG/.test(l)));
  assert.ok(!wide.logs.some((l) => /only \d+ columns/.test(l)));
});

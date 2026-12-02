import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLAIM_STALE_MS } from '../lib/sheetQueue.mjs';
import { CRON_BATCHES_PER_SHEET, drainQueuedSheets, queuedSheetIds } from '../lib/sheetQueueCron.mjs';

const NOW = 1_800_000_000_000;
const iso = (ms) => new Date(ms).toISOString();

test('queuedSheetIds: queued work and stale processing work are eligible; fresh processing is not', () => {
  const rows = [
    { spreadsheet_id: 'OSD', status: 'queued', updated_at: iso(NOW) },
    { spreadsheet_id: 'ISD', status: 'processing', updated_at: iso(NOW - CLAIM_STALE_MS - 1) },
    { spreadsheet_id: 'CTG', status: 'processing', updated_at: iso(NOW - CLAIM_STALE_MS + 1) },
    { spreadsheet_id: null, status: 'queued', updated_at: iso(NOW) },
    { spreadsheet_id: 'DONE', status: 'success', updated_at: iso(NOW) },
  ];
  assert.deepEqual(queuedSheetIds(rows, NOW).sort(), ['ISD', 'OSD']);
});

test('queuedSheetIds: an invalid processing timestamp is recovered rather than ignored forever', () => {
  assert.deepEqual(queuedSheetIds([{ spreadsheet_id: 'OSD', status: 'processing', updated_at: 'bad' }], NOW), ['OSD']);
});

function fakeSb(rows) {
  return {
    from(table) {
      assert.equal(table, 'sync_log');
      const q = {
        select() { return q; },
        in() { return q; },
        not() { return q; },
        order() { return q; },
        limit() { return q; },
        then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
      };
      return q;
    },
  };
}

test('drainQueuedSheets: drains eligible sheets in priority order and stops when a sheet is empty', async () => {
  const calls = [];
  const drain = async (args) => {
    calls.push(args.spreadsheetId);
    return { busy: false, done: 2, failed: 0, more: false };
  };
  const out = await drainQueuedSheets({
    sb: fakeSb([
      { spreadsheet_id: 'ISD', status: 'queued', updated_at: iso(NOW) },
      { spreadsheet_id: 'OSD', status: 'queued', updated_at: iso(NOW) },
    ]),
    writeJob: async () => {},
    holder: 'cron-test',
    prioritySheetIds: ['OSD', 'ISD'],
    nowMs: () => NOW,
    drain,
  });
  assert.deepEqual(calls, ['OSD', 'ISD']);
  assert.deepEqual(out, { sheets: 2, busy: false, done: 4, failed: 0, more: false, errors: [] });
});

test('drainQueuedSheets: continues bounded batches while more work remains', async () => {
  let osdCalls = 0;
  const drain = async ({ spreadsheetId }) => {
    if (spreadsheetId !== 'OSD') return { busy: false, done: 0, failed: 0, more: false };
    osdCalls++;
    return { busy: false, done: 10, failed: 0, more: osdCalls === 1 };
  };
  const out = await drainQueuedSheets({
    sb: fakeSb([{ spreadsheet_id: 'OSD', status: 'queued', updated_at: iso(NOW) }]),
    writeJob: async () => {},
    holder: 'cron-test',
    nowMs: () => NOW,
    drain,
  });
  assert.equal(osdCalls, 2);
  assert.equal(out.done, 20);
  assert.equal(out.more, true);
});

test('drainQueuedSheets: a busy sheet is recorded and does not block other sheets', async () => {
  const seen = [];
  const drain = async ({ spreadsheetId }) => {
    seen.push(spreadsheetId);
    return spreadsheetId === 'OSD'
      ? { busy: true, done: 0, failed: 0, more: false }
      : { busy: false, done: 1, failed: 0, more: false };
  };
  const out = await drainQueuedSheets({
    sb: fakeSb([
      { spreadsheet_id: 'OSD', status: 'queued', updated_at: iso(NOW) },
      { spreadsheet_id: 'ISD', status: 'queued', updated_at: iso(NOW) },
    ]),
    writeJob: async () => {},
    holder: 'cron-test',
    prioritySheetIds: ['OSD', 'ISD'],
    nowMs: () => NOW,
    drain,
  });
  assert.deepEqual(seen, ['OSD', 'ISD']);
  assert.equal(out.busy, true);
  assert.equal(out.done, 1);
});

test('drainQueuedSheets: one sheet error is reported while later sheets still drain', async () => {
  const seen = [];
  const drain = async ({ spreadsheetId }) => {
    seen.push(spreadsheetId);
    if (spreadsheetId === 'OSD') throw new Error('quota');
    return { busy: false, done: 1, failed: 0, more: false };
  };
  const out = await drainQueuedSheets({
    sb: fakeSb([
      { spreadsheet_id: 'OSD', status: 'queued', updated_at: iso(NOW) },
      { spreadsheet_id: 'ISD', status: 'queued', updated_at: iso(NOW) },
    ]),
    writeJob: async () => {},
    holder: 'cron-test',
    prioritySheetIds: ['OSD', 'ISD'],
    nowMs: () => NOW,
    drain,
  });
  assert.deepEqual(seen, ['OSD', 'ISD']);
  assert.equal(out.done, 1);
  assert.deepEqual(out.errors, [{ spreadsheetId: 'OSD', error: 'quota' }]);
});

test('drainQueuedSheets: the default batch bound is deliberately small', () => {
  assert.equal(CRON_BATCHES_PER_SHEET, 2);
});

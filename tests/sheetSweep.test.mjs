// Pure classification/ordering logic for the one-off sheet row sweep (lib/sheetSweep.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planSweepRows, runsDescending, isFullBlankRow, inventorySheetIds, SWEEP_FIRST_DATA_ROW,
} from '../lib/sheetSweep.mjs';

test('planSweepRows separates ID-less candidates, archived rows and live rows', () => {
  const archivedIds = new Set(['CB-1', 'CB-3']);
  // index 0 = sheet row 2
  const colValues = [['CB-1'], [], ['CB-2'], [''], ['CB-3'], ['CB-4']];
  const plan = planSweepRows(colValues, archivedIds);
  assert.deepEqual(plan.candidates, [3, 5]); // rows with no Issue ID (full-row check pending)
  assert.deepEqual(plan.archived, [2, 6]); // rows whose Issue ID is archived
  assert.equal(plan.live, 2); // CB-2, CB-4 kept
  assert.equal(SWEEP_FIRST_DATA_ROW, 2);
});

test('planSweepRows tolerates bare values and whitespace ids', () => {
  const plan = planSweepRows(['CB-9', '   ', 'CB-10'], new Set(['CB-10']), { firstRow: 2 });
  assert.equal(plan.live, 1);
  assert.deepEqual(plan.candidates, [3]);
  assert.deepEqual(plan.archived, [4]);
});

test('isFullBlankRow only accepts rows where every cell is empty', () => {
  assert.equal(isFullBlankRow(undefined), true);
  assert.equal(isFullBlankRow([]), true);
  assert.equal(isFullBlankRow(['', '  ', null]), true);
  assert.equal(isFullBlankRow(['', 'data']), false);
  assert.equal(isFullBlankRow(['CB-1']), false);
});

test('runsDescending merges contiguous rows and orders bottom-up', () => {
  // rows 2,3,4 contiguous; 10 singleton; 20,21 contiguous
  const runs = runsDescending([3, 2, 10, 21, 4, 20]);
  assert.deepEqual(runs, [
    { startRow: 20, endRow: 21 },
    { startRow: 10, endRow: 10 },
    { startRow: 2, endRow: 4 },
  ]);
  // Bottom-up guarantee: each run starts at a higher row than the previous one,
  // so deleting it cannot shift the indices of runs still to come.
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i].endRow < runs[i - 1].startRow);
  assert.deepEqual(runsDescending([]), []);
  assert.deepEqual(runsDescending([5, 5, 5]), [{ startRow: 5, endRow: 5 }]);
});

test('inventorySheetIds resolves hubs, divisions, IR, Sort and TNL from env', () => {
  const env = {
    SHEET_OSD: 'osd-id',
    SHEET_ISD: 'isd-id',
    SHEET_CTG: 'ctg-id',
    IR_SHEET_ID: 'ir-id',
    SHEET_CENTRAL_SORT: 'sort-id',
    SHEET_TNL: 'tnl-id',
    SHEET_OSD_SYLHET: 'sylhet-id',
    SHEET_OSD_RANGPUR: 'rangpur-id',
    SHEET_OSD_RAJSHAHI: 'rajshahi-id',
    SHEET_OSD_KHULNA: 'khulna-id',
    SHEET_OSD_MEGHNA: 'meghna-id',
    SHEET_OSD_BARISHAL: 'barishal-id',
    SHEET_OSD_DHAKA: 'dhaka-id',
    // Mymensingh intentionally absent: the checked-in fallback must be used.
  };
  const inventory = inventorySheetIds(env);
  const byLabel = Object.fromEntries(inventory.map((sheet) => [sheet.label, sheet.spreadsheetId]));
  assert.equal(byLabel.OSD, 'osd-id');
  assert.equal(byLabel.ISD, 'isd-id');
  assert.equal(byLabel.CTG, 'ctg-id');
  assert.equal(byLabel.IR, 'ir-id');
  assert.equal(byLabel['Central Sort'], 'sort-id');
  assert.equal(byLabel.TNL, 'tnl-id');
  assert.equal(byLabel.Mymensingh, '1p9FDmhRcftofl6b7ReprJsM2Qbq_7U2UvCyKtKCLMc8');
  assert.equal(inventory.length, 14); // 3 hubs + 8 divisions + IR + Sort + TNL
  // Empty ids are skipped, duplicates collapse to one entry (Mymensingh always
  // resolves through its checked-in fallback).
  const sparse = inventorySheetIds({ SHEET_OSD: ' only-one ', SHEET_ISD: 'only-one', SHEET_CTG: '' });
  assert.deepEqual(sparse, [
    { label: 'OSD', spreadsheetId: 'only-one' },
    { label: 'Mymensingh', spreadsheetId: '1p9FDmhRcftofl6b7ReprJsM2Qbq_7U2UvCyKtKCLMc8' },
  ]);
});

test('sweep cron route is armed-gated, queue-guarded and secret-authed', async () => {
  const { readFile } = await import('node:fs/promises');
  const route = await readFile(new URL('../app/api/cron/sweep-sheet-rows/route.js', import.meta.url), 'utf8');
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /DIVISION_SYNC_SECRET/);
  assert.match(route, /sweep-sheet-rows:armed/);
  assert.match(route, /queue_busy/);
  assert.match(route, /inventorySheetIds/);
  assert.match(route, /sweepSpreadsheet/);
  assert.match(route, /disarmed/);
});

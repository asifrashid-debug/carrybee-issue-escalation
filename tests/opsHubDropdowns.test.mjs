import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  HUB_COLUMN_INDEX, MIN_VALIDATION_ROW_COUNT, validationRowCount, activeHubsForDivision,
  requireHubDropdownValues, hubNameValidationRequest, opsCategoryListValues,
  opsNamedRangeDefinitions, OPS_SUBCATEGORY_FORMULA,
} from '../lib/opsHubDropdowns.mjs';
import { DIVISIONS } from '../lib/divisionRows.mjs';
import { OPS_HEADERS } from '../lib/opsIssues.mjs';

const categories = JSON.parse(readFileSync(new URL('../data/ops_categories.json', import.meta.url), 'utf8'));
const hubs = [
  { hub_name: 'Sylhet-Fenchuganj', zone: 'OSD', division: 'Sylhet', is_active: true },
  { hub_name: 'Sylhet-Beanibazar', zone: 'OSD', division: 'Sylhet', is_active: true },
  { hub_name: 'Sylhet-Inactive', zone: 'OSD', division: 'Sylhet', is_active: false },
  { hub_name: 'Rangpur-Sadar', zone: 'OSD', division: 'Rangpur', is_active: true },
  { hub_name: 'Old Central', zone: 'ISD', division: 'Sylhet', is_active: true },
  { hub_name: 'Wrong Division', zone: 'OSD', division: 'Dhaka', is_active: true },
];

test('HUB Name is column H in the shared Ops Issues layout', () => {
  assert.equal(HUB_COLUMN_INDEX, 7);
  assert.equal(OPS_HEADERS[HUB_COLUMN_INDEX], 'HUB Name');
});

test('hub dropdown includes only active OSD hubs from the selected division, sorted', () => {
  assert.deepEqual(activeHubsForDivision(hubs, 'Sylhet'), ['Sylhet-Beanibazar', 'Sylhet-Fenchuganj']);
});

test('a division with no active OSD hubs fails closed', () => {
  assert.throws(() => requireHubDropdownValues([], 'Sylhet'), /No active OSD hubs.*Sylhet/);
  assert.throws(() => activeHubsForDivision(hubs, 'Chattogram'), /Unknown division/);
});

test('strict H dropdown covers H2:H5000 and preserves exact hub spelling', () => {
  const request = hubNameValidationRequest(123, 'Sylhet', ['Sylhet-Beanibazar', 'Sylhet-Fenchuganj']);
  const dv = request.setDataValidation;
  assert.deepEqual(dv.range, {
    sheetId: 123, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 7, endColumnIndex: 8,
  });
  assert.equal(dv.rule.condition.type, 'ONE_OF_LIST');
  assert.deepEqual(dv.rule.condition.values, [
    { userEnteredValue: 'Sylhet-Beanibazar' }, { userEnteredValue: 'Sylhet-Fenchuganj' },
  ]);
  assert.equal(dv.rule.strict, true);
  assert.equal(dv.rule.showCustomUi, true);
});

test('existing sheets taller than 5000 rows keep their full validation coverage', () => {
  assert.equal(validationRowCount(4015), 5000);
  assert.equal(validationRowCount(4999), 5000);
  assert.equal(validationRowCount(5000), 5000);
  assert.equal(validationRowCount(6200), 6200);
  assert.equal(MIN_VALIDATION_ROW_COUNT, 5000);
});

test('category helper values and named ranges match the Apps Script dropdowns', () => {
  const values = opsCategoryListValues(categories);
  assert.deepEqual(values[0], ['Entry Issue', 'Forcefully Taken', 'Pickup Issue', 'Product Issue', 'Return Issue', 'Unprofessional Behave']);
  assert.deepEqual(values[1], ['Delay Entry', 'Product Issue', 'Pickup Delay', 'Unethical Product', 'Fake Customer', 'Misbehave from merchant']);
  assert.equal(values.length, 6);
  const definitions = opsNamedRangeDefinitions(categories);
  assert.deepEqual(definitions[0], {
    name: 'OPS_SUB_ENTRY_ISSUE', startRowIndex: 1, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 1,
  });
  assert.equal(definitions.at(-1).name, 'OPS_SUB_EMPTY');
  assert.equal(definitions.at(-1).startColumnIndex, categories.length);
  assert.match(OPS_SUBCATEGORY_FORMULA, /INDIRECT\("OPS_SUB_"/);
});

test('installer targets all eight divisions and validates H without a values write', () => {
  const source = readFileSync(new URL('../scripts/sync-ops-category-dropdowns.mjs', import.meta.url), 'utf8');
  assert.match(source, /divisions = DIVISIONS/);
  assert.equal(DIVISIONS.length, 8);
  assert.match(source, /hubNameValidationRequest/);
  assert.match(source, /validationRowCount/);
  assert.doesNotMatch(source, /spreadsheets\.values\.(update|append|batchUpdate|clear)/);
  assert.doesNotMatch(source, /range:\s*[`'"]\$\{OPS_SHEET\}/, 'installer must not target issue cell values');
});

test('Apps Script category helper stays in sync with the shared category data', () => {
  const source = readFileSync(new URL('../apps-script/division-sync.gs', import.meta.url), 'utf8');
  const block = source.match(/var OPS_CATEGORIES = (\[[\s\S]*?\]);\nvar OPS_CATEGORY_SUBCATEGORIES = (\{[\s\S]*?\n\});/);
  assert.ok(block, 'category definitions are present');
  const context = vm.createContext({});
  vm.runInContext(`result = { categories: ${block[1]}, subcategories: ${block[2]} };`, context);
  assert.deepEqual(Array.from(context.result.categories), categories.map((row) => row.category));
  assert.deepEqual(JSON.parse(JSON.stringify(context.result.subcategories)),
    Object.fromEntries(categories.map((row) => [row.category, row.sub_categories])));
  assert.ok(source.includes("var OPS_SUBCATEGORY_FORMULA = '" + OPS_SUBCATEGORY_FORMULA + "'"));
});

test('Apps Script installer also writes a strict H validation and never an H value', () => {
  const source = readFileSync(new URL('../apps-script/division-sync.gs', import.meta.url), 'utf8');
  const installer = source.slice(source.indexOf('function installOpsCategoryDropdowns()'), source.indexOf('function divisionProtectionDescription_'));
  assert.match(installer, /startColumnIndex: 7, endColumnIndex: 8/);
  assert.match(installer, /values: OPS_HUB_NAMES\.map/);
  assert.match(installer, /strict: true/);
  assert.match(installer, /OPS_HUB_NAMES\.length/);
  assert.doesNotMatch(installer, /getRange\([^)]*,\s*8[^)]*\)\.(setValue|setValues|clearContent)/);
});

test('CLI parses dry-run and selected divisions without live calls', async () => {
  const { parseArgs } = await import('../scripts/sync-ops-category-dropdowns.mjs');
  assert.deepEqual(parseArgs([]), { dryRun: false, divisions: DIVISIONS });
  assert.deepEqual(parseArgs(['--dry', 'Sylhet', 'Dhaka']), { dryRun: true, divisions: ['Sylhet', 'Dhaka'] });
  assert.throws(() => parseArgs(['--dry', 'Chattogram']), /Unknown division/);
});

test('all division spreadsheet IDs are validated before any sheet or hub call', async () => {
  const { syncOpsDropdowns } = await import('../scripts/sync-ops-category-dropdowns.mjs');
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    SHEET_OSD_SYLHET: 'sylhet-sheet',
  };
  const forbidden = () => { assert.fail('no network client should be created'); };
  await assert.rejects(syncOpsDropdowns({ divisions: ['Sylhet', 'Rangpur'], env, sheets: forbidden, sb: forbidden }), /SHEET_OSD_RANGPUR is not set/);
});

test('a division without active OSD hubs aborts before reading or writing sheets', async () => {
  const { syncOpsDropdowns } = await import('../scripts/sync-ops-category-dropdowns.mjs');
  let sheetReads = 0;
  let sheetWrites = 0;
  const sheets = { spreadsheets: {
    get: async () => { sheetReads++; return { data: {} }; },
    batchUpdate: async () => { sheetWrites++; },
  } };
  const sb = { from: () => {
    const query = {
      select() { return query; }, eq() { return query; },
      then(resolve) { resolve({ data: [{ hub_name: 'Inactive', zone: 'OSD', division: 'Sylhet', is_active: false }], error: null }); },
    };
    return query;
  } };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    SHEET_OSD_SYLHET: 'sylhet-sheet',
  };
  await assert.rejects(syncOpsDropdowns({ divisions: ['Sylhet'], env, sheets, sb }), /No active OSD hubs.*Sylhet/);
  assert.equal(sheetReads, 0);
  assert.equal(sheetWrites, 0);
});

test('dry-run builds the full install plan without any sheet mutation', async () => {
  const { syncOpsDropdowns } = await import('../scripts/sync-ops-category-dropdowns.mjs');
  const writes = [];
  const sheets = { spreadsheets: {
    get: async () => ({ data: { sheets: [
      { properties: { title: 'Ops Issues', sheetId: 10, gridProperties: { rowCount: 4015, columnCount: 26 } } },
      { properties: { title: 'Ops Category Lists', sheetId: 20, gridProperties: { rowCount: 10, columnCount: 7 } } },
    ] } }),
    batchUpdate: async (request) => { writes.push(request); },
  } };
  const sb = { from: (table) => {
    assert.equal(table, 'hub_master');
    const query = {
      select() { return query; }, eq() { return query; },
      then(resolve) { resolve({ data: [{ hub_name: 'Sylhet-Beanibazar', zone: 'OSD', division: 'Sylhet', is_active: true }], error: null }); },
    };
    return query;
  } };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    SHEET_OSD_SYLHET: 'sylhet-sheet',
  };
  const result = await syncOpsDropdowns({ dryRun: true, divisions: ['Sylhet'], env, sheets, sb });
  assert.deepEqual(result, [{ division: 'Sylhet', hubs: 1, sheetId: 10, range: 'H2:H5000', dryRun: true, wrote: false }]);
  assert.equal(writes.length, 0, 'dry-run must not call batchUpdate');
});

test('live installer grows short grids and applies validation without writing Ops Issues values', async () => {
  const { syncOpsDropdowns } = await import('../scripts/sync-ops-category-dropdowns.mjs');
  const writes = [];
  const sheets = { spreadsheets: {
    get: async (request) => request.includeGridData
      ? { data: { sheets: [{
        properties: { sheetId: 10, gridProperties: { rowCount: 5000 } },
        data: [
          { rowData: [{ values: [{ dataValidation: {
            condition: { type: 'ONE_OF_LIST', values: [{ userEnteredValue: 'Sylhet-Beanibazar' }] },
            strict: true, showCustomUi: true,
          } }] }] },
          { rowData: [{ values: [{ dataValidation: {
            condition: { type: 'ONE_OF_LIST', values: [{ userEnteredValue: 'Sylhet-Beanibazar' }] },
            strict: true, showCustomUi: true,
          } }] }] },
        ],
      }] } }
      : { data: { sheets: [
        { properties: { title: 'Ops Issues', sheetId: 10, gridProperties: { rowCount: 4999, columnCount: 26 } } },
        { properties: { title: 'Ops Category Lists', sheetId: 20, gridProperties: { rowCount: 10, columnCount: 7 } } },
      ] } },
    batchUpdate: async (request) => { writes.push(request); return { data: { replies: [] } }; },
    values: { update: async () => { assert.fail('must not use values.update'); } },
  } };
  const sb = { from: () => {
    const query = {
      select() { return query; }, eq() { return query; },
      then(resolve) { resolve({ data: [{ hub_name: 'Sylhet-Beanibazar', zone: 'OSD', division: 'Sylhet', is_active: true }], error: null }); },
    };
    return query;
  } };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    SHEET_OSD_SYLHET: 'sylhet-sheet',
  };
  const result = await syncOpsDropdowns({ divisions: ['Sylhet'], env, sheets, sb });
  assert.equal(result[0].verified, true);
  assert.equal(result[0].wrote, true);
  assert.equal(writes.length, 1);
  const requests = writes[0].requestBody.requests;
  assert.deepEqual(requests[0], { appendDimension: { sheetId: 10, dimension: 'ROWS', length: 1 } });
  const validation = requests.find((request) => request.setDataValidation?.range.startColumnIndex === 7).setDataValidation;
  assert.equal(validation.range.endRowIndex, 5000);
  assert.deepEqual(validation.rule.condition.values, [{ userEnteredValue: 'Sylhet-Beanibazar' }]);
  const cellWrites = requests.filter((request) => request.updateCells);
  assert.ok(cellWrites.length, 'helper list values are written');
  for (const request of cellWrites) {
    assert.equal((request.updateCells.start || request.updateCells.range).sheetId, 20, 'only helper tab cells are written');
  }
});

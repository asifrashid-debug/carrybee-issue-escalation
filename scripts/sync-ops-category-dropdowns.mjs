// Installs the division Ops Issues dropdowns:
//   E:F approved category / category-dependent sub-category (existing behavior)
//   H   strict HUB Name list from active hub_master rows for that division
//
// Reads Supabase and Sheets credentials from the environment, or from a local .env.local.
// No Ops Issues cell values are written: historical HUB Name values remain exactly as they are.
// Usage: node scripts/sync-ops-category-dropdowns.mjs [--dry] [Sylhet ...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { google } from 'googleapis';
import { DIVISIONS, divisionSheetEnv, divisionSheetId } from '../lib/divisionRows.mjs';
import {
  OPS_SHEET, MIN_VALIDATION_ROW_COUNT, activeHubsForDivision, validationRowCount, hubNameValidationRequest,
  opsCategoryListValues, opsNamedRangeDefinitions, OPS_SUBCATEGORY_FORMULA,
} from '../lib/opsHubDropdowns.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATEGORY_LISTS_SHEET = 'Ops Category Lists';

export function loadEnv(file = path.join(ROOT, '.env.local')) {
  if (!fs.existsSync(file)) return {};
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

export function parseArgs(argv) {
  const args = [...argv];
  const dryRun = args.includes('--dry');
  const selected = args.filter((arg) => arg !== '--dry' && !arg.startsWith('--'));
  if (selected.some((division) => !DIVISIONS.includes(division))) {
    throw new Error(`Unknown division. Choose from: ${DIVISIONS.join(', ')}`);
  }
  return { dryRun, divisions: selected.length ? selected : DIVISIONS };
}

export function sheetsClient(env) {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET;
  const refreshToken = env.GOOGLE_OAUTH_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN are required');
  }
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  return google.sheets({ version: 'v4', auth });
}

function sheetProperties(meta) {
  const properties = (meta.sheets || []).find((sheet) => sheet.properties.title === OPS_SHEET)?.properties;
  if (!properties) throw new Error(`${OPS_SHEET} tab not found`);
  return properties;
}

function categoryRequests(sheetId, categories) {
  const values = opsCategoryListValues(categories);
  return {
    values,
    requests: [
      {
        setDataValidation: {
          range: { sheetId, startRowIndex: 1, endRowIndex: MIN_VALIDATION_ROW_COUNT, startColumnIndex: 4, endColumnIndex: 5 },
          rule: {
            condition: { type: 'ONE_OF_LIST', values: values[0].map((userEnteredValue) => ({ userEnteredValue })) },
            inputMessage: 'Select an approved Ops issue category.',
            showCustomUi: true,
            strict: true,
          },
        },
      },
      {
        setDataValidation: {
          range: { sheetId, startRowIndex: 1, endRowIndex: MIN_VALIDATION_ROW_COUNT, startColumnIndex: 5, endColumnIndex: 6 },
          rule: {
            condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: OPS_SUBCATEGORY_FORMULA }] },
            inputMessage: 'Select a category in column E, then choose one of its sub-categories.',
            showCustomUi: true,
            strict: true,
          },
        },
      },
    ],
  };
}

async function verifyDivisionDropdown(sheets, sid, sheetId, lastRow, hubs, division) {
  const read = await sheets.spreadsheets.get({
    spreadsheetId: sid,
    includeGridData: true,
    ranges: [`'${OPS_SHEET}'!H2`, `'${OPS_SHEET}'!H${lastRow}`],
    fields: 'sheets(properties(gridProperties(rowCount)),data(rowData(values(dataValidation))))',
  });
  const tab = (read.data.sheets || []).find((sheet) => sheet.properties.sheetId === sheetId);
  if (!tab || tab.properties.gridProperties.rowCount < lastRow) throw new Error(`${division}: grid row count verification failed`);
  const cells = (tab.data || []).flatMap((block) => (block.rowData || []).flatMap((row) => row.values || []));
  const expected = hubs.map((userEnteredValue) => ({ userEnteredValue }));
  if (cells.length !== 2) throw new Error(`${division}: could not read both H validation boundary cells`);
  for (const cell of cells) {
    const validation = cell.dataValidation;
    if (validation?.condition?.type !== 'ONE_OF_LIST' || validation.strict !== true || validation.showCustomUi !== true) {
      throw new Error(`${division}: H validation read-back failed`);
    }
    const actual = (validation.condition.values || []).map((value) => ({ userEnteredValue: value.userEnteredValue }));
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${division}: H hub list read-back mismatch`);
  }
  return true;
}

async function installDivision(sheets, sb, division, { dryRun, categories, env }) {
  const sid = divisionSheetId(division, env);
  const { data: hubRows, error: hubError } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubError) throw new Error(`hub_master: ${hubError.message}`);
  const hubs = activeHubsForDivision(hubRows, division);
  // Validate the list before touching the sheet: an empty list must fail closed.
  hubNameValidationRequest(0, division, hubs);

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: sid,
    fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),namedRanges)',
  });
  const ops = sheetProperties(meta.data);
  const helper = (meta.data.sheets || []).find((sheet) => sheet.properties.title === CATEGORY_LISTS_SHEET)?.properties;
  if (!helper) throw new Error(`${CATEGORY_LISTS_SHEET} tab not found`);
  if (!ops.gridProperties?.rowCount || !helper.gridProperties?.columnCount) throw new Error(`${division}: sheet grid metadata is missing`);
  const lastRow = validationRowCount(ops.gridProperties.rowCount);
  const category = categoryRequests(ops.sheetId, categories);
  const requests = [];

  if (ops.gridProperties.rowCount < lastRow) {
    requests.push({ appendDimension: { sheetId: ops.sheetId, dimension: 'ROWS', length: lastRow - ops.gridProperties.rowCount } });
  }
  if (helper.gridProperties.rowCount < category.values.length) {
    requests.push({ appendDimension: { sheetId: helper.sheetId, dimension: 'ROWS', length: category.values.length - helper.gridProperties.rowCount } });
  }
  if (helper.gridProperties.columnCount < categories.length + 1) {
    requests.push({ appendDimension: { sheetId: helper.sheetId, dimension: 'COLUMNS', length: categories.length + 1 - helper.gridProperties.columnCount } });
  }

  const hubRequest = hubNameValidationRequest(ops.sheetId, division, hubs);
  hubRequest.setDataValidation.range.endRowIndex = lastRow;
  requests.push(...category.requests.map((request) => {
    request.setDataValidation.range.endRowIndex = lastRow;
    return request;
  }), hubRequest);

  const definitions = opsNamedRangeDefinitions(categories);
  const existingRanges = new Map((meta.data.namedRanges || []).map((range) => [range.name, range.namedRangeId]));
  for (const definition of definitions) {
    const range = {
      sheetId: helper.sheetId,
      startRowIndex: definition.startRowIndex,
      endRowIndex: definition.endRowIndex,
      startColumnIndex: definition.startColumnIndex,
      endColumnIndex: definition.endColumnIndex,
    };
    const namedRangeId = existingRanges.get(definition.name);
    requests.push(namedRangeId
      ? { updateNamedRange: { namedRangeId, range, fields: 'range' } }
      : { addNamedRange: { namedRange: { name: definition.name, range } } });
  }

  if (!dryRun) {
    // Only the generated helper tab receives values. No Ops Issues cell value is written.
    requests.push({
      updateCells: {
        start: { sheetId: helper.sheetId, rowIndex: 0, columnIndex: 0 },
        rows: category.values.map((row) => ({
          values: row.map((userEnteredValue) => (userEnteredValue ? { userEnteredValue } : {})),
        })),
        fields: 'userEnteredValue',
      },
    }, {
      updateCells: {
        range: { sheetId: helper.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: categories.length, endColumnIndex: categories.length + 1 },
        fields: 'userEnteredValue',
      },
    });
    const written = await sheets.spreadsheets.batchUpdate({ spreadsheetId: sid, requestBody: { requests } });
    const verified = await verifyDivisionDropdown(sheets, sid, ops.sheetId, lastRow, hubs, division);
    return { division, hubs: hubs.length, sheetId: ops.sheetId, range: `H2:H${lastRow}`, dryRun, wrote: true, verified, replies: written.data?.replies?.length || 0 };
  }
  return { division, hubs: hubs.length, sheetId: ops.sheetId, range: `H2:H${lastRow}`, dryRun, wrote: false };
}

export async function syncOpsDropdowns({ dryRun = false, divisions = DIVISIONS, env = { ...loadEnv(), ...process.env }, sheets, sb } = {}) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are required');
  for (const division of divisions) {
    if (!DIVISIONS.includes(division)) throw new Error(`Unknown division: ${division}`);
    if (!divisionSheetId(division, env)) throw new Error(`${divisionSheetEnv(division)} is not set`);
  }
  const categories = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ops_categories.json'), 'utf8'));
  sheets ||= sheetsClient(env);
  sb ||= createClient(url, serviceKey, { auth: { persistSession: false } });
  const results = [];
  for (const division of divisions) results.push(await installDivision(sheets, sb, division, { dryRun, categories, env }));
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncOpsDropdowns(parseArgs(process.argv.slice(2)))
    .then((results) => console.log(JSON.stringify(results, null, 2)))
    .catch((error) => { console.error(`Dropdown sync failed: ${error.message}`); process.exitCode = 1; });
}

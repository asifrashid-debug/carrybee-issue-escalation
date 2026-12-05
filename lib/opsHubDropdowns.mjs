// Pure request builders for the division Ops Issues HUB Name dropdown installer.
// No network calls here: scripts/sync-ops-category-dropdowns.mjs does the I/O.
import { DIVISIONS, hubsForDivision } from './divisionRows.mjs';
import { OPS_HEADERS } from './opsIssues.mjs';

export const OPS_SHEET = 'Ops Issues';
export const HUB_COLUMN_INDEX = OPS_HEADERS.indexOf('HUB Name');
export const MIN_VALIDATION_ROW_COUNT = 5000;

export function validationRowCount(currentRowCount) {
  return Math.max(MIN_VALIDATION_ROW_COUNT, Number(currentRowCount) || 0);
}

export function activeHubsForDivision(hubRows, division) {
  if (!DIVISIONS.includes(division)) throw new Error(`Unknown division: ${division}`);
  return [...hubsForDivision(hubRows, division)].sort((a, b) => a.localeCompare(b));
}

export function requireHubDropdownValues(hubs, division) {
  const values = [...new Set((hubs || []).filter((name) => typeof name === 'string' && name.trim()))];
  if (!values.length) throw new Error(`No active OSD hubs for ${division}; refusing to install an empty HUB Name dropdown`);
  return values;
}

export function hubNameValidationRequest(sheetId, division, hubs) {
  const values = requireHubDropdownValues(hubs, division);
  return {
    setDataValidation: {
      range: {
        sheetId,
        startRowIndex: 1,
        endRowIndex: MIN_VALIDATION_ROW_COUNT,
        startColumnIndex: HUB_COLUMN_INDEX,
        endColumnIndex: HUB_COLUMN_INDEX + 1,
      },
      rule: {
        condition: { type: 'ONE_OF_LIST', values: values.map((userEnteredValue) => ({ userEnteredValue })) },
        inputMessage: `Choose an active ${division} OSD hub.`,
        showCustomUi: true,
        strict: true,
      },
    },
  };
}

export function opsCategoryListValues(categories) {
  if (!Array.isArray(categories) || !categories.length) throw new Error('Ops categories are required');
  const names = categories.map((row) => String(row?.category || '').trim());
  if (names.some((name) => !name)) throw new Error('Every ops category must have a name');
  const subcategories = categories.map((row) => {
    if (!Array.isArray(row?.sub_categories)) throw new Error(`Sub-categories are required for ${row.category}`);
    return row.sub_categories.map((name) => String(name || '').trim());
  });
  const rows = [names];
  const height = Math.max(...subcategories.map((list) => list.length));
  for (let i = 0; i < height; i++) rows.push(subcategories.map((list) => list[i] || ''));
  return rows;
}

export function opsNamedRangeDefinitions(categories) {
  const definitions = categories.map((row, columnIndex) => ({
    name: `OPS_SUB_${String(row.category).toUpperCase().replace(/ /g, '_')}`,
    startRowIndex: 1,
    endRowIndex: row.sub_categories.length + 1,
    startColumnIndex: columnIndex,
    endColumnIndex: columnIndex + 1,
  }));
  definitions.push({
    name: 'OPS_SUB_EMPTY', startRowIndex: 0, endRowIndex: 1,
    startColumnIndex: categories.length, endColumnIndex: categories.length + 1,
  });
  return definitions;
}

export const OPS_SUBCATEGORY_FORMULA = '=IFERROR(INDIRECT("OPS_SUB_"&SUBSTITUTE(UPPER(INDEX($E:$E,ROW()))," ","_")),INDIRECT("OPS_SUB_EMPTY"))';

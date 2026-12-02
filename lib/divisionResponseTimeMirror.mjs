import { fmtDhaka } from './divisionRows.mjs';

// Active!AK:AM is a mirror of the DB's first-response timestamps. Compare instants
// (to the minute, matching fmtDhaka) instead of display strings: Sheets may render
// either "8:50 AM" or "08:50 AM", and may return real dates as serial numbers.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHEETS_EPOCH_MS = Date.UTC(1899, 11, 30);
const DHAKA_OFFSET_MS = 6 * 3600000;

export function responseTimeKey(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 60000) : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.floor((SHEETS_EPOCH_MS + value * 86400000 - DHAKA_OFFSET_MS) / 60000) : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const match = text.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match) {
    const month = MONTHS.findIndex((m) => m.toLowerCase() === match[2].toLowerCase());
    if (month < 0) return null;
    let hour = Number(match[4]) % 12;
    if (match[6].toUpperCase() === 'PM') hour += 12;
    const ms = Date.UTC(Number(match[3]), month, Number(match[1]), hour, Number(match[5])) - DHAKA_OFFSET_MS;
    return Number.isFinite(ms) ? Math.floor(ms / 60000) : null;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? Math.floor(ms / 60000) : null;
}

export function planResponseTimeMirror({ ids, sheetTimes, dbById }) {
  const writes = [];
  const invalidSheetValues = [];
  let compared = 0;
  let matched = 0;
  (ids || []).forEach((rawId, index) => {
    const issueId = String(rawId || '').trim();
    if (!issueId) return;
    const db = dbById.get(issueId);
    if (!db) return; // Never touch rows that cannot be tied back to the DB.
    const expected = [db.layer1_response_time, db.layer2_response_time, db.layer3_response_time].map(fmtDhaka);
    const current = sheetTimes?.[index] || [];
    const differs = expected.map((value, layer) => responseTimeKey(current[layer]) !== responseTimeKey(value));
    if (differs.some((value, layer) => value && current[layer] && responseTimeKey(current[layer]) === null)) {
      invalidSheetValues.push({ row: index + 2, issue_id: issueId });
      return; // A formula or unrecognised value is never blindly overwritten.
    }
    compared++;
    if (!differs.some(Boolean)) {
      matched++;
      return;
    }
    writes.push({ row: index + 2, issue_id: issueId, values: [expected] });
  });
  return { writes, compared, matched, invalidSheetValues };
}

export async function pageAll(build, pageSize = 1000) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if ((data || []).length < pageSize) return out;
  }
}

export async function mirrorDivisionResponseTimes(sb, sheets, { division, spreadsheetId, dryRun = false }) {
  if (!spreadsheetId) throw new Error(`${division}: spreadsheet is not configured`);
  const [idResult, timeResult] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: "'Active'!A2:A" }),
    sheets.spreadsheets.values.get({
      spreadsheetId, range: "'Active'!AK2:AM", valueRenderOption: 'FORMATTED_VALUE',
    }),
  ]);
  const ids = (idResult.data.values || []).map((row) => String(row?.[0] || '').trim());
  const sheetTimes = timeResult.data.values || [];
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  const dbById = new Map();
  for (let i = 0; i < uniqueIds.length; i += 200) {
    const chunk = uniqueIds.slice(i, i + 200);
    const { data, error } = await sb.from('escalations')
      .select('issue_id,layer1_response_time,layer2_response_time,layer3_response_time')
      .in('issue_id', chunk);
    if (error) throw new Error(`escalations: ${error.message}`);
    for (const row of data || []) dbById.set(row.issue_id, row);
  }
  const plan = planResponseTimeMirror({ ids, sheetTimes, dbById });
  const summary = {
    division, spreadsheet_id: spreadsheetId, dryRun, sheetRows: ids.length,
    dbRows: dbById.size, compared: plan.compared, matched: plan.matched,
    toWrite: plan.writes.length, invalidSheetValues: plan.invalidSheetValues,
  };
  if (dryRun || !plan.writes.length) return summary;

  const CHUNK = 200;
  for (let i = 0; i < plan.writes.length; i += CHUNK) {
    const chunk = plan.writes.slice(i, i + CHUNK);
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: chunk.map(({ row, values }) => ({ range: `'Active'!AK${row}:AM${row}`, values })),
      },
    });
  }

  // Verify the actual cells after writing, not just the API success response.
  const writtenRows = plan.writes.map((w) => w.row);
  let verified = 0;
  for (let i = 0; i < writtenRows.length; i += CHUNK) {
    const rowChunk = writtenRows.slice(i, i + CHUNK);
    const { data, error } = await sheets.spreadsheets.values.batchGet({
      spreadsheetId,
      ranges: rowChunk.map((row) => `'Active'!AK${row}:AM${row}`),
      valueRenderOption: 'FORMATTED_VALUE',
    });
    if (error) throw new Error(`verification: ${error.message}`);
    (data.valueRanges || []).forEach((range, index) => {
      const row = rowChunk[index];
      const db = dbById.get(ids[row - 2]);
      const expected = [db.layer1_response_time, db.layer2_response_time, db.layer3_response_time].map(fmtDhaka);
      const actual = range.values?.[0] || [];
      if (expected.every((value, layer) => responseTimeKey(actual[layer]) === responseTimeKey(value))) verified++;
    });
  }
  return { ...summary, written: plan.writes.length, verified, failed: plan.writes.length - verified,
    issues: plan.writes.filter((w) => !writtenIds.has(w.issue_id)).map((w) => w.issue_id) };
}

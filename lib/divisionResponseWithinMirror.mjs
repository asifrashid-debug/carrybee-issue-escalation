// Active!U is a DB-owned projection. The SQL RPC calculates Response Within from
// escalations; this module only compares the sheet values and writes differences.

const DB_CHUNK = 200;
const WRITE_CHUNK = 500;

const text = (value) => value === null || value === undefined ? '' : String(value).trim();
const isFormula = (value) => typeof value === 'string' && value.trim().startsWith('=');

export function planResponseWithinMirror({ ids, sheetValues, dbById }) {
  const writes = [];
  let compared = 0;
  let matched = 0;
  let skippedInvalid = 0;

  (ids || []).forEach((rawId, index) => {
    const issueId = text(rawId);
    if (!issueId) return;
    const db = dbById.get(issueId);
    if (!db) return; // Never touch rows that cannot be tied back to the DB.
    const expected = text(db.response_within);
    if (!expected) {
      skippedInvalid++;
      return; // Preserve the existing cell when the DB cannot calculate a value.
    }

    compared++;
    const current = sheetValues?.[index]?.[0];
    if (!isFormula(current) && text(current) === expected) {
      matched++;
      return;
    }
    writes.push({ row: index + 2, issue_id: issueId, values: [[expected]] });
  });

  return { writes, compared, matched, skippedInvalid };
}

async function loadDbValues(sb, ids, nowIso) {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  const dbById = new Map();
  for (let i = 0; i < uniqueIds.length; i += DB_CHUNK) {
    const chunk = uniqueIds.slice(i, i + DB_CHUNK);
    const { data, error } = await sb.rpc('get_escalation_response_within', {
      p_issue_ids: chunk,
      p_now: nowIso,
    });
    if (error) throw new Error(`get_escalation_response_within: ${error.message}`);
    for (const row of data || []) dbById.set(row.issue_id, row);
  }
  return dbById;
}

export async function mirrorDivisionResponseWithin(sb, sheets, {
  division, spreadsheetId, dryRun = false, nowIso = new Date().toISOString(),
}) {
  if (!spreadsheetId) throw new Error(`${division}: spreadsheet is not configured`);
  const [idResult, valueResult] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: "'Active'!A2:A" }),
    sheets.spreadsheets.values.get({
      spreadsheetId,
      range: "'Active'!U2:U",
      valueRenderOption: 'FORMULA',
    }),
  ]);
  const ids = (idResult.data.values || []).map((row) => text(row?.[0]));
  const sheetValues = valueResult.data.values || [];
  const dbById = await loadDbValues(sb, ids, nowIso);
  const plan = planResponseWithinMirror({ ids, sheetValues, dbById });
  const summary = {
    division,
    spreadsheet_id: spreadsheetId,
    dryRun,
    sheetRows: ids.length,
    dbRows: dbById.size,
    compared: plan.compared,
    matched: plan.matched,
    skippedInvalid: plan.skippedInvalid,
    toWrite: plan.writes.length,
  };
  if (dryRun || !plan.writes.length) return summary;

  for (let i = 0; i < plan.writes.length; i += WRITE_CHUNK) {
    const chunk = plan.writes.slice(i, i + WRITE_CHUNK);
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'RAW',
        data: chunk.map(({ row, values }) => ({ range: `'Active'!U${row}`, values })),
      },
    });
  }

  // One column reread verifies every written cell without a batchGet per chunk.
  const { data: verifiedData, error: verifyError } = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: "'Active'!U2:U",
    valueRenderOption: 'FORMULA',
  });
  if (verifyError) throw new Error(`verification: ${verifyError.message}`);
  const actualValues = verifiedData.values || [];
  const failedIds = [];
  let verified = 0;
  for (const write of plan.writes) {
    const actual = actualValues[write.row - 2]?.[0];
    if (!isFormula(actual) && text(actual) === text(write.values[0][0])) verified++;
    else failedIds.push(write.issue_id);
  }

  return {
    ...summary,
    written: plan.writes.length,
    verified,
    failed: failedIds.length,
    issues: failedIds,
  };
}

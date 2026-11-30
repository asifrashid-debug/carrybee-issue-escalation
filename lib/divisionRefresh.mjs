// DB -> division sheet, for rows already on the sheet. The planner is pure; loadRefreshPlan()
// is the thin Supabase loader used by app/api/divisions/refresh/route.js.
//
// Rules:
//   - A blank sheet cell with a non-blank DB value is filled.
//   - A sheet cell with a different non-blank value is never overwritten. It is reported.
//   - DB values are mapped through sheetValue() first, so dropdown-owned columns use the same
//     vocabulary as activeCells() (for example New -> Raised).
//   - AD/AE are stamped only when the row had fills and no differences.

import { PULL_FIELDS, IDX_ROW_VERSION, IDX_LAST_SYNCED, IDX_DIVISION } from './divisionPull.mjs';
import { fmtDhaka, hubsForDivision, sheetValue } from './divisionRows.mjs';

const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());

// Returns { fill: [{ idx, field, value }], differs: [{ field, sheet, db }], stamp: bool }.
export function planRefresh(sheetRow, dbRow) {
  const fill = [];
  const differs = [];
  for (const { idx, field } of PULL_FIELDS) {
    const sheetVal = txt(sheetRow[idx]);
    const dbVal = txt(sheetValue(field, dbRow[field]));
    if (!dbVal) continue;
    if (!sheetVal) fill.push({ idx, field, value: dbVal });
    else if (sheetVal !== dbVal) differs.push({ field, sheet: sheetVal, db: dbVal });
  }
  return { fill, differs, stamp: fill.length > 0 && differs.length === 0 };
}

// rows: [{ row, values }] (values = A:AF). dbById: Map issue_id -> escalations row.
// hubs: Set of active OSD hub names in the division. snapshotStamp: Dhaka-formatted read time.
export function planRefreshRows(rows, dbById, { division, hubs, snapshotStamp }) {
  const updates = [];
  const differs = [];
  let skipped = 0;
  for (const { row, values } of rows) {
    const id = txt(values?.[0]);
    const db = id ? dbById.get(id) : null;
    if (!db || txt(values[IDX_DIVISION]) !== division || !hubs.has(db.concern_hub)) {
      skipped++;
      continue;
    }
    const plan = planRefresh(values, db);
    for (const d of plan.differs) differs.push({ row, issue_id: id, ...d });
    if (!plan.fill.length) continue;
    const update = {
      row,
      issue_id: id,
      cells: plan.fill.map((f) => ({ col: f.idx + 1, value: f.value })), // 1-based columns
    };
    if (plan.stamp) {
      update.row_version = Number(db.row_version) || 1;
      update.stamp = snapshotStamp;
      update.stamp_col_ad = IDX_ROW_VERSION + 1;
      update.stamp_col_ae = IDX_LAST_SYNCED + 1;
    }
    updates.push(update);
  }
  return { updates, differs, skipped };
}

// Read the DB rows for the sheet rows supplied by Apps Script. Kept separate from the pure planner
// so the query/chunk/error behaviour can be tested with a fake Supabase client.
export async function loadRefreshPlan(sb, { division, rows }, { nowIso = new Date().toISOString() } = {}) {
  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubErr) throw new Error(`hub_master: ${hubErr.message}`);
  const hubs = hubsForDivision(hubRows, division);
  if (!hubs.size) {
    return { division, stamp: fmtDhaka(nowIso), updates: [], differs: [], skipped: rows.length };
  }

  const ids = [...new Set(rows.map((r) => txt(r.values?.[0])).filter(Boolean))];
  const dbById = new Map();
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await sb.from('escalations').select('*').in('issue_id', ids.slice(i, i + CHUNK));
    if (error) throw new Error(`escalations: ${error.message}`);
    for (const r of data || []) dbById.set(r.issue_id, r);
  }

  const stamp = fmtDhaka(nowIso);
  return { division, stamp, ...planRefreshRows(rows, dbById, { division, hubs, snapshotStamp: stamp }) };
}

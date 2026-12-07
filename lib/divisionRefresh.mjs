// DB -> division sheet, for rows already on the sheet. The planner is pure; loadRefreshPlan()
// is the thin Supabase loader used by app/api/divisions/refresh/route.js.
// The same planner serves the zone sheets (ISD/CTG) via /api/zones/refresh: pass `zone` instead
// of `division` and rows are identified by the DB row's zone (column Z is blank on hub rows).
//
// Rules:
//   - A blank sheet cell with a non-blank DB value is filled.
//   - Layer 1/2/3 are OSD-authoritative: a non-blank DB value overwrites the division cell only
//     when audit history proves that same field changed after the sheet's AE baseline.
//   - Every other non-blank difference is reported and never overwritten.
//   - DB values are mapped through sheetValue() first, so dropdown-owned columns use the same
//     vocabulary as activeCells() (for example New -> Raised).
//   - AD/AE are stamped only when the row had writes and no unresolved differences.

import {
  PULL_FIELDS, IDX_ROW_VERSION, IDX_LAST_SYNCED, IDX_DIVISION, dhakaStampMinutes,
} from './divisionPull.mjs';
import { fmtDhaka, hubsForDivision, sheetValue } from './divisionRows.mjs';
import { derivedCells } from './derivedCells.mjs';
import { responseStampValue } from './divisionSheetRules.mjs';
import { loadDivisionFieldChanges } from './divisionConflicts.mjs';
import { ZONE_SLA_COL } from './zoneSync.mjs';

const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());
const OSD_AUTHORITATIVE_FIELDS = new Set(['layer1_response', 'layer2_response', 'layer3_response']);

// Returns {
//   fill: [{ idx, field, value }],
//   overwrites: [{ idx, field, value, from }],
//   differs: [{ field, sheet, db }],
//   stamp: bool,
// }.
// zone: when set (ISD/CTG hub sheets), the sheet - not the DB - owns Q/R/S, so a non-blank
// difference is only ever reported, never overwritten; blank cells are still filled.
export function planRefresh(sheetRow, dbRow, { dbChangedFields = null, zone = null } = {}) {
  const fill = [];
  const overwrites = [];
  const differs = [];
  const hasFieldHistory = dbChangedFields instanceof Map || dbChangedFields instanceof Set;

  for (const { idx, field } of PULL_FIELDS) {
    const sheetVal = txt(sheetRow[idx]);
    const dbVal = txt(sheetValue(field, dbRow[field]));
    if (!dbVal) continue;
    if (!sheetVal) {
      fill.push({ idx, field, value: dbVal });
      continue;
    }
    if (sheetVal === dbVal) continue;

    if (!zone && OSD_AUTHORITATIVE_FIELDS.has(field) && hasFieldHistory && dbChangedFields.has(field)) {
      overwrites.push({ idx, field, value: dbVal, from: sheetVal });
    } else {
      differs.push({ field, sheet: sheetVal, db: dbVal });
    }
  }

  const writes = fill.length + overwrites.length;
  return { fill, overwrites, differs, stamp: writes > 0 && differs.length === 0 };
}

// rows: [{ row, values }] (values = A:AF). dbById: Map issue_id -> escalations row.
// hubs: Set of active OSD hub names in the division. snapshotStamp: Dhaka-formatted read time.
// changesByIssue: Map issue_id -> Map(field -> changed_at), loaded from audit_log after each AE.
// derive(db) (optional) returns the AG:AI values [pick, resolution, overall] for a DB row. When given, every matched
// row gets a `derived` entry: AG:AI are overwritten (they are server-owned), Y is filled only when blank.
export function planRefreshRows(rows, dbById, {
  division = null, zone = null, hubs = null, snapshotStamp, derive = null, changesByIssue = null,
}) {
  const updates = [];
  const differs = [];
  const overwrites = [];
  const derived = [];
  const skippedRows = [];
  let skipped = 0;

  for (const { row, values } of rows) {
    const id = txt(values?.[0]);
    const db = id ? dbById.get(id) : null;
    const sheetDivision = txt(values?.[IDX_DIVISION]);
    let skipReason = null;
    if (!id) skipReason = 'missing_issue_id';
    else if (!zone && !sheetDivision) skipReason = 'blank_division';
    else if (!db) skipReason = 'unknown_issue';
    else if (db.is_archived) skipReason = 'archived'; // row deleted at archive time; never refreshed
    else if (zone) {
      // Zone mode (ISD/CTG): identity is the DB row's zone. Column Z is blank on hub rows.
      if (txt(db.zone) !== zone) skipReason = 'not_zone_row';
    } else {
      if (sheetDivision !== division) skipReason = 'division_mismatch';
      else if (!hubs.has(db.concern_hub)) skipReason = 'hub_not_in_division';
    }
    if (skipReason) {
      skipped++;
      skippedRows.push({ row, issue_id: id, reason: skipReason });
      continue;
    }
    if (derive) {
      derived.push({
        row, issue_id: id, y: responseStampValue(values, db), cells: derive(db),
        layer_times: [fmtDhaka(db.layer1_response_time), fmtDhaka(db.layer2_response_time), fmtDhaka(db.layer3_response_time)],
      });
    }

    const fieldChanges = changesByIssue instanceof Map ? changesByIssue.get(id) || null : null;
    const plan = planRefresh(values, db, { dbChangedFields: fieldChanges, zone });
    for (const d of plan.differs) differs.push({ row, issue_id: id, ...d });
    for (const o of plan.overwrites) {
      const changedAt = fieldChanges instanceof Map ? fieldChanges.get(o.field) : null;
      overwrites.push({
        row, issue_id: id, field: o.field, sheet: o.from, db: o.value,
        row_version: Number(db.row_version) || 1,
        ...(changedAt ? { db_changed_at: changedAt } : {}),
      });
    }

    const cells = [
      ...plan.fill.map((f) => ({ col: f.idx + 1, value: f.value, field: f.field, expected: '' })),
      ...plan.overwrites.map((f) => ({
        col: f.idx + 1, value: f.value, overwrite: true, from: f.from,
        expected: f.from, field: f.field,
        db_changed_at: fieldChanges instanceof Map ? fieldChanges.get(f.field) : null,
      })),
    ];
    if (!cells.length) continue;

    const update = {
      row, issue_id: id, cells,
      db_row_version: Number(db.row_version) || 1,
      baseline_ad: txt(values[IDX_ROW_VERSION]),
      baseline_ae: txt(values[IDX_LAST_SYNCED]),
    };
    if (plan.stamp) {
      update.row_version = Number(db.row_version) || 1;
      update.stamp = snapshotStamp;
      update.stamp_col_ad = IDX_ROW_VERSION + 1;
      update.stamp_col_ae = IDX_LAST_SYNCED + 1;
    }
    updates.push(update);
  }

  return { updates, differs, overwrites, skipped, skipped_rows: skippedRows, derived };
}

// Read the DB rows for the sheet rows supplied by Apps Script. Kept separate from the pure planner
// so the query/chunk/error behaviour can be tested with a fake Supabase client.
export async function loadRefreshPlan(sb, { division = null, zone = null, rows }, { nowIso = new Date().toISOString() } = {}) {
  let hubs = null;
  if (!zone) {
    const { data: hubRows, error: hubErr } = await sb.from('hub_master')
      .select('hub_name, zone, division, is_active')
      .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
    if (hubErr) throw new Error(`hub_master: ${hubErr.message}`);
    hubs = hubsForDivision(hubRows, division);
    if (!hubs.size) {
      return {
        division, stamp: fmtDhaka(nowIso), updates: [], differs: [], overwrites: [], derived: [],
        skipped: rows.length,
        skipped_rows: rows.map((r) => ({ row: r.row, issue_id: txt(r.values?.[0]), reason: 'no_active_hubs' })),
      };
    }
  }

  const ids = [...new Set(rows.map((r) => txt(r.values?.[0])).filter(Boolean))];
  const dbById = new Map();
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await sb.from('escalations').select('*').in('issue_id', ids.slice(i, i + CHUNK));
    if (error) throw new Error(`escalations: ${error.message}`);
    for (const r of data || []) dbById.set(r.issue_id, r);
  }

  // Field-level history is required before an OSD layer response may replace a non-blank
  // division value. If this lookup fails, the planner stays conservative and overwrites nothing.
  const sinceByIssue = new Map();
  for (const r of rows) {
    const id = txt(r.values?.[0]);
    const baseline = dhakaStampMinutes(r.values?.[IDX_LAST_SYNCED]);
    if (id && baseline !== null) sinceByIssue.set(id, new Date(baseline * 60000).toISOString());
  }
  let changesByIssue = null;
  try {
    changesByIssue = await loadDivisionFieldChanges(sb, sinceByIssue);
  } catch { /* conservative fallback: no non-blank overwrites */ }

  // Category SLAs (hours) for Issue Resolution (AH), keyed by category|sub. Same rule as withDerived().
  // Division rows are OSD escalations (sla_osd); zone rows use their own zone's SLA column.
  const slaCol = zone ? ZONE_SLA_COL[zone] : 'sla_osd';
  const { data: slaRows, error: slaErr } = await sb.from('category_master')
    .select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg')
    .eq('side', 'requester').eq('is_active', true);
  if (slaErr) throw new Error(`category_master: ${slaErr.message}`);
  // withDerived() takes the first matching row (limit 1), so the first occurrence wins here too.
  // A null sub-category in category_master matches an escalation with no sub-category (same as .is('sub_category', null)).
  const slaMap = new Map();
  for (const r of slaRows || []) {
    const n = Number(r[slaCol]);
    const key = `${r.category}|${r.sub_category ?? ''}`;
    if (!slaMap.has(key) && Number.isFinite(n) && n > 0) slaMap.set(key, n * 24);
  }
  const expectedZone = zone || 'OSD';
  const derive = (db) => {
    if (db.zone !== expectedZone) return derivedCells(db, null);
    const key = `${db.issue_category}|${db.issue_sub_category ?? ''}`;
    return derivedCells(db, slaMap.has(key) ? slaMap.get(key) : null);
  };

  const stamp = fmtDhaka(nowIso);
  return {
    ...(zone ? { zone } : { division }), stamp,
    ...planRefreshRows(rows, dbById, { division, zone, hubs, snapshotStamp: stamp, derive, changesByIssue }),
  };
}

// Division sheets -> DB (response write-back). Pure logic, no network calls. lib/divisionPull.js does the I/O.
//
// Which sheet columns the division may edit (0-based index in Active A:AF, same as the live OSD layout):
//   Q(16) layer1_response   R(17) layer2_response   S(18) layer3_response   T(19) final_response
//   V(21) ops_issue_status  W(22) remarks           AA(26) ops_status      AB(27) validation   AC(28) ops_category
// Everything else is read-only here: requester fields (A:P), Division (Z), Row Version (AD), Last Synced At (AE), Response Within (U) and AG:AM.
//
// Conflict rule. AE (Last Synced At) is the sheet's baseline. A blank DB field never blocks a
// sheet response: there is no DB value to preserve. For non-empty DB values, a newer DB row is
// checked per field when audit history is supplied, so an unrelated DB edit does not block a
// response. Without audit history the conservative row-level rule remains in force.
// When the sheet reports which cells the edit touched (`changed`), a touched response column
// (Q/R/S/T/AA/AB) wins over a newer DB value, and untouched cells are never written back.

export const PULL_FIELDS = [
  { idx: 16, field: 'layer1_response' },
  { idx: 17, field: 'layer2_response' },
  { idx: 18, field: 'layer3_response' },
  { idx: 19, field: 'final_response' },
  { idx: 21, field: 'ops_issue_status' },
  { idx: 22, field: 'remarks' },
  { idx: 26, field: 'ops_status' },
  { idx: 27, field: 'validation' },
  { idx: 28, field: 'ops_category' },
];
export const IDX_ROW_VERSION = 29; // AD
export const IDX_LAST_SYNCED = 30; // AE
export const IDX_DIVISION = 25;    // Z

// Response columns: Q layer1, R layer2, S layer3, T final, AA ops_status, AB validation.
// These are typed by the division on the sheet. When the sheet says it edited one of them, the sheet value wins
// even if the database row is newer - a division response must never be dropped because OSD touched the row.
// The other editable columns (V ISSUE STATUS, W Remarks, AC Issue Category (Ops Type)) keep newest-wins.
export const SHEET_WINS_FIELDS = new Set([
  'layer1_response', 'layer2_response', 'layer3_response', 'final_response', 'ops_status', 'validation',
]);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());

// The division sheets use dropdown display values that differ from the DB vocabulary.
// Normalize only these known equivalents; every other value passes through unchanged.
const SHEET_TO_DB = {
  ops_issue_status: { Raised: 'New' },
  ops_status: { 'In Progress': 'In progress' },
};

function sheetValueForCompare(field, value) {
  const map = SHEET_TO_DB[field];
  return map && map[value] !== undefined ? map[value] : value;
}

// Parses a sheet baseline to epoch minutes. Sheets may hand us either the displayed
// 'dd-Mon-yyyy hh:mm AM' text (Asia/Dhaka) or a real Date cell. Apps Script serializes
// Date cells to ISO strings in the webhook JSON, so both forms must be accepted.
export function dhakaStampMinutes(s) {
  if (s instanceof Date) {
    const ms = s.getTime();
    return Number.isNaN(ms) ? null : Math.floor(ms / 60000);
  }
  const raw = txt(s);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : Math.floor(ms / 60000);
  }
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2}) (AM|PM)$/.exec(raw);
  if (!m) return null;
  const mon = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase());
  if (mon < 0) return null;
  let h = Number(m[4]) % 12;
  if (m[6] === 'PM') h += 12;
  const utcMs = Date.UTC(Number(m[3]), mon, Number(m[1]), h, Number(m[5])) - 6 * 3600e3;
  return Math.floor(utcMs / 60000);
}

// ISO timestamp -> epoch minutes (floor). Null if missing or invalid.
export function isoMinutes(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.floor(t / 60000);
}

// Plans the changes for one sheet row against its DB row.
// changedIdx: the 0-based column indexes the sheet edit actually touched (sent by the Apps Script trigger).
//   When it is given, a cell the edit did not touch is never written back, and a touched response column
//   (Q/R/S/T/AA/AB) wins over a newer DB value. Without it - the polling path, or an older script - every
//   editable column is compared and the conservative newest-wins rule applies to all of them.
// Identity: division mode (division + hubs) checks the sheet's Division (Z) column and the hub set.
// Zone mode (zone, used by /api/webhook/zone-sheet for the ISD/CTG hub sheets) checks the DB row's
// zone instead: column Z is blank on hub rows, so it cannot identify them.
// Returns { action, changes, conflicts, reason }:
//   action 'apply'    -> changes is [{ field, from, to }] (may be empty when nothing differs)
//   action 'skip'     -> reason: 'not_division_row' | 'not_zone_row' | 'unknown_issue' | 'no_baseline'
export function planPullRow(sheetRow, dbRow, { division = null, zone = null, hubs = null, dbChangedFields = null, changedIdx = null }) {
  const issueId = txt(sheetRow?.[0]);
  if (!issueId) return { action: 'skip', reason: 'no_issue_id', changes: [], conflicts: [] };
  if (!dbRow) return { action: 'skip', reason: 'unknown_issue', changes: [], conflicts: [] };
  // Archived issues are out of the sync loop: their sheet row is deleted at archive time, and a
  // leftover row (before the delete job runs) must never write back into the DB.
  if (dbRow.is_archived) return { action: 'skip', reason: 'archived', changes: [], conflicts: [] };
  if (zone) {
    if (txt(dbRow.zone) !== zone) {
      return { action: 'skip', reason: 'not_zone_row', changes: [], conflicts: [] };
    }
  } else if (txt(sheetRow[IDX_DIVISION]) !== division || !hubs.has(dbRow.concern_hub)) {
    return { action: 'skip', reason: 'not_division_row', changes: [], conflicts: [] };
  }
  const synced = dhakaStampMinutes(sheetRow[IDX_LAST_SYNCED]);
  if (synced === null) return { action: 'skip', reason: 'no_baseline', changes: [], conflicts: [] };
  const dbChanged = isoMinutes(dbRow.updated_at);
  const dbNewer = dbChanged !== null && dbChanged > synced;
  const hasFieldHistory = dbChangedFields instanceof Map || dbChangedFields instanceof Set;
  // Only the cells the sheet edit touched. null means "unknown", so every editable column is compared.
  const edited = changedIdx === null || changedIdx === undefined
    ? null
    : new Set((Array.isArray(changedIdx) ? changedIdx : [...changedIdx]).map(Number));

  const changes = [];
  const conflicts = [];
  for (const { idx, field } of PULL_FIELDS) {
    if (edited && !edited.has(idx)) continue;
    const rawSheetVal = txt(sheetRow[idx]);
    const sheetVal = sheetValueForCompare(field, rawSheetVal);
    const dbVal = txt(dbRow[field]);
    if (sheetVal === dbVal) continue;

    // A blank DB field has no value to preserve. Accept the sheet response even when an
    // unrelated DB edit made the row newer than the sheet baseline.
    if (!dbVal) {
      changes.push({ field, from: dbVal, to: sheetVal });
      continue;
    }

    // An edited response column is the division's own answer: it wins over a newer DB value.
    if (edited && SHEET_WINS_FIELDS.has(field)) {
      changes.push({ field, from: dbVal, to: sheetVal });
      continue;
    }

    let blocked = dbNewer;
    let changedAt = null;
    if (hasFieldHistory) {
      blocked = dbChangedFields.has(field);
      if (blocked && dbChangedFields instanceof Map) changedAt = dbChangedFields.get(field) || null;
    }
    if (blocked) conflicts.push({ field, sheet: rawSheetVal, db: dbVal, ...(changedAt ? { db_changed_at: changedAt } : {}) });
    else changes.push({ field, from: dbVal, to: sheetVal });
  }
  return { action: 'apply', changes, conflicts, reason: null, needsBaseline: dbNewer };
}

// Sheet baseline writes after a pull. A partial apply advances AD only; a clean
// no-op refresh advances AE only so a resolved conflict cannot leave a stale baseline.
export function baselineStampData(sheetRow, { version, stamp, conflicts = 0, applied = true }) {
  if (conflicts) return [{ range: `'Active'!AD${sheetRow}`, values: [[String(version)]] }];
  if (!applied) return [{ range: `'Active'!AE${sheetRow}`, values: [[stamp]] }];
  return [{ range: `'Active'!AD${sheetRow}:AE${sheetRow}`, values: [[String(version), stamp]] }];
}

// DB patch for a set of sheet changes. Mirrors the rules in app/api/webhook/sheet/route.js:
//   row_version + 1, updated_at now, completed_at on Completed (first time kept), issue_response_datetime on the first layer response.
// Empty sheet text is stored as null.
export function buildPatch(dbRow, changes, nowIso) {
  const patch = { updated_at: nowIso, row_version: (Number(dbRow.row_version) || 1) + 1 };
  for (const c of changes) patch[c.field] = c.to === '' ? null : c.to;
  if (changes.some((c) => c.field === 'ops_status')) {
    const v = txt(patch.ops_status);
    patch.completed_at = v === 'Completed' ? (dbRow.completed_at || nowIso) : null;
  }
  const layerTouched = changes.some((c) => ['layer1_response', 'layer2_response', 'layer3_response'].includes(c.field) && c.to !== '');
  if (layerTouched && !dbRow.issue_response_datetime) patch.issue_response_datetime = nowIso;
  return patch;
}

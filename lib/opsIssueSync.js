// Ops Issues sync and tracker writes. I/O only; the rules live in lib/opsIssues.mjs and lib/opsLifecycle.mjs.
//
// runOpsIssueSync (sync job, run by the cron route or an admin POST):
//   1. Loads the merchant -> KAM index (business_master, paged), reusing it between runs until a KAM funnel upload changes it (lib/kamIndexCache.mjs).
//   2. For each source (ISD, CTG, the eight division Ops Issues tabs, OSD, and the tracker tabs IR/TNL/Sort), reads A1:L; division reads extend through P and validate M. Stops that source if the header row has changed (a blank header cell is written back instead; see checkOpsHeader).
//   3. Gives a system Issue ID to rows with a blank A cell (rpc next_issue_id), and fills I (KAM Name) on a Merchant Name match.
//   4. New rows start at Raised (sheet J). For existing rows the DB is the source for J (status) and K (validation):
//      a sheet cell that differs is rewritten from the DB.
//   5. Writes changed sheet cells, including static DB-calculated N:P values only on forward-enabled division rows, then upserts into public.ops_issues (key issue_id).
//   6. Mirrors division-owned issues (and issues on active OSD hubs) into OSD Ops Issues. Mirrors never claim DB source ownership.
//      Division sources run before OSD so an existing OSD-imported ID is claimed by its division without a duplicate.
// saveKamFeedback (tracker PATCH): writes column L on the sheet first, then ops_issues — and, when the save has
// content and the issue is still Picked, moves it to In Progress (sheet J + DB together). Column B is sheet-owned except for division blank-timestamp backfills.
// applyIssueChange (tracker PATCH for pick, start, resolve, not resolved, validation): claims the change in the DB
//   first (guarded by the expected current status), then writes the sheet cells. If the sheet write fails, the DB change is rolled back.
//   The route schedules the best-effort OSD mirror after the response; the sync job retries any mirror failure.

import { supabaseAdmin } from './supabase.js';
import { OUTBOUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';
import { sheetIdForZone, getSheetsClient } from './sheets.js';
import { OPS_HEADERS, OPS_DIVISION_HEADERS, OPS_LAST_COL, L, OPS_HUB_ZONES, OPS_TRACKER_SHEET_IDS, OPS_SOURCE_KEYS, isDivisionSourceKey, divisionForSourceKey, shouldClaimOpsSource, tabForSource, tabForSheetId, parseOpsRow, planOpsRow, toDbRecord, checkOpsHeader } from './opsIssues.mjs';
import { divisionSheetId } from './divisionRows.mjs';
import { opsSlaCells } from './opsSla.mjs';
import { opsRaiseTimeBackfill, opsTimestampFormatRequests } from './opsTimestamp.mjs';
import { mirrorOpsToOsd } from './opsMirror.mjs';
import { planSyncLifecycle, feedbackStartPatch } from './opsLifecycle.mjs';
import { opsNoticeRows } from './opsNotify.mjs';
import { insertNotifications } from './notify.js';
import { loadKamIndex } from './kamIndexCache.mjs';

export const OPS_ZONES = OPS_HUB_ZONES;
const PAGE = 1000;
const CHUNK = 200;

const rangeOn = (tab, r) => `'${tab}'!${r}`;

// Spreadsheet ID and tab for a sync source key (ISD, OSD, CTG, eight divisions, IR, TNL, CENTRAL_SORT).
function sourceFor(key) {
  if (isDivisionSourceKey(key)) {
    const division = divisionForSourceKey(key);
    return { sid: divisionSheetId(division) || null, tab: tabForSource(key), division };
  }
  const sid = OPS_HUB_ZONES.includes(key) ? sheetIdForZone(key) : OPS_TRACKER_SHEET_IDS[key];
  return { sid: sid || null, tab: tabForSource(key) };
}

// All source IDs by key. Used to find the tab for an issue's sheet when a KAM writes to it.
export function sourceIds() {
  return Object.fromEntries(OPS_SOURCE_KEYS.map((k) => [k, sourceFor(k).sid]));
}

// Tab an issue's row lives on, from its spreadsheet ID. Throws if the ID is not one of the sync sources.
function tabForIssueSheet(sid) {
  const tab = tabForSheetId(sourceIds(), sid);
  if (!tab) throw new OpsError(409, 'This issue is not on an Ops Issues sheet');
  return tab;
}

export class OpsError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Retries transient Google API errors (rate limit and 5xx) with a short backoff. Writes here are idempotent.
async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const code = Number(e?.code ?? e?.response?.status ?? 0);
      if (![429, 500, 502, 503, 504].includes(code)) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

// Division Ops Issues historically used a date-only display format in column B.
// N:P are static DB-calculated text, so only B needs date-time formatting.
async function ensureOpsTimestampFormat(sheets, sid, tab) {
  const meta = await withRetry(() => sheets.spreadsheets.get({
    spreadsheetId: sid,
    fields: 'sheets(properties(sheetId,title,gridProperties(rowCount)))',
  }));
  const sheet = (meta.data.sheets || []).find((s) => s.properties.title === tab);
  if (!sheet) throw new Error(`${tab} tab not found`);
  const sheetId = sheet.properties.sheetId;
  const rowCount = sheet.properties.gridProperties?.rowCount || 2;
  const requests = opsTimestampFormatRequests(sheetId, rowCount);
  await withRetry(() => sheets.spreadsheets.batchUpdate({ spreadsheetId: sid, requestBody: { requests } }));
}

// PostgREST returns at most 1000 rows per request. buildQuery must return a fresh query each call.
export async function fetchAll(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1);
    if (error) throw new Error('DB read failed: ' + error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function newIssueId(sb) {
  const { data, error } = await sb.rpc('next_issue_id');
  if (error || !data) throw new Error('could not create Issue ID: ' + (error?.message || 'empty result'));
  return data;
}

// Upserts records in chunks. PostgREST fills any column missing from a batch with null, so records are grouped by their column set first.
async function upsertGrouped(sb, records) {
  const groups = new Map();
  for (const r of records) {
    const key = Object.keys(r).sort().join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  let n = 0;
  for (const part of groups.values()) {
    for (let i = 0; i < part.length; i += CHUNK) {
      const chunk = part.slice(i, i + CHUNK);
      const { error } = await sb.from('ops_issues').upsert(chunk, { onConflict: 'issue_id' });
      if (error) throw new Error('DB upsert failed: ' + error.message);
      n += chunk.length;
    }
  }
  return n;
}

export async function syncZone(sourceKey, { sb, sheets, index, dryRun, users = [] }) {
  const { sid, tab } = sourceFor(sourceKey);
  if (!sid) throw new Error('sheet id not set');
  const range = (r) => rangeOn(tab, r);
  const divisionSource = isDivisionSourceKey(sourceKey);
  const expectedHeaders = divisionSource ? OPS_DIVISION_HEADERS : OPS_HEADERS;
  const readLastCol = divisionSource ? 'P' : OPS_LAST_COL;

  // Division rows are read as formulas so existing N:P formulas compare unequal
  // to the calculated text and are replaced with static values on the first run.
  const res = await withRetry(() => sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: range(`A1:${readLastCol}`),
    valueRenderOption: divisionSource ? 'FORMULA' : 'FORMATTED_VALUE',
  }));
  const values = res.data.values || [];
  const header = checkOpsHeader(values[0], expectedHeaders);
  if (!header.ok) throw new Error(`header row does not match the Ops Issues layout (${header.problems.join('; ')}); zone skipped`);

  const plans = [];
  for (let i = 1; i < values.length; i++) {
    const rowNumber = i + 1;
    const o = parseOpsRow(values[i]);
    const plan = planOpsRow(o, index);
    if (!plan.skip) plans.push({ rowNumber, o, plan, issueId: o.issue_id, currentSla: (values[i] || []).slice(13, 16) });
  }

  // Issue IDs for blank rows. Duplicate IDs (same ID on two rows) are reported and not written.
  for (const p of plans) {
    if (p.plan.actions.needsId) p.issueId = dryRun ? `(new-${p.rowNumber})` : await newIssueId(sb);
  }
  const seen = new Set();
  const duplicateIds = [];
  for (const p of plans) {
    if (seen.has(p.issueId)) { duplicateIds.push(p.issueId); p.duplicate = true; }
    else seen.add(p.issueId);
  }

  // DB state for these IDs. Read in dry runs too (reads only), so the dry run reports what a real run would do.
  const ids = plans.filter((p) => !p.duplicate && !p.issueId.startsWith('(new')).map((p) => p.issueId);
  const existing = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const { data: rows, error } = await sb.from('ops_issues')
      .select('issue_id,kam_feedback,team_lead_feedback,issue_status,validation,created_at,raised_at,sheet_spreadsheet_id,sheet_row_number,picked_at,closed_at,sla_projection_enabled_at').in('issue_id', part);
    if (error) throw new Error('DB read failed: ' + error.message);
    for (const r of rows || []) existing.set(r.issue_id, r);
  }

  const now = new Date();
  for (const p of plans) {
    if (p.duplicate) continue;
    const dbRow = existing.get(p.issueId) || null;
    p.dbRow = dbRow;
    p.claimSource = shouldClaimOpsSource(sourceKey, sid, dbRow, process.env.SHEET_OSD);
    const adoptSheetLifecycle = Boolean(dbRow && p.claimSource && isDivisionSourceKey(sourceKey) && String(dbRow.sheet_spreadsheet_id || '').trim() === process.env.SHEET_OSD);
    p.life = planSyncLifecycle({ dbRow, sheet: { issue_status: p.o.issue_status, validation: p.o.validation }, now, adoptSheetLifecycle });
    // Server writes do not fire the sheet's on-edit stampler. Backfill a blank
    // raise time on division rows from the DB lifecycle time (or this sync for
    // a brand-new row) so Sylhet and the other divisions cannot stay blank.
    if (divisionSource) {
      p.raiseTimeBackfill = opsRaiseTimeBackfill({
        sheetRaiseTime: p.o.raise_time,
        consignmentId: p.o.consignment_id,
        merchantName: p.o.merchant_name,
        dbRaisedAt: dbRow?.raised_at,
        newRaisedAt: p.life.insert?.raised_at,
        now: now.toISOString(),
      });
      p.slaCells = opsSlaCells({
        raised_at: p.life.insert?.raised_at || p.life.backfill?.raised_at || dbRow?.raised_at || null,
        picked_at: p.life.backfill?.picked_at || dbRow?.picked_at || null,
        closed_at: p.life.backfill?.closed_at || dbRow?.closed_at || null,
        issue_status: p.life.insert?.issue_status || p.life.status || dbRow?.issue_status || 'Raised',
        kam_feedback: p.o.kam_feedback || dbRow?.kam_feedback || '',
        team_lead_feedback: p.o.team_lead_feedback || '',
      }, now);
      const norm = (v) => String(v ?? '').trim();
      const effectiveKamFeedback = p.o.kam_feedback || dbRow?.kam_feedback || '';
      const feedbackChanged = norm(effectiveKamFeedback) !== norm(dbRow?.kam_feedback);
      const leadFeedbackChanged = norm(p.o.team_lead_feedback) !== norm(dbRow?.team_lead_feedback);
      // Forward-only cutover: historical rows keep their existing N:P
      // formulas/values until they are newly projected or receive a real
      // lifecycle/feedback change after this feature is enabled.
      p.slaProjectionEnabled = Boolean(dbRow?.sla_projection_enabled_at) || p.life.isNew || feedbackChanged || leadFeedbackChanged;
      const currentSla = (p.currentSla || []).map((v) => String(v ?? ''));
      p.slaNeedsWrite = p.slaProjectionEnabled && (currentSla.length !== 3 || currentSla.some((v, i) => v !== p.slaCells[i]));
    }
  }

  // Sheet write-back: IDs, KAM Name, raise time, DB-authoritative status/validation,
  // and static DB-calculated N:P values on forward-enabled division rows only.
  // Historical N:P formulas/values are deliberately left untouched.
  const data = [];
  // A blank header cell is written back (see checkOpsHeader); the column itself never moved.
  if (!dryRun) for (const r of header.repairs) data.push({ range: range(r.cell), values: [[r.value]] });
  for (const p of plans) {
    if (p.duplicate) continue;
    if (dryRun) continue;
    if (p.plan.actions.needsId) data.push({ range: range(`A${p.rowNumber}`), values: [[p.issueId]] });
    if (p.raiseTimeBackfill) data.push({ range: range(`${L.raise_time}${p.rowNumber}`), values: [[p.raiseTimeBackfill]] });
    if (p.plan.actions.kam_name) data.push({ range: range(`${L.kam_name}${p.rowNumber}`), values: [[p.plan.actions.kam_name]] });
    for (const [col, v] of Object.entries(p.life.sheetCells)) data.push({ range: range(`${col}${p.rowNumber}`), values: [[v]] });
    if (p.slaNeedsWrite) data.push({ range: range(`N${p.rowNumber}:P${p.rowNumber}`), values: [p.slaCells] });
  }
  if (!dryRun && data.length) {
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sid, requestBody: { valueInputOption: 'RAW', data } }));
  }
  if (!dryRun && divisionSource) {
    await ensureOpsTimestampFormat(sheets, sid, tab);
  }

  const records = [];
  const newRecords = [];
  let mirrorRows = 0;
  for (const p of plans) {
    if (p.duplicate) continue;
    // A row seen only on a mirror (OSD master or a KAM tracker tab) must not
    // overwrite the division/zone record that owns the issue.
    if (!p.life.isNew && !p.claimSource) { mirrorRows++; continue; }
    const rec = toDbRecord(p.o, {
      issueId: p.issueId,
      kamName: p.plan.actions.kam_name || p.o.kam_name,
      dbFeedback: p.dbRow?.kam_feedback ?? null,
      sid,
      rowNumber: p.rowNumber,
    });
    // Division column M is the source for Team Lead Feedback. The same DB
    // record stores the calculated N:P values that are dumped to the sheet.
    if (divisionSource) {
      rec.team_lead_feedback = p.o.team_lead_feedback || null;
      [rec.response_within, rec.issue_pick_sla, rec.issue_resolution_sla] = p.slaCells;
      if (p.slaProjectionEnabled && !p.dbRow?.sla_projection_enabled_at) {
        rec.sla_projection_enabled_at = now.toISOString();
      }
    }
    if (p.life.isNew) {
      const fresh = { ...rec, validation: p.life.validation, ...p.life.insert };
      records.push(fresh);
      newRecords.push(fresh);
    } else {
      // Existing origin rows: status and validation stay as the DB has them,
      // except the one-time division adoption handled by the lifecycle plan.
      if (p.life.adopt) {
        records.push({ ...rec, issue_status: p.life.status, validation: p.life.validation, ...p.life.backfill });
      } else {
        const { issue_status, validation, ...keep } = rec;
        records.push(p.life.backfill ? { ...keep, ...p.life.backfill } : keep);
      }
    }
  }

  let upserted = 0;
  let notified = 0;
  let notifyError = null;
  if (!dryRun) {
    const stamp = new Date().toISOString();
    upserted = await upsertGrouped(sb, records.map((r) => ({ ...r, updated_at: stamp })));
    // Bell notice for each issue raised in this run (first sync that saw the row). Only after the DB write succeeded.
    // A failed notice write is reported, not thrown: the issue itself is already saved.
    try {
      const rows = opsNoticeRows(newRecords, users);
      await insertNotifications(sb, rows);
      notified = rows.length;
    } catch (e) {
      notifyError = e.message;
    }
  }

  const live = plans.filter((p) => !p.duplicate);
  return {
    rows: plans.length,
    idsAssigned: plans.filter((p) => p.plan.actions.needsId).length,
    raised: live.filter((p) => p.life.isNew).length,
    raiseTimeBackfills: live.filter((p) => p.raiseTimeBackfill).length,
    timestampFormatEnsured: !dryRun && isDivisionSourceKey(sourceKey),
    adopted: live.filter((p) => p.life.adopt).length,
    statusWriteBacks: live.filter((p) => p.life.sheetCells[L.issue_status]).length,
    validationWriteBacks: live.filter((p) => p.life.sheetCells[L.validation]).length,
    slaWriteBacks: live.filter((p) => p.slaNeedsWrite).length,
    headerRepaired: header.repairs.map((r) => r.cell),
    kamFilled: plans.filter((p) => p.plan.actions.kam_name).length,
    kamNotFound: plans.filter((p) => p.plan.kamStatus === 'not_found').length,
    kamAmbiguous: plans.filter((p) => p.plan.kamStatus === 'ambiguous').length,
    noMerchant: plans.filter((p) => p.plan.kamStatus === 'no_merchant').length,
    duplicateIds,
    mirrorRows,
    upserted: dryRun ? 0 : upserted,
    wouldUpsert: records.length,
    notified,
    notifyError,
  };
}

// Sync job. dryRun reads everything and reports, with no writes to the sheet or the DB.
export async function runOpsIssueSync({ zones = OPS_SOURCE_KEYS, dryRun = false, timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const sb = supabaseAdmin({ timeoutMs });
  // Rebuilt only when a KAM funnel upload has happened since the last run (lib/kamIndexCache.mjs).
  const kam = await loadKamIndex(sb, () => fetchAll(() => sb.from('business_master').select('business_id,business_name,kam_name,is_active').order('business_id')));
  const index = kam.index;
  const { data: users, error: uErr } = await sb.from('users_roles').select('email, role, display_name, kam_aliases, is_active').eq('is_active', true);
  if (uErr) throw new Error('DB read failed: ' + uErr.message);
  const sheets = await getSheetsClient({ timeoutMs });
  const report = { dryRun, masterRows: kam.masterRows, merchantKeys: index.size, kamIndexCached: kam.cached, zones: {}, errors: [] };
  for (const zone of zones) {
    try {
      report.zones[zone] = await syncZone(zone, { sb, sheets, index, dryRun, users: users || [] });
    } catch (e) {
      report.errors.push(`${zone}: ${e.message}`);
    }
  }
  try {
    report.osdMirror = await mirrorOpsToOsd({ sb, sheets, dryRun });
  } catch (e) {
    report.errors.push(`OSD mirror: ${e.message}`);
  }
  return report;
}

// Finds the sheet row for an issue. Uses the stored row number when it still holds this ID, else searches column A.
async function findSheetRow(sheets, sid, tab, issueId, hint) {
  if (hint) {
    const probe = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: rangeOn(tab, `A${hint}`) }));
    if (String(probe.data.values?.[0]?.[0] ?? '').trim() === issueId) return hint;
  }
  const col = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: rangeOn(tab, 'A2:A') }));
  const idx = (col.data.values || []).findIndex((r) => String(r?.[0] ?? '').trim() === issueId);
  return idx === -1 ? null : idx + 2;
}

// Writes cells on one issue's row. cells: { [L.issue_status]: 'Picked', [L.validation]: 'Valid' }, column letter to value.
// Also used by lib/divisionOpsIo.js, which writes a division Ops Issues edit to the OSD master sheet row.
export async function writeOpsCells(issue, cells, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!issue.sheet_spreadsheet_id) throw new OpsError(409, 'This issue is not linked to a sheet');
  const sheets = await getSheetsClient({ timeoutMs });
  const tab = tabForIssueSheet(issue.sheet_spreadsheet_id);
  const row = await findSheetRow(sheets, issue.sheet_spreadsheet_id, tab, issue.issue_id, issue.sheet_row_number);
  if (!row) throw new OpsError(502, 'Issue row not found on the sheet');
  const data = Object.entries(cells).map(([col, v]) => ({ range: rangeOn(tab, `${col}${row}`), values: [[v ?? '']] }));
  await withRetry(() => sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: issue.sheet_spreadsheet_id,
    requestBody: { valueInputOption: 'RAW', data },
  }));
  return row;
}

// DB first (guarded), then the sheet. On a sheet failure the DB change is rolled back, so the two stay in step.
// guard: { col, value } must still hold when the change is applied, else 409 (someone else changed the issue).
async function applyIssueChange(issue, { guard, patch, rollback, cells }) {
  const sb = supabaseAdmin();
  const stamp = new Date().toISOString();
  let q = sb.from('ops_issues').update({
    ...patch,
    sla_projection_enabled_at: issue.sla_projection_enabled_at || stamp,
    updated_at: stamp,
  }).eq('issue_id', issue.issue_id);
  if (guard) q = q.eq(guard.col, guard.value);
  const { data, error } = await q.select('issue_id').maybeSingle();
  if (error) throw new OpsError(500, 'DB update failed: ' + error.message);
  if (!data) throw new OpsError(409, 'The issue changed. Reload the page and try again.');
  try {
    await writeOpsCells(issue, cells);
  } catch (e) {
    const undo = sb.from('ops_issues').update({
      ...rollback,
      sla_projection_enabled_at: issue.sla_projection_enabled_at ?? null,
      updated_at: new Date().toISOString(),
    }).eq('issue_id', issue.issue_id);
    const { error: undoErr } = await undo;
    const tail = undoErr ? ' The DB could not be restored; the next sync will write the tracker value back to the sheet.' : '';
    throw new OpsError(502, 'Save failed. Nothing was changed.' + tail + (e?.message ? ` (${e.message})` : ''));
  }
}

// Bulk version of applyIssueChange, for the Ops-KAM bulk actions (lib/opsBulk.mjs plans each item).
// items: [{ issue, guard, patch, rollback, cells }].
//   1. Claims each issue in the DB (guarded, one update each). A guard miss is skipped: someone changed it.
//   2. Per spreadsheet: reads column A once, finds every claimed row, and writes all their cells in ONE batch,
//      so 100 issues cost a couple of Sheets calls, not two hundred (the API allows 60 a minute).
//   3. A row that is not on the sheet, or a failed batch, restores those issues' DB values.
// Returns { updated: [{ issue_id, patch }], skipped: [{ issue_id, reason }], failed: [{ issue_id, reason }] }.
export async function applyBulkIssueChanges(items, { timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  const sb = supabaseAdmin();
  const updated = [];
  const skipped = [];
  const failed = [];
  const claimed = [];

  for (const it of items) {
    const { issue } = it;
    if (!issue.sheet_spreadsheet_id || !tabForSheetId(sourceIds(), issue.sheet_spreadsheet_id)) {
      skipped.push({ issue_id: issue.issue_id, reason: 'Not on an Ops Issues sheet' });
      continue;
    }
    const stamp = new Date().toISOString();
    let q = sb.from('ops_issues').update({
      ...it.patch,
      sla_projection_enabled_at: issue.sla_projection_enabled_at || stamp,
      updated_at: stamp,
    }).eq('issue_id', issue.issue_id);
    if (it.guard) q = q.eq(it.guard.col, it.guard.value);
    const { data, error } = await q.select('issue_id').maybeSingle();
    if (error) { failed.push({ issue_id: issue.issue_id, reason: 'DB update failed: ' + error.message }); continue; }
    if (!data) { skipped.push({ issue_id: issue.issue_id, reason: 'Changed by someone else' }); continue; }
    claimed.push(it);
  }

  const undo = async (it, reason) => {
    const { error } = await sb.from('ops_issues').update({
      ...it.rollback,
      sla_projection_enabled_at: it.issue.sla_projection_enabled_at ?? null,
      updated_at: new Date().toISOString(),
    }).eq('issue_id', it.issue.issue_id);
    const tail = error ? ' The DB could not be restored; the next sync writes the tracker value back to the sheet.' : '';
    failed.push({ issue_id: it.issue.issue_id, reason: reason + tail });
  };

  const bySheet = new Map();
  for (const it of claimed) {
    const sid = it.issue.sheet_spreadsheet_id;
    if (!bySheet.has(sid)) bySheet.set(sid, []);
    bySheet.get(sid).push(it);
  }
  if (!bySheet.size) return { updated, skipped, failed };

  let sheets;
  try {
    sheets = await getSheetsClient({ timeoutMs });
  } catch (e) {
    for (const it of claimed) await undo(it, `Sheet connection failed. Nothing was changed. (${e.message})`);
    return { updated, skipped, failed };
  }

  for (const [sid, group] of bySheet) {
    const tab = tabForSheetId(sourceIds(), sid);
    let colA;
    try {
      const res = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: rangeOn(tab, 'A1:A') }));
      colA = (res.data.values || []).map((r) => String(r?.[0] ?? '').trim());
    } catch (e) {
      for (const it of group) await undo(it, `Sheet read failed. Nothing was changed. (${e.message})`);
      continue;
    }
    const rowOf = (it) => {
      const hint = Number(it.issue.sheet_row_number);
      if (hint >= 2 && colA[hint - 1] === it.issue.issue_id) return hint;
      const idx = colA.indexOf(it.issue.issue_id);
      return idx >= 1 ? idx + 1 : null;
    };
    const ready = [];
    const data = [];
    for (const it of group) {
      const row = rowOf(it);
      if (!row) { await undo(it, 'Issue row not found on the sheet. Nothing was changed.'); continue; }
      ready.push(it);
      for (const [col, v] of Object.entries(it.cells)) data.push({ range: rangeOn(tab, `${col}${row}`), values: [[v ?? '']] });
    }
    if (!data.length) continue;
    try {
      await withRetry(() => sheets.spreadsheets.values.batchUpdate({ spreadsheetId: sid, requestBody: { valueInputOption: 'RAW', data } }));
      for (const it of ready) updated.push({ issue_id: it.issue.issue_id, patch: it.patch });
    } catch (e) {
      for (const it of ready) await undo(it, `Sheet write failed. Nothing was changed. (${e.message})`);
    }
  }
  return { updated, skipped, failed };
}

// Lifecycle action (pick, start, resolve, not_resolved). plan comes from applyAction in lib/opsLifecycle.mjs.
export async function applyLifecycle(issue, plan) {
  const guard = plan.from ? { col: 'issue_status', value: plan.from } : null;
  await applyIssueChange(issue, { guard, patch: plan.patch, rollback: plan.rollback, cells: plan.cells });
  return plan.patch;
}

// Validation. plan comes from applyValidation in lib/opsLifecycle.mjs.
// A content save on a Picked issue also starts it (feedbackStartPatch): the DB claim is
// then guarded on issue_status = 'Picked' so a concurrent status change cannot be clobbered.
export async function applyValidationChange(issue, plan) {
  const start = feedbackStartPatch(issue, String(plan.patch?.validation ?? '').trim() !== '');
  const patch = { ...plan.patch, ...(start?.patch || {}) };
  const rollback = { ...plan.rollback, ...(start?.rollback || {}) };
  const cells = { ...plan.cells, ...(start?.cells || {}) };
  const guard = start ? { col: 'issue_status', value: 'Picked' } : null;
  await applyIssueChange(issue, { guard, patch, rollback, cells });
  return patch;
}

// Validation + KAM Feedback saved together by the tracker's single save button.
// The DB is claimed first and both sheet cells (K and L) are written in one
// batch; a sheet failure restores the previous DB values, matching the
// validation-only write path. When either value has content and the issue is
// still Picked, the claim also moves it to In Progress (sheet cell J included).
export async function saveValidationAndKamFeedback(issue, validationPlan, text) {
  const patch = { ...validationPlan.patch, kam_feedback: text };
  const rollback = { ...validationPlan.rollback, kam_feedback: issue.kam_feedback ?? null };
  const cells = { ...validationPlan.cells, [L.kam_feedback]: text ?? '' };
  const start = feedbackStartPatch(issue,
    String(validationPlan.patch?.validation ?? '').trim() !== '' || String(text ?? '').trim() !== '');
  if (start) {
    Object.assign(patch, start.patch);
    Object.assign(rollback, start.rollback);
    Object.assign(cells, start.cells);
  }
  const guard = start ? { col: 'issue_status', value: 'Picked' } : null;
  await applyIssueChange(issue, { guard, patch, rollback, cells });
  return patch;
}

// Saves KAM Feedback to the sheet (the KAM Feedback column, L.kam_feedback) and then to ops_issues.
// When the save carries content and the issue is still Picked, the status moves to In Progress in
// the same write (sheet cell J + DB, guarded on issue_status = 'Picked'); a guard miss means
// someone changed the status concurrently — the response is 409 and the next sync rewrites the
// sheet cell from the DB. Throws on failure, with the DB unchanged.
export async function saveKamFeedback(issue, text) {
  const start = feedbackStartPatch(issue, String(text ?? '').trim() !== '');
  if (!issue.sheet_spreadsheet_id) throw new Error('This issue is not linked to a sheet');
  const sheets = await getSheetsClient();
  const tab = tabForIssueSheet(issue.sheet_spreadsheet_id);
  const row = await findSheetRow(sheets, issue.sheet_spreadsheet_id, tab, issue.issue_id, issue.sheet_row_number);
  if (!row) throw new Error('Issue row not found on the sheet');
  if (start) {
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: issue.sheet_spreadsheet_id,
      requestBody: {
        valueInputOption: 'RAW',
        data: [
          { range: rangeOn(tab, `${L.kam_feedback}${row}`), values: [[text ?? '']] },
          { range: rangeOn(tab, `${L.issue_status}${row}`), values: [[start.patch.issue_status]] },
        ],
      },
    }));
  } else {
    await withRetry(() => sheets.spreadsheets.values.update({
      spreadsheetId: issue.sheet_spreadsheet_id,
      range: rangeOn(tab, `${L.kam_feedback}${row}`),
      valueInputOption: 'RAW',
      requestBody: { values: [[text ?? '']] },
    }));
  }
  let q = supabaseAdmin().from('ops_issues')
    .update({
      kam_feedback: text,
      ...(start ? { issue_status: start.patch.issue_status, in_progress_at: start.patch.in_progress_at } : {}),
      sheet_row_number: row,
      sla_projection_enabled_at: issue.sla_projection_enabled_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('issue_id', issue.issue_id);
  if (start) q = q.eq('issue_status', 'Picked');
  const { data, error } = await q.select('issue_id').maybeSingle();
  if (error) throw new Error('DB update failed after the sheet was saved (the next sync will copy the sheet value): ' + error.message);
  if (start && !data) throw new OpsError(409, 'The issue changed. Reload the page and try again.');
  return { row, kam_feedback: text, ...(start ? start.patch : {}) };
}


import { supabaseAdmin } from './supabase';
import { OUTBOUND_API_TIMEOUT_MS } from './fetchTimeout.mjs';
import { notifyHubResponse } from './notify';
import { DIVISIONS, divisionSheetEnv, divisionSheetId, hubsForDivision, fmtDhaka } from './divisionRows.mjs';
import { planPullRow, buildPatch, baselineStampData, dhakaStampMinutes, IDX_LAST_SYNCED } from './divisionPull.mjs';
import { loadDivisionFieldChanges } from './divisionConflicts.mjs';
import { sheetsClient, withRetry } from './divisionSync';

// Division sheet -> DB. Reads the response columns of one division's Active tab and writes changed values to escalations.
// Rules are in lib/divisionPull.mjs (which columns, conflict check, patch). This file only does the I/O.
// Every applied change: row_version + 1 (guarded: the update only runs if the version is still the one read),
// audit_log (source 'sheet'), sync_log (sheet_to_db), notification. Then AD and AE are written back to the sheet.

const CHUNK = 200;

// dryRun: plans and reports, writes nothing.
export async function pullDivision(division, { dryRun = false, timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!DIVISIONS.includes(division)) throw new Error(`Unknown division ${division}`);
  const envName = divisionSheetEnv(division);
  const sid = divisionSheetId(division);
  if (!sid) return { division, skipped: `${envName} not set` };

  const sb = supabaseAdmin({ timeoutMs });
  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubErr) throw new Error(`hub_master: ${hubErr.message}`);
  const hubs = hubsForDivision(hubRows, division);

  const sheets = sheetsClient(timeoutMs);
  const res = await withRetry(() => sheets.spreadsheets.values.get({ spreadsheetId: sid, range: "'Active'!A2:AF" }));
  const rows = res.data.values || [];
  const ids = [...new Set(rows.map((r) => String(r?.[0] ?? '').trim()).filter(Boolean))];

  const dbById = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await sb.from('escalations').select('*').in('issue_id', ids.slice(i, i + CHUNK));
    if (error) throw new Error(`escalations: ${error.message}`);
    for (const r of data || []) dbById.set(r.issue_id, r);
  }

  const sinceByIssue = new Map();
  for (const r of rows) {
    const id = String(r?.[0] ?? '').trim();
    const baseline = dhakaStampMinutes(r?.[IDX_LAST_SYNCED]);
    if (id && baseline !== null) sinceByIssue.set(id, new Date(baseline * 60000).toISOString());
  }
  let auditByIssue = null;
  try {
    auditByIssue = await loadDivisionFieldChanges(sb, sinceByIssue);
  } catch { /* conservative row-level fallback in planPullRow */ }

  const summary = { division, dryRun, sheetRows: rows.length, applied: 0, changes: 0, conflicts: 0, raced: 0, errors: 0, skipped: {}, details: [] };
  const work = [];
  rows.forEach((r, i) => {
    const sheetRow = i + 2;
    const id = String(r?.[0] ?? '').trim();
    const plan = planPullRow(r, dbById.get(id), {
      division, hubs, dbChangedFields: auditByIssue ? auditByIssue.get(id) || new Map() : null,
    });
    if (plan.action === 'skip') { summary.skipped[plan.reason] = (summary.skipped[plan.reason] || 0) + 1; return; }
    if (plan.conflicts.length) {
      summary.conflicts += plan.conflicts.length;
      summary.details.push({ issue_id: id, row: sheetRow, conflict: plan.conflicts });
    }
    if (plan.changes.length) {
      summary.changes += plan.changes.length;
      summary.details.push({ issue_id: id, row: sheetRow, changes: plan.changes });
      work.push({ id, sheetRow, changes: plan.changes, conflicts: plan.conflicts, dbRow: dbById.get(id) });
    } else if (!plan.conflicts.length && plan.needsBaseline) {
      // The row is clean but its AE predates the DB. This happens after a partial
      // apply once the remaining conflict is resolved; refresh AE without a DB write.
      work.push({ id, sheetRow, changes: [], conflicts: [], dbRow: dbById.get(id), baselineOnly: true });
    }
  });
  if (dryRun || !work.length) return summary;

  const stamps = [];
  const layerTimes = [];
  for (const w of work) {
    const nowIso = new Date().toISOString();
    if (w.baselineOnly) {
      stamps.push({
        row: w.sheetRow,
        version: w.dbRow.row_version,
        stamp: fmtDhaka(nowIso),
        applied: false,
      });
      layerTimes.push({ row: w.sheetRow, updated: w.dbRow });
      continue;
    }
    const patch = buildPatch(w.dbRow, w.changes, nowIso);
    const { data, error } = await sb.from('escalations').update(patch)
      .eq('issue_id', w.id).eq('row_version', w.dbRow.row_version).select('*');
    if (error) { summary.errors++; continue; }
    if (!data || !data.length) { summary.raced++; continue; } // DB row changed while we read it. Picked up next run.
    const updated = data[0];
    summary.applied++;
    await sb.from('audit_log').insert(w.changes.map((c) => ({
      issue_id: w.id, field_name: c.field, old_value: c.from || null, new_value: c.to || '',
      actor_email: `division:${division}`, source: 'sheet',
    })));
    await sb.from('sync_log').insert({
      direction: 'sheet_to_db', issue_id: w.id, spreadsheet_id: sid, status: 'success',
      payload: { division, row: w.sheetRow, changes: w.changes },
    });
    for (const c of w.changes) {
      try { await notifyHubResponse(sb, updated, c.field, c.to); } catch { /* notification never blocks the write */ }
    }
    stamps.push({
      row: w.sheetRow,
      version: updated.row_version,
      stamp: fmtDhaka(nowIso),
      conflicts: w.conflicts.length,
    });
    layerTimes.push({ row: w.sheetRow, updated });
  }

  if (stamps.length) {
    // AD always advances after an apply. AE advances only when no conflicts remain;
    // a clean no-op refresh advances AE alone after a resolved partial apply.
    const data = stamps.flatMap((s) => baselineStampData(s.row, s));
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sid, requestBody: { valueInputOption: 'RAW', data },
    }));
  }
  summary.stamped = stamps.length;
  if (layerTimes.length) {
    await withRetry(() => sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sid,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: layerTimes.map(({ row, updated }) => ({
          range: `'Active'!AK${row}:AM${row}`,
          values: [[fmtDhaka(updated.layer1_response_time), fmtDhaka(updated.layer2_response_time), fmtDhaka(updated.layer3_response_time)]],
        })),
      },
    }));
    summary.layerTimesStamped = layerTimes.length;
  }
  return summary;
}


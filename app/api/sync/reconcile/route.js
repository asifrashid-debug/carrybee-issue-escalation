import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { pushToSheet, readSheetOps, withDerived, escToRow, COLS } from '../../../../lib/sheets';
import { requireUser, requireRole } from '../../../../lib/session';
import { readAllPages } from '../../../../lib/pagination.mjs';
export const dynamic = 'force-dynamic';
const ROW_VERSION_IDX = COLS.indexOf('row_version');
const DERIVED_IDX = ['issue_pick_check', 'issue_resolution_check', 'overall_validation'].map((field) => COLS.indexOf(field));
const LAYER_TIME_IDX = ['layer1_response_time', 'layer2_response_time', 'layer3_response_time'].map((field) => COLS.indexOf(field));
// Reconciliation: compare sheet Ops block with DB; repair drift by field ownership; re-append missing rows.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const denied = requireRole(session, ['admin']); if (denied) return denied;
  const sb = supabaseAdmin();
  const body = await req.json().catch(()=>({}));
  const zone = body.zone;
  const sidMap = { ISD: process.env.SHEET_ISD, OSD: process.env.SHEET_OSD, CTG: process.env.SHEET_CTG };
  const sid = sidMap[zone];
  if (!sid) return NextResponse.json({ error: 'zone ISD/OSD/CTG required' }, { status: 400 });
  let sheetRows = [];
  try { sheetRows = await readSheetOps(sid, { includeLayerTimes: zone === 'OSD' }); } catch(e){ return NextResponse.json({ error: 'Sheet read failed: '+e.message }, { status: 500 }); }
  // Every row of the zone, read in pages (a plain select stops at 1000 rows). A read error stops the run; it does not reconcile a partial list.
  let dbRows;
  try {
    ({ rows: dbRows } = await readAllPages((from, to) =>
      sb.from('escalations').select('*').eq('zone', zone).eq('is_archived', false).neq('route_hub', false).order('issue_id', { ascending: true }).range(from, to)));
  } catch (e) {
    return NextResponse.json({ error: 'DB read failed: ' + e.message }, { status: 500 });
  }
  const sheetById = new Map();
  for (let i=1;i<sheetRows.length;i++) { const r = sheetRows[i]; if (r[0]) sheetById.set(r[0], { rowNum: i+1, vals: r }); }
  let repaired = 0, reappended = 0, checked = 0, derivedFixed = 0;
  for (const e of (dbRows||[])) {
    checked++;
    const s = sheetById.get(e.issue_id);
    if (!s) { try { await pushToSheet(e); reappended++; } catch {} continue; }
    // Compare Ops block (cols Q-AA indices 16-26) — if drift, DB wins for requester, last-write for ops (here: push DB to sheet)
    // Simplified: re-push if row_version mismatch
    const sheetVer = parseInt(s.vals[ROW_VERSION_IDX]||'0'); // Row Version, found by name in COLS
    // Also repair when the derived AF-AH cells (Issue Pick, Issue Resolution, Overall Validation) differ from
    // what the DB gives now. Ops edits in the sheet update the DB without re-pushing these cells.
    const enriched = await withDerived(e);
    const derived = enriched._derived;
    const sheetDerived = DERIVED_IDX.map((i) => String(s.vals[i] ?? '').trim());
    const derivedDrift = derived.some((v, i) => v !== sheetDerived[i]);
    // Backfilled response timestamps do not bump row_version, so repair their drift explicitly.
    const dbRow = escToRow(enriched);
    const layerTimeDrift = zone === 'OSD' && LAYER_TIME_IDX.some((i) => String(s.vals[i] ?? '').trim() !== dbRow[i]);
    if (sheetVer !== e.row_version || derivedDrift || layerTimeDrift) {
      if ((derivedDrift || layerTimeDrift) && sheetVer === e.row_version) derivedFixed++;
      try { await pushToSheet(e); repaired++; } catch {}
    }
  }
  await sb.from('sync_log').insert({ direction:'reconciliation', status:'success', payload:{ zone, checked, repaired, reappended, derivedFixed } });
  return NextResponse.json({ ok: true, zone, checked, repaired, reappended, derivedFixed });
}

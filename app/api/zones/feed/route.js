import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { escToRow } from '../../../../lib/sheets';
import { derivedCells } from '../../../../lib/derivedCells.mjs';
import { ZONE_SYNC_ZONES, ZONE_SLA_COL } from '../../../../lib/zoneSync.mjs';

// Feed: "which rows are missing from this zone's sheet?" - point 1 of the zone sync spec
// (tracker -> DB -> DB pushes row values into the sheet).
// Called by apps-script/zone-sync.gs on a time-driven trigger, which appends them itself with
// SpreadsheetApp (no OAuth service account, no Sheets API quota, no Vercel cron).
//
// GET  /api/zones/feed?zone=ISD&have=ID1,ID2   (have = ids already on the sheet)
// POST /api/zones/feed  { zone, have: [...] }
//
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the POST body
// (matches apps-script/zone-sync.gs). Returns rows pre-built in the 39-column sheet layout
// (escToRow, including derived AG:AI and layer times AK:AM), so row logic stays in tested JS.
// Only the Active tab is served: the zone sheets' Ops Issues tabs keep their existing sync.

export const dynamic = 'force-dynamic';

const CHUNK = 200;
const PAGE = 1000;

const authOk = (req, body, secret) => {
  if (!secret) return false;
  if (req.headers.get('authorization') === `Bearer ${secret}`) return true;
  return typeof body?.secret === 'string' && body.secret === secret;
};

const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });

// PostgREST caps at 1000 rows per response, so page through. Same pattern as lib/divisionSync.js.
async function fetchAll(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = data || [];
    out.push(...page);
    if (page.length < PAGE) break;
  }
  return out;
}

// First matching category_master row wins, exactly like withDerived(): one preload per feed call
// instead of one query per row.
async function loadZoneSlaMap(sb, zone) {
  const col = ZONE_SLA_COL[zone];
  const { data, error } = await sb.from('category_master')
    .select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg')
    .eq('side', 'requester').eq('is_active', true);
  if (error) throw new Error(`category_master: ${error.message}`);
  const slaMap = new Map();
  for (const r of data || []) {
    const n = Number(r[col]);
    const key = `${r.category}|${r.sub_category ?? ''}`;
    if (!slaMap.has(key) && Number.isFinite(n) && n > 0) slaMap.set(key, n * 24);
  }
  return slaMap;
}

async function feed(zone, have) {
  const sb = supabaseAdmin();

  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, is_active')
    .eq('zone', zone).eq('is_active', true);
  if (hubErr) return bad(`hub_master: ${hubErr.message}`, 500);
  const hubs = [...new Set((hubRows || []).map((h) => h.hub_name).filter(Boolean))];
  if (!hubs.length) {
    return NextResponse.json({ ok: true, zone, count: 0, rows: [], note: 'no active hubs in this zone' });
  }

  const haveSet = new Set((have || []).map((x) => String(x).trim()).filter(Boolean));
  const escs = [];
  for (let i = 0; i < hubs.length; i += CHUNK) {
    const slice = hubs.slice(i, i + CHUNK);
    const page = await fetchAll(() => sb.from('escalations').select('*')
      .eq('zone', zone).eq('is_archived', false).in('concern_hub', slice)
      .order('submitted_at', { ascending: true }).order('issue_id', { ascending: true }));
    escs.push(...page);
  }

  const missing = escs.filter((e) => !haveSet.has(e.issue_id));
  const rows = [];
  if (missing.length) {
    const slaMap = await loadZoneSlaMap(sb, zone);
    for (const e of missing) {
      const key = `${e.issue_category}|${e.issue_sub_category ?? ''}`;
      rows.push(escToRow({ ...e, _derived: derivedCells(e, slaMap.has(key) ? slaMap.get(key) : null) }));
    }
  }

  return NextResponse.json({
    ok: true, zone, inDb: rows.length + haveSet.size, missing: rows.length, count: rows.length, rows,
  });
}

function parse(req, body) {
  const url = new URL(req.url);
  const zone = String((body?.zone ?? url.searchParams.get('zone')) || '').trim();
  const raw = body?.have ?? url.searchParams.get('have');
  const have = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return { zone, have };
}

export async function GET(req) {
  const secret = process.env.DIVISION_SYNC_SECRET;
  if (!authOk(req, null, secret)) return bad('unauthorized', 401);
  const { zone, have } = parse(req, null);
  if (!ZONE_SYNC_ZONES.includes(zone)) return bad(`unknown zone ${zone}`);
  try { return await feed(zone, have); } catch (e) { return bad(String(e.message || e), 500); }
}

export async function POST(req) {
  const secret = process.env.DIVISION_SYNC_SECRET;
  let body = null;
  try { body = await req.json(); } catch { return bad('invalid json'); }
  if (!authOk(req, body, secret)) return bad('unauthorized', 401);
  const { zone, have } = parse(req, body);
  if (!ZONE_SYNC_ZONES.includes(zone)) return bad(`unknown zone ${zone}`);
  try { return await feed(zone, have); } catch (e) { return bad(String(e.message || e), 500); }
}

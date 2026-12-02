import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import {
  DIVISIONS, hubsForDivision, activeCells, opsProjectionCells,
} from '../../../../lib/divisionRows.mjs';

// Read-only feed: "which rows are missing from this division's sheet?"
// Called by apps-script/division-sync.gs on a time-driven trigger, which then appends them itself with
// SpreadsheetApp (no OAuth service account, no Sheets API quota, no Vercel cron).
//
// GET  /api/divisions/feed?division=Sylhet&tab=active&have=ID1,ID2   (have = ids already on the sheet)
// POST /api/divisions/feed  { division, tab, have: [...] }
//
// Auth: Authorization: Bearer $CRON_SECRET, or { secret } in the POST body (matches apps-script/Code.gs).
// Writes nothing. Returns rows pre-built in the sheet layout, so the row logic stays in tested JS.

export const dynamic = 'force-dynamic';

const CHUNK = 200;
const PAGE = 1000;

const authOk = (req, body, secret) => {
  if (!secret) return false;
  if (req.headers.get('authorization') === `Bearer ${secret}`) return true;
  return typeof body?.secret === 'string' && body.secret === secret;
};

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

const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });

async function feed(division, tab, have) {
  const sb = supabaseAdmin();

  const { data: hubRows, error: hubErr } = await sb.from('hub_master')
    .select('hub_name, zone, division, is_active')
    .eq('zone', 'OSD').eq('is_active', true).eq('division', division);
  if (hubErr) return bad(`hub_master: ${hubErr.message}`, 500);

  const hubs = [...hubsForDivision(hubRows, division)];
  if (!hubs.length) {
    return NextResponse.json({ ok: true, division, tab, count: 0, rows: [], note: 'no active OSD hubs in this division' });
  }

  const haveSet = new Set((have || []).map((x) => String(x).trim()).filter(Boolean));
  const nowIso = new Date().toISOString();
  const rows = [];

  if (tab === 'active') {
    const escs = [];
    for (let i = 0; i < hubs.length; i += CHUNK) {
      const slice = hubs.slice(i, i + CHUNK);
      const page = await fetchAll(() => sb.from('escalations').select('*')
        .eq('zone', 'OSD').eq('is_archived', false).in('concern_hub', slice)
        .order('submitted_at', { ascending: true }).order('issue_id', { ascending: true }));
      escs.push(...page);
    }
    for (const e of escs) {
      if (!haveSet.has(e.issue_id)) rows.push(activeCells(e, division, nowIso));
    }
  } else {
    const ops = [];
    for (let i = 0; i < hubs.length; i += CHUNK) {
      const slice = hubs.slice(i, i + CHUNK);
      const page = await fetchAll(() => sb.from('ops_issues').select('*')
        .in('hub_name', slice).order('issue_id', { ascending: true }));
      ops.push(...page);
    }
    for (const o of ops) {
      // A:P: M is Team Lead Feedback; N:P are static DB-calculated values.
      if (!haveSet.has(o.issue_id)) rows.push(opsProjectionCells(o, nowIso));
    }
  }

  return NextResponse.json({
    ok: true, division, tab, inDb: rows.length + haveSet.size, missing: rows.length, count: rows.length, rows,
  });
}

function parse(req, body) {
  const url = new URL(req.url);
  const division = String((body?.division ?? url.searchParams.get('division')) || '').trim();
  const tab = String((body?.tab ?? url.searchParams.get('tab')) || 'active').trim().toLowerCase();
  const raw = body?.have ?? url.searchParams.get('have');
  const have = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return { division, tab, have };
}

export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!authOk(req, null, secret)) return bad('unauthorized', 401);
  const { division, tab, have } = parse(req, null);
  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  if (!['active', 'ops'].includes(tab)) return bad('tab must be active or ops');
  try { return await feed(division, tab, have); } catch (e) { return bad(String(e.message || e), 500); }
}

export async function POST(req) {
  const secret = process.env.CRON_SECRET;
  let body = null;
  try { body = await req.json(); } catch { return bad('invalid json'); }
  if (!authOk(req, body, secret)) return bad('unauthorized', 401);
  const { division, tab, have } = parse(req, body);
  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  if (!['active', 'ops'].includes(tab)) return bad('tab must be active or ops');
  try { return await feed(division, tab, have); } catch (e) { return bad(String(e.message || e), 500); }
}

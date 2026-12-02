import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { DIVISIONS, divisionSheetId } from '../../../../lib/divisionRows.mjs';
import { mirrorDivisionResponseTimes } from '../../../../lib/divisionResponseTimeMirror.mjs';

// Authoritative Active!AK:AM mirror. Runs independently of each spreadsheet's
// bound Apps Script version, so an old bound script cannot leave the sheets stale.
// Vercel Cron authenticates with CRON_SECRET; manual runs may use DIVISION_SYNC_SECRET.
// GET ?division=Sylhet&dry=1 previews one division without writing.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req) {
  const authorization = req.headers.get('authorization');
  const secrets = [process.env.CRON_SECRET, process.env.DIVISION_SYNC_SECRET].filter(Boolean);
  if (!secrets.some((secret) => authorization === `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const url = new URL(req.url);
  const requested = String(url.searchParams.get('division') || '').trim();
  if (requested && !DIVISIONS.includes(requested)) {
    return NextResponse.json({ error: `unknown division ${requested}` }, { status: 400 });
  }
  const dryRun = url.searchParams.get('dry') === '1';
  const list = requested ? [requested] : DIVISIONS;
  const sb = supabaseAdmin();
  const sheets = sheetsClient();
  const results = [];
  for (const division of list) {
    try {
      results.push(await withRetry(() => mirrorDivisionResponseTimes(sb, sheets, {
        division, spreadsheetId: divisionSheetId(division), dryRun,
      })));
    } catch (error) {
      results.push({ division, dryRun, error: String(error?.message || error) });
    }
  }
  const ok = results.every((result) => !result.error && !result.failed);
  return NextResponse.json({ ok, dryRun, results }, { status: ok ? 200 : 500 });
}

export const POST = GET;

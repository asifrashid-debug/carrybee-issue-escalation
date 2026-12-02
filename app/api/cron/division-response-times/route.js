import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { DIVISIONS, divisionSheetId } from '../../../../lib/divisionRows.mjs';
import { mirrorDivisionResponseTimes } from '../../../../lib/divisionResponseTimeMirror.mjs';
import { mirrorDivisionResponseWithin } from '../../../../lib/divisionResponseWithinMirror.mjs';

// Authoritative Active!AK:AM and Active!U mirrors. Runs independently of each
// spreadsheet's bound Apps Script version, so an old bound script cannot leave
// the sheets stale. U is calculated by the DB RPC get_escalation_response_within.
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
  const nowIso = new Date().toISOString();
  const results = [];
  for (const division of list) {
    const spreadsheetId = divisionSheetId(division);
    const [times, within] = await Promise.allSettled([
      withRetry(() => mirrorDivisionResponseTimes(sb, sheets, { division, spreadsheetId, dryRun })),
      withRetry(() => mirrorDivisionResponseWithin(sb, sheets, { division, spreadsheetId, dryRun, nowIso })),
    ]);
    results.push({
      division,
      dryRun,
      response_times: times.status === 'fulfilled' ? times.value : { error: String(times.reason?.message || times.reason) },
      response_within: within.status === 'fulfilled' ? within.value : { error: String(within.reason?.message || within.reason) },
    });
  }
  const ok = results.every((result) => ['response_times', 'response_within'].every((key) => {
    const item = result[key];
    return item && !item.error && !item.failed;
  }));
  return NextResponse.json({ ok, dryRun, results }, { status: ok ? 200 : 500 });
}

export const POST = GET;

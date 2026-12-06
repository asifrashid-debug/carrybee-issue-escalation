import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';
import { sheetsClient, withRetry } from '../../../../lib/divisionSync';
import { ZONE_SYNC_ZONES, zoneSheetId } from '../../../../lib/zoneSync.mjs';
import { mirrorDivisionResponseTimes } from '../../../../lib/divisionResponseTimeMirror.mjs';
import { mirrorDivisionResponseWithin } from '../../../../lib/divisionResponseWithinMirror.mjs';

// Authoritative Active!AK:AM and Active!U mirrors for the zone sheets (ISD/CTG) - points 4 and 5
// of the zone sync spec. Runs independently of each spreadsheet's bound Apps Script version, so an
// old bound script cannot leave the sheets stale. U is calculated by the DB RPC
// get_escalation_response_within; AK:AM come straight from escalations.layerN_response_time.
// (A zone sheet's legacy U formula is replaced by the DB value on the first run - by design.)
// Vercel Cron authenticates with CRON_SECRET; manual runs may use DIVISION_SYNC_SECRET.
// GET ?zone=ISD&dry=1 previews one zone without writing.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const RUN_KEY = 'cron:zone-response-times:last';

async function recordRun(sb, value) {
  if (!sb) return;
  const { error } = await sb.from('app_config').upsert(
    { key: RUN_KEY, value, description: 'Last Vercel Schedule zone response time/Response Within mirror invocation' },
    { onConflict: 'key' },
  );
  if (error) console.error('zone response mirror heartbeat failed:', error.message);
}

export async function GET(req) {
  const authorization = req.headers.get('authorization');
  const secrets = [process.env.CRON_SECRET, process.env.DIVISION_SYNC_SECRET].filter(Boolean);
  const authorized = secrets.some((secret) => authorization === `Bearer ${secret}`);
  const schedule = req.headers.get('x-vercel-cron-schedule');
  const startedAt = new Date().toISOString();
  let sb = null;
  if (schedule) {
    try { sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS }); } catch (e) { console.error('zone response mirror init failed:', e?.message || e); }
    await recordRun(sb, { started_at: startedAt, schedule, status: authorized ? 'started' : 'unauthorized' });
  }
  if (!authorized) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const url = new URL(req.url);
  const requested = String(url.searchParams.get('zone') || '').trim();
  if (requested && !ZONE_SYNC_ZONES.includes(requested)) {
    return NextResponse.json({ error: `unknown zone ${requested}` }, { status: 400 });
  }
  const dryRun = url.searchParams.get('dry') === '1';
  const list = requested ? [requested] : ZONE_SYNC_ZONES;
  if (!sb) sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
  const sheets = sheetsClient(BACKGROUND_API_TIMEOUT_MS);
  const nowIso = new Date().toISOString();
  const results = [];
  for (const zone of list) {
    const spreadsheetId = zoneSheetId(zone);
    // The mirrors take their sheet-scoped identity through `division`; for zone sheets that value
    // is the zone name (only used for messages and summaries - row selection is by Issue ID).
    const [times, within] = await Promise.allSettled([
      withRetry(() => mirrorDivisionResponseTimes(sb, sheets, { division: zone, spreadsheetId, dryRun })),
      withRetry(() => mirrorDivisionResponseWithin(sb, sheets, { division: zone, spreadsheetId, dryRun, nowIso })),
    ]);
    results.push({
      zone,
      dryRun,
      response_times: times.status === 'fulfilled' ? times.value : { error: String(times.reason?.message || times.reason) },
      response_within: within.status === 'fulfilled' ? within.value : { error: String(within.reason?.message || within.reason) },
    });
  }
  const ok = results.every((result) => ['response_times', 'response_within'].every((key) => {
    const item = result[key];
    return item && !item.error && !item.failed;
  }));
  if (schedule) {
    await recordRun(sb, {
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      schedule,
      status: ok ? 'done' : 'error',
      dryRun,
      results,
    });
  }
  return NextResponse.json({ ok, dryRun, results }, { status: ok ? 200 : 500 });
}

export const POST = GET;

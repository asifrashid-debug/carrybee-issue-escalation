import { NextResponse } from 'next/server';
import { refreshKamFunnel } from '../../../../lib/kamFunnelRefresh.mjs';
import { readSheetTab } from '../../../../lib/sheets';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const RUN_KEY = 'cron:kam-funnel-refresh:last';

async function recordRun(sb, value) {
  if (!sb) return;
  const { error } = await sb.from('app_config').upsert(
    { key: RUN_KEY, value, description: 'Last daily (10:00 AM Dhaka) KAM funnel -> business_master refresh' },
    { onConflict: 'key' },
  );
  if (error) console.error('kam funnel refresh heartbeat failed:', error.message);
}

// Daily KAM funnel refresh at 10:00 AM Dhaka (04:00 UTC; lib/kamFunnelRefresh.mjs). Vercel Cron sends Authorization: Bearer $CRON_SECRET.
// ?dry=1 reports the plan without writing. Every scheduled run records a heartbeat in app_config.
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const dryRun = new URL(req.url).searchParams.get('dry') === '1';
  const startedAt = new Date().toISOString();
  let sb = null;
  try {
    sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const result = await refreshKamFunnel({ sb, readTab: readSheetTab, dryRun });
    if (!dryRun) await recordRun(sb, { started_at: startedAt, finished_at: new Date().toISOString(), ...result, sample: undefined });
    // 'blocked' needs an admin, so it is reported as a non-200 that shows up in the cron log.
    return NextResponse.json(result, { status: result.status === 'blocked' ? 409 : 200 });
  } catch (e) {
    const error = String(e?.message || e);
    if (!dryRun) await recordRun(sb, { started_at: startedAt, finished_at: new Date().toISOString(), status: 'error', error, upload_id: e?.uploadId ?? null });
    return NextResponse.json({ status: 'error', error }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';
import { writeSheetJob } from '../../../../lib/sheetJobs';
import { drainQueuedSheets } from '../../../../lib/sheetQueueCron.mjs';

// Vercel Cron sends Authorization: Bearer $CRON_SECRET. This is the reliable
// DB -> sheet worker for the OSD master (and the other hub/route sheets).
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const RUN_KEY = 'cron:drain-sheet-queue:last';

async function recordRun(sb, value) {
  if (!sb) return;
  const { error } = await sb.from('app_config').upsert(
    { key: RUN_KEY, value, description: 'Last Vercel Cron sheet-queue drain invocation' },
    { onConflict: 'key' },
  );
  if (error) console.error('sheet queue cron heartbeat failed:', error.message);
}

export async function GET(req) {
  const startedAt = new Date().toISOString();
  const schedule = req.headers.get('x-vercel-cron-schedule');
  const secret = process.env.CRON_SECRET;
  const authorized = Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`;

  // Only scheduled requests write a heartbeat, so random unauthenticated hits cannot
  // overwrite it. The heartbeat makes a rejected or failed cron visible in Supabase.
  let sb = null;
  if (authorized || schedule) {
    try { sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS }); } catch (err) { console.error('sheet queue cron init failed:', err?.message || err); }
  }
  if (schedule) {
    await recordRun(sb, {
      started_at: startedAt,
      schedule,
      status: authorized ? 'started' : 'unauthorized',
    });
  }
  if (!authorized) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    if (!sb) sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const totals = await drainQueuedSheets({
      sb,
      writeJob: (job) => writeSheetJob(sb, job, { timeoutMs: BACKGROUND_API_TIMEOUT_MS }),
      holder: `cron:${crypto.randomUUID()}`,
      prioritySheetIds: [process.env.SHEET_OSD, process.env.SHEET_ISD, process.env.SHEET_CTG],
    });
    const finishedAt = new Date().toISOString();
    if (schedule) await recordRun(sb, { started_at: startedAt, finished_at: finishedAt, schedule, status: 'done', totals });
    return NextResponse.json({ ok: totals.errors.length === 0, started_at: startedAt, finished_at: finishedAt, ...totals });
  } catch (err) {
    const finishedAt = new Date().toISOString();
    if (schedule) await recordRun(sb, { started_at: startedAt, finished_at: finishedAt, schedule, status: 'error', error: String(err?.message || err) });
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

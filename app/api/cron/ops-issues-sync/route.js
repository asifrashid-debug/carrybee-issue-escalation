import { NextResponse } from 'next/server';
import { runOpsIssueSync } from '../../../../lib/opsIssueSync';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const RUN_KEY = 'cron:ops-issues-sync:last';

async function recordRun(sb, value) {
  if (!sb) return;
  const { error } = await sb.from('app_config').upsert(
    { key: RUN_KEY, value, description: 'Last Vercel Schedule Ops Issues sync invocation' },
    { onConflict: 'key' },
  );
  if (error) console.error('ops issues sync heartbeat failed:', error.message);
}

// Ops Issues sync job. Vercel Schedule sends Authorization: Bearer $CRON_SECRET.
// ?dry=1 reports without writing. Scheduled invocations record an operational heartbeat.
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  const authorized = Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`;
  const schedule = req.headers.get('x-vercel-cron-schedule');
  const startedAt = new Date().toISOString();
  let sb = null;
  if (authorized || schedule) {
    try { sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS }); } catch (e) { console.error('ops issues sync init failed:', e?.message || e); }
  }
  if (schedule) {
    await recordRun(sb, { started_at: startedAt, schedule, status: authorized ? 'started' : 'unauthorized' });
  }
  if (!authorized) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const dryRun = new URL(req.url).searchParams.get('dry') === '1';
  try {
    if (!sb) sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const report = await runOpsIssueSync({ dryRun, timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const finishedAt = new Date().toISOString();
    if (schedule) {
      await recordRun(sb, {
        started_at: startedAt,
        finished_at: finishedAt,
        schedule,
        status: report.errors.length ? 'error' : 'done',
        totals: {
          sources: Object.keys(report.zones).length,
          raised: Object.values(report.zones).reduce((n, z) => n + (z.raised || 0), 0),
          adopted: Object.values(report.zones).reduce((n, z) => n + (z.adopted || 0), 0),
          upserted: Object.values(report.zones).reduce((n, z) => n + (z.upserted || 0), 0),
          kamFilled: Object.values(report.zones).reduce((n, z) => n + (z.kamFilled || 0), 0),
          osdMirror: report.osdMirror || null,
        },
        errors: report.errors,
      });
    }
    return NextResponse.json(report, { status: report.errors.length ? 207 : 200 });
  } catch (e) {
    const finishedAt = new Date().toISOString();
    if (schedule) await recordRun(sb, { started_at: startedAt, finished_at: finishedAt, schedule, status: 'error', error: String(e?.message || e) });
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

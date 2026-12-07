import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';
import { inventorySheetIds, sweepSpreadsheet } from '../../../../lib/sheetSweep.mjs';

// One-off blank/archived row sweep across every Active tab (hub, division, IR, Central Sort,
// TNL). It deletes rows that are fully blank (the old archive path cleared values in place) and
// rows whose Issue ID is archived in the DB (division sheets were never archived before).
//
// Runs from Vercel Cron but only does work while app_config `sweep-sheet-rows:armed` is true;
// I arm it from Supabase after deploy, the first fire sweeps, then it disarms itself (or after
// MAX_ATTEMPTS fires, so a persistent per-sheet error cannot loop forever). The pass is
// idempotent, so a timeout mid-sweep simply resumes on the next fire.
// Auth: CRON_SECRET (Vercel) or DIVISION_SYNC_SECRET (manual).
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const RUN_KEY = 'cron:sweep-sheet-rows:last';
const ARM_KEY = 'sweep-sheet-rows:armed';
const MAX_ATTEMPTS = 5;

async function upsertConfig(sb, key, value, description) {
  if (!sb) return null;
  const { error } = await sb.from('app_config').upsert({ key, value, description }, { onConflict: 'key' });
  if (error) {
    console.error(`sweep config upsert (${key}) failed:`, error.message);
    return null;
  }
  return value;
}

export async function GET(req) {
  const authorization = req.headers.get('authorization');
  const secrets = [process.env.CRON_SECRET, process.env.DIVISION_SYNC_SECRET].filter(Boolean);
  const authorized = secrets.some((secret) => authorization === `Bearer ${secret}`);
  if (!authorized) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const schedule = req.headers.get('x-vercel-cron-schedule');
  const url = new URL(req.url);
  const dryRun = url.searchParams.get('dry') === '1';
  const startedAt = new Date().toISOString();
  const sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });

  const { data: armRow, error: armError } = await sb.from('app_config')
    .select('value').eq('key', ARM_KEY).maybeSingle();
  if (armError) return NextResponse.json({ error: `arm check failed: ${armError.message}` }, { status: 500 });
  const armed = armRow?.value?.armed === true;
  if (!armed && !dryRun) {
    // Not armed: stay silent so a finished run's report in RUN_KEY is not overwritten.
    return NextResponse.json({ ok: true, skipped: 'not_armed' });
  }

  // Never sweep while the drain queue has work: a concurrent row deletion would shift the
  // row numbers the queued jobs were classified against.
  const { data: busy, error: busyError } = await sb.from('sync_log')
    .select('id').in('status', ['queued', 'processing'])
    .not('spreadsheet_id', 'is', null).limit(1);
  if (busyError) return NextResponse.json({ error: `queue check failed: ${busyError.message}` }, { status: 500 });
  if (busy?.length) {
    return NextResponse.json({ ok: true, skipped: 'queue_busy', armed });
  }

  await upsertConfig(sb, RUN_KEY, { started_at: startedAt, schedule, status: 'sweeping' },
    'Last Vercel Cron sheet row sweep invocation');

  // Supabase's PostgREST hard-caps any single response at db-max-rows (1000 by default) and
  // silently clamps a client .limit(n) down to that ceiling — a single select can never see
  // the whole archived set. Page through it with range() + a stable order instead; the cap
  // applies to rows per request, not to the offset, so pages of 1000 walk past it.
  const archivedIds = new Set();
  const PAGE_SIZE = 1000;
  const MAX_PAGES = 100;
  let archivedError = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const { data, error } = await sb.from('escalations')
      .select('issue_id').eq('is_archived', true)
      .order('issue_id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) { archivedError = error; break; }
    for (const row of data || []) archivedIds.add(row.issue_id);
    if (!data || data.length < PAGE_SIZE) break;
  }
  if (archivedError) {
    const payload = { started_at: startedAt, finished_at: new Date().toISOString(), status: 'error', error: archivedError.message };
    await upsertConfig(sb, RUN_KEY, payload, 'Last Vercel Cron sheet row sweep invocation');
    return NextResponse.json({ ok: false, ...payload }, { status: 500 });
  }

  const inventory = inventorySheetIds();
  const sheets = [];
  for (const entry of inventory) {
    try {
      sheets.push(await sweepSpreadsheet({
        ...entry,
        archivedIds,
        dryRun,
        timeoutMs: BACKGROUND_API_TIMEOUT_MS,
      }));
    } catch (err) {
      sheets.push({
        label: entry.label,
        spreadsheetId: entry.spreadsheetId,
        errors: [String(err?.message || err)],
      });
    }
  }

  const attempts = (armRow?.value?.attempts || 0) + 1;
  const sheetsWithErrors = sheets.filter((sheet) => sheet.errors?.length);
  // Clean run: disarm. Persistent errors: keep retrying until MAX_ATTEMPTS, then stop anyway.
  const disarmed = !dryRun && (sheetsWithErrors.length === 0 || attempts >= MAX_ATTEMPTS);
  if (!dryRun) {
    await upsertConfig(sb, ARM_KEY, { armed: !disarmed, attempts },
      'Arm flag for the one-off sheet row sweep (set from Supabase after deploy)');
  }
  const payload = {
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    schedule,
    status: sheetsWithErrors.length ? 'error' : 'done',
    dryRun,
    attempts,
    disarmed,
    archived_ids: archivedIds.size,
    sheets,
  };
  await upsertConfig(sb, RUN_KEY, payload, 'Last Vercel Cron sheet row sweep invocation');
  const ok = sheetsWithErrors.length === 0;
  return NextResponse.json({ ok, ...payload }, { status: ok ? 200 : 500 });
}

export const POST = GET;

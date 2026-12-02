import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { writeSheetJob } from '../../../../lib/sheetJobs';
import { drainQueuedSheets } from '../../../../lib/sheetQueueCron.mjs';

// Vercel Cron sends Authorization: Bearer $CRON_SECRET. This is the reliable
// DB -> sheet worker for the OSD master (and the other hub/route sheets).
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const startedAt = new Date().toISOString();
    const sb = supabaseAdmin();
    const totals = await drainQueuedSheets({
      sb,
      writeJob: (job) => writeSheetJob(sb, job),
      holder: `cron:${crypto.randomUUID()}`,
      prioritySheetIds: [process.env.SHEET_OSD, process.env.SHEET_ISD, process.env.SHEET_CTG],
    });
    return NextResponse.json({ ok: totals.errors.length === 0, started_at: startedAt, ...totals });
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

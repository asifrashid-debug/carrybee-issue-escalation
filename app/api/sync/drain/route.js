import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser } from '../../../../lib/session';
import { sheetIdForZone } from '../../../../lib/sheets';
import { irSheetId } from '../../../../lib/irSheet';
import { sortTnlSheetId } from '../../../../lib/sortTnlRoutes.mjs';
import { drainSheetQueue } from '../../../../lib/sheetQueue.mjs';
import { writeSheetJob } from '../../../../lib/sheetJobs';

export const dynamic = 'force-dynamic';

// Writes the queued sheet jobs for one zone's submit: the zone hub sheet, the IR sheet, and the Central Sort and TNL sheets.
// One writer per sheet (lease), each sheet drained in turn. The escalation form calls this after a submit.
// Safe to call when nothing is queued.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const body = await req.json().catch(() => ({}));
  const zone = String(body.zone || '').toUpperCase();
  const hub = sheetIdForZone(zone);
  if (!hub) return NextResponse.json({ error: 'Zone must be ISD, OSD or CTG.' }, { status: 400 });
  const sheetIds = [...new Set([hub, irSheetId(), sortTnlSheetId('central_sort'), sortTnlSheetId('tnl')].filter(Boolean))];
  const sb = supabaseAdmin();
  const totals = { zone, busy: false, more: false, done: 0, failed: 0 };
  for (const spreadsheetId of sheetIds) {
    const r = await drainSheetQueue({ sb, spreadsheetId, holder: crypto.randomUUID(), writeJob: (job) => writeSheetJob(sb, job) });
    totals.busy = totals.busy || r.busy;
    totals.more = totals.more || r.more;
    totals.done += r.done;
    totals.failed += r.failed;
  }
  return NextResponse.json(totals);
}

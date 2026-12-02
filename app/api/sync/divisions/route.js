import { NextResponse } from 'next/server';
import { syncDivision } from '../../../../lib/divisionSync';
import { pullDivision } from '../../../../lib/divisionPull';
import { DIVISIONS } from '../../../../lib/divisionRows.mjs';
import { BACKGROUND_API_TIMEOUT_MS } from '../../../../lib/fetchTimeout.mjs';

// Division sheets <-> DB, every 5 minutes (cron line in docs/division-sync.md; not added to vercel.json here).
// Each division: pull (sheet responses -> DB), then push (new DB issues -> sheet).
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET (the division Apps Script secret).
// Query: ?dry=1 writes nothing. ?division=Sylhet runs one division. ?mode=pull or ?mode=push runs one direction (default both).
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function handle(req) {
  const secret = process.env.DIVISION_SYNC_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const url = new URL(req.url);
  const dryRun = url.searchParams.get('dry') === '1';
  const only = url.searchParams.get('division');
  const mode = url.searchParams.get('mode') || 'both';
  if (!['both', 'pull', 'push'].includes(mode)) {
    return NextResponse.json({ error: 'mode must be both, pull or push' }, { status: 400 });
  }
  const list = only ? DIVISIONS.filter((d) => d.toLowerCase() === only.toLowerCase()) : DIVISIONS;
  if (only && !list.length) {
    return NextResponse.json({ error: `unknown division ${only}` }, { status: 400 });
  }
  const results = [];
  for (const division of list) {
    const r = { division };
    if (mode !== 'push') {
      try { r.pull = await pullDivision(division, { dryRun, timeoutMs: BACKGROUND_API_TIMEOUT_MS }); } catch (e) { r.pull = { error: e.message }; }
    }
    if (mode !== 'pull') {
      try { r.push = await syncDivision(division, { dryRun, timeoutMs: BACKGROUND_API_TIMEOUT_MS }); } catch (e) { r.push = { error: e.message }; }
    }
    results.push(r);
  }
  const ok = results.every((r) => !r.pull?.error && !r.push?.error);
  return NextResponse.json({ ok, dryRun, mode, results });
}

export const GET = handle;
export const POST = handle;

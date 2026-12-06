import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { ZONE_SYNC_ZONES } from '../../../../lib/zoneSync.mjs';
import { loadRefreshPlan } from '../../../../lib/divisionRefresh.mjs';

// DB -> zone sheet, existing rows: which blank editable cells can be filled from the DB, plus the
// derived write plan (points 3, 4 and 5 support). Read-only: writes nothing. The zone sheet's
// Apps Script (apps-script/zone-sync.gs) writes the returned cells:
//   - updates: blank Q/R/S/T/V/W/AA/AB/AC fills + the AD/AE stamp (sheet values are never
//     overwritten here - the sheet owns the response columns, so zone mode reports differences
//     instead of planning OSD-style layer overwrites),
//   - derived: Y (only where blank), AG:AI recalculated in the DB, AK:AM layer times,
//   - differs: non-blank differences kept on the sheet and reported.
//
// POST /api/zones/refresh
// Body: { secret, zone: 'ISD'|'CTG', rows: [{ row, values: [32 cells A:AF] }] }
// Response: { ok, zone, stamp, updates, differs, derived, skipped, skipped_rows }
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the body.

export const dynamic = 'force-dynamic';

const MAX_ROWS = 2000;
const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });
const authOk = (req, body, secret) => {
  if (!secret) return false;
  if (req.headers.get('authorization') === `Bearer ${secret}`) return true;
  return typeof body?.secret === 'string' && body.secret === secret;
};

export async function POST(req) {
  const expected = process.env.DIVISION_SYNC_SECRET;
  if (!expected) return bad('DIVISION_SYNC_SECRET is not set on the server', 500);

  let body;
  try { body = await req.json(); } catch { return bad('Body must be JSON'); }
  if (!authOk(req, body, expected)) return bad('Bad secret', 401);

  const { zone } = body || {};
  if (!ZONE_SYNC_ZONES.includes(zone)) return bad(`zone must be one of ${ZONE_SYNC_ZONES.join(', ')}`);
  const rows = Array.isArray(body?.rows) ? body.rows : null;
  if (!rows || rows.length > MAX_ROWS) return bad(`rows must be an array of up to ${MAX_ROWS} entries`);

  const clean = [];
  for (const r of rows) {
    const row = Number(r?.row);
    if (!Number.isInteger(row) || row < 2 || !Array.isArray(r?.values) || r.values.length < 32) {
      return bad('each row needs row (2 or more) and values (A:AF, 32 cells)');
    }
    clean.push({ row, values: r.values });
  }

  try {
    const out = await loadRefreshPlan(supabaseAdmin(), { zone, rows: clean });
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    return bad(String(e?.message || e), 500);
  }
}

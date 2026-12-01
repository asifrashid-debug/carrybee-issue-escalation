import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { DIVISIONS, divisionSheetId } from '../../../../../lib/divisionRows.mjs';
import { recordDivisionRefreshReceipts } from '../../../../../lib/divisionRefreshCommit.mjs';

// Records OSD -> division Layer 1/2/3 overwrites after Apps Script has written them.
// This endpoint never changes escalations; it only audits the sheet write.
//
// POST /api/divisions/refresh/commit
// Body: { division, receipts: [{ issue_id, row, field, old_value, new_value, row_version }] }
// Auth: Authorization: Bearer $DIVISION_SYNC_SECRET, or { secret } in the body.

export const dynamic = 'force-dynamic';

const MAX_RECEIPTS = 2000;
const LAYER_FIELDS = new Set(['layer1_response', 'layer2_response', 'layer3_response']);
const bad = (msg, status = 400) => NextResponse.json({ error: msg }, { status });
const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());
const authOk = (req, body, secret) => {
  if (!secret) return false;
  if (req.headers.get('authorization') === `Bearer ${secret}`) return true;
  return typeof body?.secret === 'string' && body.secret === secret;
};

export async function POST(req) {
  const expected = process.env.DIVISION_SYNC_SECRET;
  if (!expected) return bad('DIVISION_SYNC_SECRET is not set on the server', 500);

  let body;
  try { body = await req.json(); } catch { return bad('invalid json'); }
  if (!authOk(req, body, expected)) return bad('unauthorized', 401);

  const division = String(body?.division || '').trim();
  if (!DIVISIONS.includes(division)) return bad(`unknown division ${division}`);
  const receipts = Array.isArray(body?.receipts) ? body.receipts : null;
  if (!receipts || receipts.length > MAX_RECEIPTS) return bad(`receipts must be an array of up to ${MAX_RECEIPTS} entries`);

  const clean = [];
  for (const r of receipts) {
    const issueId = txt(r?.issue_id);
    const field = txt(r?.field);
    const row = Number(r?.row);
    const rowVersion = Number(r?.row_version);
    if (!issueId || !LAYER_FIELDS.has(field) || !Number.isInteger(row) || row < 2 ||
        !Number.isFinite(rowVersion) || !txt(r?.new_value)) {
      return bad('each receipt needs issue_id, row, layer field, new_value and row_version');
    }
    clean.push({
      issue_id: issueId, row, field,
      old_value: txt(r?.old_value), new_value: txt(r?.new_value), row_version: rowVersion,
    });
  }

  const sid = divisionSheetId(division);
  if (!sid) return bad(`sheet for ${division} is not configured`, 500);

  try {
    const out = await recordDivisionRefreshReceipts(supabaseAdmin(), { division, sid, receipts: clean });
    return NextResponse.json({ ok: true, division, recorded: out.recorded.length, skipped: out.skipped });
  } catch (e) {
    return bad(String(e?.message || e), 500);
  }
}

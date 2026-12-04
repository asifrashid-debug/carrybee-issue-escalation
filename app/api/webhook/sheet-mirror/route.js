import { NextResponse } from 'next/server';
import { supabaseOsdAdmin } from '../../../../lib/supabaseOsd';
import { BACKGROUND_API_TIMEOUT_MS } from '../../../../lib/fetchTimeout.mjs';
import { mapOperationalRow } from '../../../../lib/osdSheetMapping.mjs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SPREADSHEET_ID = '10gHOAFJYA8jL7ykbhYUiBu-YsixOnmzJ3v5UbwNpK7g';
const TABLE = 'google_sheet_rows';
const MAX_ROWS = 200;
const MAX_COLUMNS = 100;
const MAX_CELL_CHARS = 20000;

function json(body, status = 200) {
  return NextResponse.json(body, { status });
}

function validCell(value) {
  return value == null || ['string', 'number', 'boolean'].includes(typeof value);
}

export async function POST(req) {
  const secret = process.env.SHEET_MIRROR_SECRET;
  if (!secret) return json({ error: 'SHEET_MIRROR_SECRET is not configured' }, 503);
  if (req.headers.get('x-sheet-mirror-secret') !== secret) return json({ error: 'Unauthorized' }, 401);

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }

  if (body?.spreadsheet_id !== SPREADSHEET_ID) return json({ error: 'Spreadsheet is not allowed' }, 403);
  const sheetId = Number(body.sheet_id);
  const sheetTitle = String(body.sheet_title || '').trim();
  if (!Number.isInteger(sheetId) || sheetId < 0 || !sheetTitle || sheetTitle.length > 200) {
    return json({ error: 'Invalid sheet_id or sheet_title' }, 400);
  }

  let sb;
  try { sb = supabaseOsdAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS }); }
  catch (error) { return json({ error: error.message }, 503); }

  const operationalTable = sheetTitle === 'Active' ? 'osd_escalations'
    : sheetTitle === 'Ops Issues' ? 'osd_ops_issues' : null;
  if (body.mode === 'begin_snapshot') {
    // A small clock-skew cushion avoids incorrectly treating rows as stale during a snapshot.
    return json({ started_at: new Date(Date.now() - 5000).toISOString() });
  }

  if (body.mode === 'finalize_snapshot') {
    const startedAt = Date.parse(body.started_at || '');
    if (!Number.isFinite(startedAt)) return json({ error: 'Invalid started_at' }, 400);
    const { error } = await sb.from(TABLE)
      .update({ is_deleted: true })
      .eq('spreadsheet_id', SPREADSHEET_ID)
      .eq('sheet_id', sheetId)
      .lt('last_synced_at', new Date(startedAt).toISOString());
    if (error) return json({ error: error.message }, 500);
    if (operationalTable) {
      const { error: operationalError } = await sb.from(operationalTable).update({ is_deleted: true })
        .eq('source_spreadsheet_id', SPREADSHEET_ID)
        .eq('source_sheet_id', sheetId)
        .lt('last_received_at', new Date(startedAt).toISOString());
      if (operationalError) return json({ error: operationalError.message }, 500);
    }
    return json({ ok: true, mode: 'finalize_snapshot' });
  }

  if (body.mode === 'delete_row') {
    const rowNumber = Number(body.row_number);
    if (!Number.isInteger(rowNumber) || rowNumber < 1) return json({ error: 'Invalid row_number' }, 400);
    const now = new Date().toISOString();
    const { error } = await sb.from(TABLE).update({ is_deleted: true, last_synced_at: now })
      .eq('spreadsheet_id', SPREADSHEET_ID).eq('sheet_id', sheetId).eq('row_number', rowNumber);
    if (error) return json({ error: error.message }, 500);
    if (operationalTable) {
      const { error: operationalError } = await sb.from(operationalTable)
        .update({ is_deleted: true, last_received_at: now })
        .eq('source_spreadsheet_id', SPREADSHEET_ID)
        .eq('source_sheet_id', sheetId)
        .eq('source_row_number', rowNumber);
      if (operationalError) return json({ error: operationalError.message }, 500);
    }
    return json({ ok: true, mode: 'delete_row' });
  }

  if (body.mode !== 'upsert' || !Array.isArray(body.rows) || body.rows.length > MAX_ROWS) {
    return json({ error: `mode must be upsert, with at most ${MAX_ROWS} rows` }, 400);
  }

  const headers = Array.isArray(body.headers) ? body.headers : [];
  if (headers.length > MAX_COLUMNS || headers.some((v) => typeof v !== 'string' || v.length > MAX_CELL_CHARS)) {
    return json({ error: 'Invalid headers' }, 400);
  }

  const now = new Date().toISOString();
  const rows = [];
  for (const input of body.rows) {
    const rowNumber = Number(input?.row_number);
    const values = input?.values;
    if (!Number.isInteger(rowNumber) || rowNumber < 1 || !Array.isArray(values) || values.length > MAX_COLUMNS) {
      return json({ error: 'Invalid row; expected positive row_number and a values array' }, 400);
    }
    if (values.some((v) => !validCell(v) || (typeof v === 'string' && v.length > MAX_CELL_CHARS))) {
      return json({ error: `Invalid value in row ${rowNumber}` }, 400);
    }
    rows.push({
      spreadsheet_id: SPREADSHEET_ID,
      sheet_id: sheetId,
      sheet_title: sheetTitle,
      row_number: rowNumber,
      headers,
      row_values: values,
      last_synced_at: now,
      is_deleted: false,
    });
  }

  if (!rows.length) return json({ ok: true, received: 0, upserted: 0 });
  const { error } = await sb.from(TABLE).upsert(rows, {
    onConflict: 'spreadsheet_id,sheet_id,row_number',
  });
  if (error) return json({ error: error.message }, 500);

  let operationalUpserted = 0;
  if (operationalTable) {
    const records = body.rows
      .map((input) => mapOperationalRow(sheetTitle, headers, input.values, {
        spreadsheet_id: SPREADSHEET_ID, sheet_id: sheetId, row_number: Number(input.row_number),
      }, now))
      .filter(Boolean);
    for (let offset = 0; offset < records.length; offset += MAX_ROWS) {
      const { error: operationalError } = await sb.from(operationalTable).upsert(records.slice(offset, offset + MAX_ROWS), {
        onConflict: 'source_spreadsheet_id,source_sheet_id,source_row_number',
      });
      if (operationalError) return json({ error: operationalError.message }, 500);
    }
    operationalUpserted = records.length;
  }
  return json({ ok: true, received: rows.length, upserted: rows.length, operational_upserted: operationalUpserted });
}

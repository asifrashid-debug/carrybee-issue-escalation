import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser } from '../../../../lib/session';
import { canOpenTab } from '../../../../lib/access';
import { createEscalation } from '../../../../lib/escalationCreate';
import { canBulkUpload, KAM_BULK_BATCH } from '../../../../lib/kamBulkUpload.mjs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST { rows: [{ line, body }] } — KAM form bulk upload, team leads and CM leads only (lib/kamBulkUpload.mjs canBulkUpload).
// The browser reads the CSV and sends it in batches of KAM_BULK_BATCH rows. Each row is raised as a KAM issue by
// the same function as the form (lib/escalationCreate.js): same checks, same row, same sheet queue, KAM = the
// signed-in lead. One row failing never stops the others. Answers { results: [{ line, issue_id, zone,
// duplicate_warning } | { line, error }] } in the order sent.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const session = auth.user;
  if (!canBulkUpload(session.role) || !canOpenTab(session.role, 'kam_form')) {
    return NextResponse.json({ error: 'Only team leads and CM leads can bulk upload KAM issues.' }, { status: 403 });
  }
  const payload = await req.json().catch(() => null);
  const rows = Array.isArray(payload?.rows) ? payload.rows : null;
  if (!rows || rows.length === 0) return NextResponse.json({ error: 'Send at least one row.' }, { status: 400 });
  if (rows.length > KAM_BULK_BATCH) return NextResponse.json({ error: `Send up to ${KAM_BULK_BATCH} rows per request.` }, { status: 400 });

  const sb = supabaseAdmin();
  const cache = new Map(); // config, hubs and category pairs, shared by the rows of this batch
  const results = [];
  for (const r of rows) {
    const line = Number(r?.line) || null;
    const src = r?.body && typeof r.body === 'object' ? r.body : {};
    // Only the KAM form's fields are taken from the file; the channel is always KAM.
    const body = {
      channel: 'KAM',
      consignment_id: typeof src.consignment_id === 'string' ? src.consignment_id : '',
      concern_hub: typeof src.concern_hub === 'string' ? src.concern_hub : '',
      issue_category: typeof src.issue_category === 'string' ? src.issue_category : '',
      issue_sub_category: typeof src.issue_sub_category === 'string' ? src.issue_sub_category : '',
      issue_details: typeof src.issue_details === 'string' ? src.issue_details : '',
      merchant_name: typeof src.merchant_name === 'string' ? src.merchant_name : undefined,
      route_hub: src.route_hub === true,
      route_ir: src.route_ir === true,
      route_central_sort: src.route_central_sort === true,
      route_tnl: src.route_tnl === true,
      mail_subject: typeof src.mail_subject === 'string' ? src.mail_subject : undefined,
    };
    try {
      const out = await createEscalation(sb, session, body, cache);
      if (out.error) results.push({ line, error: out.error });
      else results.push({ line, issue_id: out.data.issue_id, zone: out.data.zone, duplicate_warning: out.duplicate_warning || null });
    } catch (e) {
      results.push({ line, error: `Could not save: ${e.message || e}` });
    }
  }
  return NextResponse.json({ results });
}

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { getReference } from '../../../../lib/crmRead.mjs';
import { crmError, crmGuard, logCall, methodNotAllowed } from '../../../../lib/crmHttp';

// API 2, Inbound CRM read-only: hub list and active category pairs, the master data API 1 requests must match.
// Public path (see middleware.js): CRM_READ_API_KEY is the only check. Contract: docs/CRM-API-2-Escalations-Read.md section 8.
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req) {
  const started = Date.now();
  const denied = crmGuard(req);
  if (denied) { logCall('reference', {}, denied.status, 0, started); return denied; }
  try {
    const out = await getReference(supabaseAdmin());
    logCall('reference', {}, 200, out.hubs.length + out.category_pairs.length, started);
    return NextResponse.json(out);
  } catch (e) {
    console.error('crm reference failed:', e.message || e);
    logCall('reference', {}, 500, 0, started);
    return crmError(500, 'server_error', 'Temporary failure. Retry with backoff.');
  }
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

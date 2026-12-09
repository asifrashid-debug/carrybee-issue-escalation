import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { parseListQuery } from '../../../../lib/crmApi.mjs';
import { listEscalations } from '../../../../lib/crmRead.mjs';
import { crmError, crmGuard, logCall, methodNotAllowed } from '../../../../lib/crmHttp';

// API 2, Inbound CRM read-only: list and sync issues. Public path (see middleware.js): CRM_READ_API_KEY is
// the only check, done here. Contract: docs/CRM-API-2-Escalations-Read.md section 4.
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req) {
  const started = Date.now();
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const denied = crmGuard(req);
  if (denied) { logCall('list', params, denied.status, 0, started); return denied; }
  const parsed = parseListQuery(new URL(req.url).searchParams);
  if (!parsed.ok) {
    logCall('list', params, 400, 0, started);
    return crmError(400, 'bad_param', 'One or more parameters are invalid', { errors: parsed.errors });
  }
  try {
    const out = await listEscalations(supabaseAdmin(), parsed.query);
    logCall('list', params, 200, out.data.length, started);
    return NextResponse.json(out);
  } catch (e) {
    console.error('crm list failed:', e.message || e);
    logCall('list', params, 500, 0, started);
    return crmError(500, 'server_error', 'Temporary failure. Retry with backoff.');
  }
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

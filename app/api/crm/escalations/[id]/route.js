import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { isIssueId } from '../../../../../lib/crmApi.mjs';
import { getEscalation } from '../../../../../lib/crmRead.mjs';
import { crmError, crmGuard, logCall, methodNotAllowed } from '../../../../../lib/crmHttp';

// API 2, Inbound CRM read-only: one issue with its history and follow-ups. Public path (see middleware.js):
// CRM_READ_API_KEY is the only check, done here. Contract: docs/CRM-API-2-Escalations-Read.md section 5.
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req, { params }) {
  const started = Date.now();
  const { id } = await params;
  const issueId = String(id || '').trim(); // Next.js has already decoded the path segment
  const denied = crmGuard(req);
  if (denied) { logCall('detail', { issue_id: issueId }, denied.status, 0, started); return denied; }
  if (!isIssueId(issueId)) {
    logCall('detail', { issue_id: issueId }, 404, 0, started);
    return crmError(404, 'not_found', 'No issue with this issue_id', { issue_id: issueId });
  }
  try {
    const out = await getEscalation(supabaseAdmin(), issueId);
    if (!out) {
      logCall('detail', { issue_id: issueId }, 404, 0, started);
      return crmError(404, 'not_found', 'No issue with this issue_id', { issue_id: issueId });
    }
    logCall('detail', { issue_id: issueId }, 200, 1, started);
    return NextResponse.json(out);
  } catch (e) {
    console.error('crm detail failed:', e.message || e);
    logCall('detail', { issue_id: issueId }, 500, 0, started);
    return crmError(500, 'server_error', 'Temporary failure. Retry with backoff.');
  }
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

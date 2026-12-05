import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { requireUser } from '../../../../../lib/session';

export const dynamic = 'force-dynamic';

function makeReescalatedId() {
  // UCB-DD-MM-<unique 4-char ID> in Dhaka time (UTC+6)
  const now = new Date(Date.now() + 6 * 3600 * 1000);
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `UCB-${dd}-${mm}-${rand}`;
}

export async function POST(req, { params }) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const session = auth.user;

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const reason = String(body?.reason || '').trim();
  const notes = String(body?.notes || '').trim();

  if (!reason) {
    return NextResponse.json({ error: 'Reason for Re-escalation is required.' }, { status: 400 });
  }

  const sb = supabaseAdmin();
  const { data: parent, error: fetchErr } = await sb
    .from('escalations')
    .select('*')
    .eq('issue_id', id)
    .single();

  if (fetchErr || !parent) {
    return NextResponse.json({ error: 'Parent issue not found.' }, { status: 404 });
  }

  const newIssueId = makeReescalatedId();
  const nextTimes = (Number(parent.times_issue_escalated) || 1) + 1;
  const nowIso = new Date().toISOString();

  const newRow = {
    issue_id: newIssueId,
    reference_issue_id: parent.issue_id,
    times_issue_escalated: nextTimes,
    reescalation_reason: reason,
    merchant_name: parent.merchant_name || null,
    merchant_id: parent.merchant_id || null,
    consignment_id: parent.consignment_id || null,
    hub_name: parent.hub_name || null,
    division: parent.division || null,
    issue_category: parent.issue_category || null,
    issue_details: notes
      ? `[Re-escalation: ${reason}] ${notes}${parent.issue_details ? `\n\nOriginal: ${parent.issue_details}` : ''}`
      : `[Re-escalation: ${reason}]${parent.issue_details ? ` ${parent.issue_details}` : ''}`,
    email: session?.email || parent.email || null,
    kam_name: parent.kam_name || null,
    status: 'Open',
    sla_hours: parent.sla_hours || null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const { error: insertErr } = await sb.from('escalations').insert(newRow);
  if (insertErr) {
    return NextResponse.json({ error: insertErr.message || 'Failed to create re-escalation.' }, { status: 500 });
  }

  await sb.from('audit_log').insert({
    issue_id: newIssueId,
    field_name: 'reescalation',
    old_value: parent.issue_id,
    new_value: `${reason} (Times: ${nextTimes})`,
    actor_email: session?.email || 'system',
    source: 'web',
  });

  return NextResponse.json({
    ok: true,
    issue_id: newIssueId,
    reference_issue_id: parent.issue_id,
    times_issue_escalated: nextTimes,
    reescalation_reason: reason,
  });
}

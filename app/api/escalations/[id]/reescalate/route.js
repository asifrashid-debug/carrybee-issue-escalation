import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { requireUser } from '../../../../../lib/session';
import { isViewOnlyFor, VIEW_ONLY_MESSAGE } from '../../../../../lib/roles';
import { FEEDBACK_PENDING, windowEndFrom } from '../../../../../lib/feedback';
import { isoWeek } from '../../../../../lib/time';
import { pickDeadline, pickJustifyDueFrom } from '../../../../../lib/pickSla';
import { sheetIdForZone } from '../../../../../lib/sheets';
import { irSheetId } from '../../../../../lib/irSheet';
import { sortTnlSheetId } from '../../../../../lib/sortTnlRoutes.mjs';
import { enqueueHubWrite, enqueueIrWrite, enqueueRouteWrite } from '../../../../../lib/sheetQueue.mjs';
import { resolveReescalationIdentity } from '../../../../../lib/reescalationIdentity.mjs';
import { loadScope, isVisible } from '../../../../../lib/visibility';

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
    .maybeSingle();

  if (fetchErr) {
    return NextResponse.json({ error: fetchErr.message || 'Could not load the parent issue.' }, { status: 500 });
  }
  // Same visibility as the tracker: an issue the viewer cannot see is "not found".
  if (parent && !isVisible(await loadScope(sb, session), parent)) {
    return NextResponse.json({ error: 'Parent issue not found.' }, { status: 404 });
  }
  if (!parent) {
    return NextResponse.json({ error: 'Parent issue not found.' }, { status: 404 });
  }
  // MX members see every issue but may re-escalate only the issues they raised.
  if (isViewOnlyFor(session, parent)) {
    return NextResponse.json({ error: VIEW_ONLY_MESSAGE }, { status: 403 });
  }

  // Consignment ID and Concern Hub are separate values. Never take the hub
  // from the request, and never copy a legacy hub-valued consignment into the
  // new row unless the user explicitly corrected it.
  const identity = resolveReescalationIdentity(parent, body?.consignment_id);
  if (identity.error) {
    return NextResponse.json({ error: identity.error, code: identity.code }, { status: 409 });
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const priority = parent.priority_scale || 'P3';
  const parentTimes = Number(parent.times_issue_escalated);
  const nextTimes = (Number.isFinite(parentTimes) ? parentTimes : 0) + 1;
  const cmAssigned = parent.cm_assigned === true;
  const pickDue = cmAssigned ? pickDeadline(nowIso, priority) : null;
  const routes = {
    hub: parent.route_hub === true,
    ir: parent.route_ir === true,
    central_sort: parent.route_central_sort === true,
    tnl: parent.route_tnl === true,
  };
  if (!routes.hub && !routes.ir && !routes.central_sort && !routes.tnl) routes.hub = true;

  const newRow = {
    issue_id: makeReescalatedId(),
    submitted_at: nowIso,
    email: session.email || parent.email,
    consignment_id: identity.consignment_id,
    merchant_name: parent.merchant_name || null,
    channel: parent.channel,
    zone: parent.zone,
    concern_hub: identity.concern_hub,
    issue_status: 'Open',
    issue_category: parent.issue_category,
    issue_sub_category: parent.issue_sub_category,
    issue_details: notes
      ? `[Re-escalation: ${reason}] ${notes}${parent.issue_details ? `\n\nOriginal: ${parent.issue_details}` : ''}`
      : `[Re-escalation: ${reason}]${parent.issue_details ? ` ${parent.issue_details}` : ''}`,
    kam_name: parent.kam_name || null,
    week: isoWeek(now),
    priority_scale: priority,
    kam_feedback_status: FEEDBACK_PENDING,
    feedback_due_at: windowEndFrom(now),
    feedback_justifications: 0,
    ops_issue_status: 'New',
    ops_status: 'Pending',
    regional_lead: parent.regional_lead || null,
    division: parent.division || null,
    row_version: 1,
    business_pick_time: cmAssigned ? null : nowIso,
    cm_assigned: cmAssigned,
    cm_owner_email: cmAssigned ? (parent.cm_owner_email || null) : null,
    pick_due_at: pickDue,
    pick_missed: false,
    pick_justifications: 0,
    pick_justify_due_at: pickDue ? pickJustifyDueFrom(pickDue) : null,
    route_hub: routes.hub,
    route_ir: routes.ir,
    route_central_sort: routes.central_sort,
    route_tnl: routes.tnl,
    ir_resolve_sla_days: parent.ir_resolve_sla_days ?? null,
    mail_subject: parent.mail_subject || null,
    reference_issue_id: parent.issue_id,
    times_issue_escalated: nextTimes,
    reescalation_reason: reason,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const { data: inserted, error: insertErr } = await sb
    .from('escalations')
    .insert(newRow)
    .select()
    .single();

  if (insertErr) {
    return NextResponse.json({ error: insertErr.message || 'Failed to create re-escalation.' }, { status: 500 });
  }

  const { error: auditErr } = await sb.from('audit_log').insert({
    issue_id: newRow.issue_id,
    field_name: 'reescalation',
    old_value: parent.issue_id,
    new_value: `${reason} (Times: ${nextTimes})`,
    actor_email: session.email || 'system',
    source: 'tracker',
  });
  if (auditErr) console.error('reescalate: audit insert failed', auditErr.message);

  if (identity.corrected) {
    const { error: identityAuditErr } = await sb.from('audit_log').insert({
      issue_id: newRow.issue_id,
      field_name: 'consignment_id',
      old_value: parent.consignment_id,
      new_value: identity.consignment_id,
      actor_email: session.email || 'system',
      source: 'tracker',
    });
    if (identityAuditErr) console.error('reescalate: identity audit insert failed', identityAuditErr.message);
  }

  // Keep the new issue in the same destination queues as its parent. The response
  // should not fail just because a sheet queue is unavailable; the tracker row exists.
  try {
    if (routes.hub) await enqueueHubWrite(sb, inserted, sheetIdForZone(inserted.zone));
    if (routes.ir) await enqueueIrWrite(sb, inserted, irSheetId());
    if (routes.central_sort) await enqueueRouteWrite(sb, inserted, 'central_sort', sortTnlSheetId('central_sort'));
    if (routes.tnl) await enqueueRouteWrite(sb, inserted, 'tnl', sortTnlSheetId('tnl'));
  } catch (e) {
    console.error('reescalate: sheet queue failed', e?.message || e);
  }

  return NextResponse.json({
    ok: true,
    issue_id: newRow.issue_id,
    reference_issue_id: parent.issue_id,
    times_issue_escalated: nextTimes,
    reescalation_reason: reason,
  });
}

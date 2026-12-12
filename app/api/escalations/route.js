import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { sheetIdForZone } from '../../../lib/sheets';
import { irSheetId } from '../../../lib/irSheet';
import { sortTnlSheetId } from '../../../lib/sortTnlRoutes.mjs';
import { enqueueHubWrite, enqueueIrWrite, enqueueRouteWrite } from '../../../lib/sheetQueue.mjs';
import { isoWeek } from '../../../lib/time';
import { loadScope, scopeFilter } from '../../../lib/visibility';
import { requireUser } from '../../../lib/session';
import { resolveRange, rangeBounds } from '../../../lib/dateRange';
import { lookupBusiness } from '../../../lib/business';
import { priorityForIssueType } from '../../../lib/priority';
import { feedbackPhase, windowEndFrom, FEEDBACK_PENDING } from '../../../lib/feedback';
import { pickDeadline, pickJustifyDueFrom, pickPhase } from '../../../lib/pickSla';
import { indexCategories, resolutionCheck } from '../../../lib/categorySla';
import { notifyNewCmIssue } from '../../../lib/notify';
import { nextCmOwner } from '../../../lib/cmAssign';
import { routesFromBody, routeError, cleanMailSubject, irSlaCells, applyRouteListFilter } from '../../../lib/irEscalation.mjs';
import { routesForCategory, zoneSlaDays } from '../../../lib/categoryRouting.mjs';
import { ESCALATED_VIEW } from '../../../lib/escalateTo.mjs';
import { trackerUpdate } from '../../../lib/trackerUpdates.mjs';
import { evaluateTrackerRules, hasCurrentBreach, isKamFeedbackBreach } from '../../../lib/analyticsRules.js';
import { consignmentHubError } from '../../../lib/reescalationIdentity.mjs';

export const dynamic = 'force-dynamic';

// Fields needed to render tracker/team cards, their SLA state, and the existing CSV export.
// Detail-only fields stay on GET /api/escalations/[id] and are fetched when an issue is opened.
const CARD_COLUMNS = [
  'issue_id', 'submitted_at', 'email', 'consignment_id', 'merchant_name', 'channel', 'zone', 'concern_hub',
  'issue_status', 'ops_issue_status', 'ops_status', 'issue_category', 'issue_sub_category', 'priority_scale',
  'kam_feedback_status', 'feedback_due_at', 'feedback_justifications', 'feedback_escalated_at',
  'issue_response_datetime', 'business_pick_time', 'cm_assigned', 'pick_due_at', 'pick_missed',
  'pick_justifications', 'pick_justify_due_at', 'pick_escalated_at',
  'layer1_response', 'layer2_response', 'layer3_response',
  'layer1_response_time', 'layer2_response_time', 'layer3_response_time',
  'completed_at', 'updated_at', 'escalated_to',
  'ir_sheet_row', 'central_sort_sheet_row', 'tnl_sheet_row',
  'times_issue_escalated', 'reference_issue_id', 'reescalation_reason',
];
const IR_CARD_COLUMNS = [
  'mail_subject', 'drive_link', 'ir_kam_status', 'ir_status', 'ir_assigned_member',
  'ir_feedback', 'ir_lead_feedback', 'ir_picked_at', 'ir_resolved_at', 'ir_resolve_sla_days',
];

// Pick failure: first time an issue is seen as escalated for the CM lead, stamp it and audit once.
async function stampPickFailures(sb, rows, now) {
  const todo = rows.filter((r) => r.pick_phase === 'escalated' && !r.pick_escalated_at);
  if (!todo.length) return;
  const at = now.toISOString();
  await sb.from('escalations').update({ pick_escalated_at: at }).in('issue_id', todo.map((r) => r.issue_id)).is('pick_escalated_at', null);
  await sb.from('audit_log').insert(todo.map((r) => ({ issue_id: r.issue_id, field_name: 'pick_escalated', old_value: null, new_value: 'Raised to CM Lead', actor_email: 'system', source: 'system' })));
}

// Feedback failure: first time an issue is seen as escalated, stamp it and audit once.
async function stampEscalations(sb, rows, now) {
  const todo = rows.filter((r) => r.feedback_phase === 'escalated' && !r.feedback_escalated_at);
  if (!todo.length) return;
  const at = now.toISOString();
  await sb.from('escalations').update({ feedback_escalated_at: at }).in('issue_id', todo.map((r) => r.issue_id)).is('feedback_escalated_at', null);
  await sb.from('audit_log').insert(todo.map((r) => ({ issue_id: r.issue_id, field_name: 'feedback_escalated', old_value: null, new_value: 'Raised to Team Lead', actor_email: 'system', source: 'system' })));
}

async function audit(sb, issue_id, field, oldV, newV, actor, source) {
  await sb.from('audit_log').insert({ issue_id, field_name: field, old_value: oldV ? String(oldV) : null, new_value: newV ? String(newV) : null, actor_email: actor, source });
}

export async function GET(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get('page')||'1'));
  const pageSize = Math.min(100, parseInt(searchParams.get('pageSize')||'25'));
  const from = (page-1)*pageSize, to = from+pageSize-1;
  const isIr = searchParams.get('route') === 'ir';
  const columns = isIr ? [...CARD_COLUMNS, ...IR_CARD_COLUMNS].join(',') : CARD_COLUMNS.join(',');
  // Newest issue first, by creation only: an update to an existing issue must never move its card
  // (KAM edits bump updated_at; ordering by it made cards jump to the top on every save).
  // Archived issues are out of the tracker entirely: they live in Admin & Masters (Data Archive) and the DB only.
  let q = sb.from('escalations').select(columns, { count: 'exact' })
    .eq('is_archived', false)
    .order('created_at', { ascending: false });
  const eq = (k, col) => { const v = searchParams.get(k); if (v) q = q.eq(col, v); };
  eq('zone','zone'); eq('channel','channel'); eq('issue_status','issue_status'); eq('ops_issue_status','ops_issue_status');
  eq('ops_status','ops_status'); eq('validation','validation'); eq('priority_scale','priority_scale'); eq('week','week');
  eq('concern_hub','concern_hub'); eq('regional_lead','regional_lead'); eq('division','division');
  eq('issue_category','issue_category'); eq('issue_sub_category','issue_sub_category');
  eq('kam_feedback','kam_feedback_status');
  // KAM SLA breached filter: SQL keeps issues whose feedback window has ended (feedback_due_at, or raise
  // + 24 h when it is blank); the KAM feedback rule then decides overdue-or-late below, in JS.
  const kamSla = searchParams.get('kam_sla') === 'breached';
  if (kamSla) {
    const nowIso = new Date().toISOString();
    const dayAgo = new Date(Date.now() - 24 * 3600e3).toISOString();
    q = q.not('kam_feedback_status', 'is', null).or(`feedback_due_at.lt.${nowIso},and(feedback_due_at.is.null,submitted_at.lt.${dayAgo})`);
  }
  // KAM/CM segment tabs: assignee=kam (not CM-assigned) or assignee=cm (CM-assigned). NULL assignment counts as not-CM.
  const assignee = searchParams.get('assignee');
  if (assignee === 'kam') q = q.or('kam_name.neq.CM,kam_name.is.null');
  if (assignee === 'cm') q = q.eq('kam_name', 'CM');
  // IR tab: only escalations ticked for IR, with the IR pick and resolve SLA cells added to each row
  // Route tabs: only issues ticked for that route. Tracker (no route): issues ticked for HUB, IR, Central Sort or TNL.
  q = applyRouteListFilter(q, searchParams.get('route'));
  // Escalated filter: only issues escalated to IR, Central Sort or TNL. Escalated issues also stay in the main tracker,
  // where the card shows the team they were escalated to.
  if (searchParams.get('view') === ESCALATED_VIEW) q = q.not('escalated_to', 'is', null);
  // Date range (Dhaka days, by submitted date). Empty = all time.
  const rb = rangeBounds(resolveRange({ key: 'custom', from: searchParams.get('from'), to: searchParams.get('to') }));
  if (rb?.start != null) q = q.gte('submitted_at', new Date(rb.start).toISOString());
  if (rb?.end != null) q = q.lt('submitted_at', new Date(rb.end).toISOString());
  const mine = searchParams.get('mine'); if (mine) q = q.eq('email', mine);
  // Visibility comes from the signed-in session, not the URL (lib/roles.js rules)
  const scope = await loadScope(sb, session);
  if (!scope.all) q = q.or(scopeFilter(scope));
  const view = searchParams.get('view');
  // KAM feedback views (24h window missed): 'overdue' = justification due, 'failure' = raised to Team Lead
  const fb = searchParams.get('feedback');
  if (fb === 'overdue') q = q.eq('kam_feedback_status', FEEDBACK_PENDING).lt('feedback_due_at', new Date().toISOString()).lt('feedback_justifications', 2);
  if (fb === 'failure') q = q.eq('kam_feedback_status', FEEDBACK_PENDING).lt('feedback_due_at', new Date().toISOString()).gte('feedback_justifications', 2);
  // Pick failures (CM pick SLA): missed or late pick, a justification window passed, fewer than 2 justifications
  if (searchParams.get('pick') === 'failure') q = q.eq('cm_assigned', true).lt('pick_justify_due_at', new Date().toISOString()).lt('pick_justifications', 2).or('pick_missed.eq.true,business_pick_time.is.null');
  // My escalations: issues I raised, plus issues I picked (audit_log picks, loaded in lib/visibility.js)
  if (view === 'mine') {
    const ids = scope.pickedIds || [];
    const parts = [`email.eq.${session.email}`];
    if (ids.length) parts.push(`issue_id.in.(${ids.map((i) => `"${i}"`).join(',')})`);
    q = q.or(parts.join(','));
  }
  if (view === 'unpicked') q = q.eq('cm_assigned', true).is('business_pick_time', null);
  if (view === 'awaiting') q = q.is('issue_response_datetime', null).neq('ops_issue_status','Resolved');
  if (view === 'resolved_week') { const d = new Date(); d.setDate(d.getDate()-7); q = q.eq('ops_issue_status','Resolved').gte('updated_at', d.toISOString()); }
  // Active queue vs resolved: the default queue and the Open KPI share the isResolutionComplete test
  // (lib/categorySla), so the list count always equals the tile. Resolved issues live in view='resolved'.
  // An explicit status filter in the Filters panel wins — that is how you look at Closed issues on purpose.
  const explicitStatus = searchParams.get('issue_status') || searchParams.get('ops_issue_status') || searchParams.get('ops_status');
  const defaultQueue = !view || view === 'all';
  if (view === 'open' || (defaultQueue && !explicitStatus)) {
    q = q.neq('issue_status', 'Closed').neq('ops_issue_status', 'Resolved').neq('ops_status', 'Completed').is('completed_at', null);
  }
  // Separated resolved view: the exact complement of the active filter.
  if (view === 'resolved') {
    q = q.or('issue_status.eq.Closed,ops_issue_status.eq.Resolved,ops_status.eq.Completed,completed_at.not.is.null');
  }
  // KPI "Current SLA overdue": SQL prefilters the rows that could possibly breach, then the exact
  // dashboard rules (lib/analyticsRules.js) decide membership below — counts match the KPI one for one.
  // Rules are evaluated as of the range end when a date range is set, like the analytics route does.
  const ruleNow = view === 'breaches' && rb?.end != null ? new Date(Math.min(Date.now(), rb.end)) : null;
  if (view === 'breaches') {
    const base = ruleNow || new Date();
    const t = (h) => new Date(base.getTime() - h * 3600e3).toISOString();
    q = q.or([
      `and(issue_response_datetime.is.null,submitted_at.lt.${t(2)})`,                                   // first comment: raised + 2h
      `and(cm_assigned.eq.true,business_pick_time.is.null,submitted_at.lt.${t(4)})`,                   // business pick: raised + 4h
      `and(completed_at.is.null,submitted_at.lt.${t(24)})`,                                            // resolution: min 1-day category SLA
      `and(kam_feedback_status.eq.${FEEDBACK_PENDING},submitted_at.lt.${t(24)})`,                     // KAM feedback: raised + 24h (any issue status)
      `and(cm_assigned.eq.true,business_pick_time.is.null,pick_due_at.is.null,submitted_at.lt.${t(0.34)})`,  // CM pick SLA fallback
      `and(cm_assigned.eq.true,business_pick_time.is.null,pick_due_at.lt.${base.toISOString()})`,      // CM pick SLA
      `and(cm_assigned.eq.true,business_pick_time.not.is.null,completed_at.is.null,business_pick_time.lt.${t(2.5)})`, // CM follow-ups (PostgREST negation: field.not.op.value)
    ].join(','));
  }
  const search = searchParams.get('search');
  if (search) q = q.or(`issue_id.ilike.%${search}%,consignment_id.ilike.%${search}%,merchant_name.ilike.%${search}%`);
  // Resolved-this-week count for the KPI card: same zone and visibility as this list, returned in the same response.
  const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 7);
  let rwq = sb.from('escalations').select('issue_id', { count: 'exact', head: true }).eq('ops_issue_status', 'Resolved').eq('is_archived', false).gte('updated_at', weekAgo.toISOString());
  if (searchParams.get('zone')) rwq = rwq.eq('zone', searchParams.get('zone'));
  // Same route and escalated rules as the list above, so the count matches the rows on screen
  rwq = applyRouteListFilter(rwq, searchParams.get('route'));
  if (searchParams.get('view') === ESCALATED_VIEW) rwq = rwq.not('escalated_to', 'is', null);
  if (!scope.all) rwq = rwq.or(scopeFilter(scope));
  // Paging: the breach view and the KAM SLA filter fetch their candidate set whole and page in JS below,
  // everything else pages in SQL.
  const jsPaged = view === 'breaches' || kamSla;
  q = jsPaged ? q.range(0, 1999) : q.range(from, to);
  // Run the list, the resolved count and the category lookup together (one database round trip instead of three)
  const [{ data, error, count }, rw, { data: cats }] = await Promise.all([
    q,
    rwq,
    // Category SLA (days per zone) from category_master; adds resolution due date and breach flag per row
    sb.from('category_master').select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg').eq('side', 'requester').eq('is_active', true),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const now = new Date();
  const catIndex = indexCategories(cats || []);
  let sourceRows = data || [];
  let outCount = count;
  if (view === 'breaches') {
    // Exact parity with stats.kpi.breaches: same evaluator, same rule inputs (comment/pick/resolution/
    // feedback/cmPick need no extra tables; CM follow-ups come from followups, chunked by issue id).
    const evalNow = ruleNow || now;
    let followupsByIssue;
    try {
      followupsByIssue = await readFollowupsFor(sb, sourceRows.map((r) => r.issue_id));
    } catch (e) {
      return NextResponse.json({ error: `Follow-ups read failed: ${e.message}` }, { status: 500 });
    }
    sourceRows = sourceRows.filter((e) => hasCurrentBreach(
      evaluateTrackerRules(e, { now: evalNow, catIndex, followups: followupsByIssue.get(e.issue_id) || [] }),
    ));
  }
  if (kamSla) sourceRows = sourceRows.filter((e) => isKamFeedbackBreach(evaluateTrackerRules(e, { now, catIndex })));
  if (jsPaged) {
    outCount = sourceRows.length;
    // Candidates arrive in creation order (newest first) and keep it — updates never reorder the list.
    sourceRows = sourceRows.slice(from, to + 1);
  }
  const rows = sourceRows.map((e) => {
    const r = resolutionCheck(e, catIndex, now.getTime());
    const ir = isIr ? (() => { const c = irSlaCells(e); return { ir_pick_sla: c.pick, ir_resolve_sla: c.resolve }; })() : {};
    return {
      ...e,
      feedback_phase: feedbackPhase(e, now),
      pick_phase: pickPhase(e, now),
      resolution_days: r.days,
      resolution_due_at: r.dueAt,
      resolution_breach: r.breach,
      tracker_update: trackerUpdate(e, now.getTime()),
      ...ir,
    };
  });
  await stampEscalations(sb, rows, now);
  await stampPickFailures(sb, rows, now);
  return NextResponse.json({ data: rows, count: outCount, page, pageSize, resolved_week: rw.error ? null : (rw.count ?? 0) });
}

// Follow-up records for a set of issues, chunked by id — the same read the analytics route does,
// so the breach view and the KPI evaluate CM follow-ups from identical rows.
async function readFollowupsFor(sb, issueIds) {
  const map = new Map();
  const ids = [...new Set(issueIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const { data, error } = await sb.from('followups').select('issue_id,level,done_at').in('issue_id', part);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (!map.has(row.issue_id)) map.set(row.issue_id, []);
      map.get(row.issue_id).push({ level: row.level, done_at: row.done_at });
    }
  }
  return map;
}

export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const sb = supabaseAdmin();
  // JSON only. Attachments were removed: an older form that still sends files as multipart is refused, not silently saved without them.
  let body;
  if ((req.headers.get('content-type') || '').includes('multipart/form-data')) {
    const fd = await req.formData();
    const hasFiles = fd.getAll('attachments').some((f) => f && typeof f !== 'string' && f.size > 0);
    if (hasFiles) return NextResponse.json({ error: 'Attachments are no longer accepted. Remove the files and submit again.' }, { status: 400 });
    try { body = JSON.parse(String(fd.get('payload') || '{}')); } catch { return NextResponse.json({ error: 'Form payload is not valid.' }, { status: 400 }); }
  } else {
    body = await req.json();
  }
  if (body.channel !== 'KAM' && body.channel !== 'MX') {
    return NextResponse.json({ error: 'Channel must be KAM or MX.' }, { status: 400 });
  }
  const isKam = body.channel === 'KAM';
  // KAM Pickup Request opens the merchant box (like the MX form), so there the Consignment ID is
  // optional: with no Consignment ID the merchant (a business ID or a name) must be given.
  const kamPickup = isKam && body.issue_category === 'Pickup Request';
  // Validation AC-03. KAM form outside Pickup Request has no merchant box, so the Consignment ID is required there.
  if (isKam && !kamPickup && !body.consignment_id?.trim()) {
    return NextResponse.json({ error: 'Consignment ID is required for KAM issues.' }, { status: 400 });
  }
  if ((!isKam || kamPickup) && !body.consignment_id?.trim() && !body.merchant_name?.trim()) {
    return NextResponse.json({ error: 'Consignment ID and Merchant Name cannot both be empty. Provide at least one.' }, { status: 400 });
  }
  if (!body.issue_details || body.issue_details.trim().length < 20) {
    return NextResponse.json({ error: 'Issue Details must be at least 20 characters.' }, { status: 400 });
  }
  // Routing boxes as sent by the form. The sub category decides the final routes below.
  const requested = routesFromBody(body);
  // Consignment regex (configurable)
  const { data: cfg } = await sb.from('app_config').select('value').eq('key','validation').single();
  const re = cfg?.value?.consignment_id_regex;
  if (body.consignment_id?.trim() && re) {
    try { if (!new RegExp(re).test(body.consignment_id.trim().toUpperCase())) return NextResponse.json({ error: `Consignment ID format invalid. Expected pattern ${re}` }, { status: 400 }); } catch {}
  }
  // Hub must exist (no free text)
  const { data: hub } = await sb.from('hub_master').select('*').eq('hub_name', body.concern_hub).single();
  if (!hub) return NextResponse.json({ error: 'Concern Hub must be selected from Hub Master (no free text).' }, { status: 400 });
  const identityError = consignmentHubError(body.consignment_id, body.concern_hub);
  if (identityError) return NextResponse.json({ error: identityError }, { status: 400 });
  // Category and sub category must be an exact active pair from the requester list (category_master).
  const { data: pair } = await sb.from('category_master').select('issue_type, routing_sheet, sla_isd, sla_osd, sla_ctg').eq('side', 'requester').eq('is_active', true)
    .eq('category', body.issue_category || '').eq('sub_category', body.issue_sub_category || '').maybeSingle();
  if (!pair) return NextResponse.json({ error: 'Choose a category and sub category from the list.' }, { status: 400 });
  // Routing: HUB, IR, Central Sort or TNL sub categories are locked to that box. Tech, Accounts and KAM: the responder ticks (at least one).
  const { routes, locked } = routesForCategory(pair.routing_sheet, requested);
  if (!locked) {
    const routeErr = routeError(routes);
    if (routeErr) return NextResponse.json({ error: routeErr }, { status: 400 });
  }
  // IR resolve target: this sub category's SLA days for the hub's zone (blank = the default, set by the IR sheet).
  const ir_resolve_sla_days = zoneSlaDays(pair, hub.zone);
  // Priority is set by the sub category's issue type (Critical P1, Urgent P2, Regular P3). Client value is ignored.
  const priority_scale = priorityForIssueType(pair.issue_type);
  if (!priority_scale) return NextResponse.json({ error: 'This sub category has no priority set. Contact admin.' }, { status: 400 });
  // Business (MX, and KAM Pickup Request): a business ID or name is resolved against the business
  // master ("the funnel"). MX: the KAM comes from the business (no match -> 'CM'). KAM Pickup
  // Request: the KAM stays the signed-in account; a matching business ID becomes the business
  // name, and free text is saved as typed (the KAM inputs the merchant by hand when there is no match).
  let merchant_name = body.merchant_name?.trim() || null;
  let kam_name = null; // KAM form: set from the signed-in account below. MX form: from the business.
  if (isKam) {
    if (!kamPickup) merchant_name = null; // only Pickup Request captures a merchant on the KAM form
    kam_name = (session.display_name || '').trim() || session.email; // stored account name (users_roles.display_name)
    if (kamPickup && merchant_name) {
      try {
        const biz = await lookupBusiness(sb, merchant_name);
        if (biz.found) merchant_name = biz.business_name;
      } catch (e) {
        return NextResponse.json({ error: 'Business lookup failed. Try again.' }, { status: 500 });
      }
    }
  } else {
    try {
      const biz = await lookupBusiness(sb, body.merchant_name);
      if (biz.found) merchant_name = biz.business_name;
      kam_name = biz.kam_name;
    } catch (e) {
      return NextResponse.json({ error: 'Business lookup failed. Try again.' }, { status: 500 });
    }
  }
  // Duplicate guard: open issue same consignment + category
  let duplicate_of = null, duplicate_warning = null;
  if (body.consignment_id?.trim()) {
    const { data: dup } = await sb.from('escalations').select('issue_id').eq('consignment_id', body.consignment_id.trim()).eq('issue_category', body.issue_category).neq('issue_status','Closed').limit(1);
    if (dup?.length) { duplicate_of = dup[0].issue_id; duplicate_warning = `Potential duplicate: open issue ${duplicate_of} with same Consignment ID + Category.`; }
  }
  const { data: idRow, error: idErr } = await sb.rpc('next_issue_id');
  if (idErr) return NextResponse.json({ error: idErr.message }, { status: 500 });
  const now = new Date().toISOString();
  const row = {
    issue_id: idRow, submitted_at: now, email: session.email, consignment_id: body.consignment_id?.trim()||null, merchant_name,
    channel: body.channel, zone: hub.zone, concern_hub: body.concern_hub, issue_status: body.issue_status||'Open',
    issue_category: body.issue_category, issue_sub_category: body.issue_sub_category, issue_details: body.issue_details,
    kam_name, week: isoWeek(new Date(now)), priority_scale,
    kam_feedback_status: FEEDBACK_PENDING, feedback_due_at: windowEndFrom(now), feedback_justifications: 0, ops_issue_status: 'New', ops_status: 'Pending',
    cm_assigned: body.channel === 'MX' && String(kam_name || '').trim().toUpperCase() === 'CM',
    pick_due_at: null, pick_missed: false, pick_justifications: 0, pick_justify_due_at: null,
    regional_lead: hub.regional_lead, division: hub.division, duplicate_of, row_version: 1,
    route_hub: routes.hub, route_ir: routes.ir, route_central_sort: routes.central_sort, route_tnl: routes.tnl,
    mail_subject: routes.ir ? cleanMailSubject(body.mail_subject) : null,
    drive_link: null, attachment_name: null, // attachments removed; older rows keep their zip link
    ir_resolve_sla_days,
  };
  // Business Pick timing: a normal issue is picked automatically at raise. A CM-assigned issue waits for "CM picked".
  row.business_pick_time = row.cm_assigned ? null : now;
  if (row.cm_assigned) {
    row.pick_due_at = pickDeadline(now, priority_scale);
    row.pick_justify_due_at = pickJustifyDueFrom(row.pick_due_at);
    // Round-robin owner among active CM members (lib/cmAssign.js). Two raises at the same moment can get the same owner.
    const { data: cmMembers } = await sb.from('users_roles').select('email').eq('role', 'cm_member').eq('is_active', true);
    const { data: lastCm } = await sb.from('escalations').select('cm_owner_email').eq('cm_assigned', true).not('cm_owner_email', 'is', null).order('submitted_at', { ascending: false }).limit(1);
    row.cm_owner_email = nextCmOwner((cmMembers || []).map((m) => m.email), lastCm?.[0]?.cm_owner_email || null);
  }
  const { data, error } = await sb.from('escalations').insert(row).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await audit(sb, data.issue_id, 'create', null, data.issue_id, session.email, 'form');
  if (data.route_hub) await enqueueHubWrite(sb, data, sheetIdForZone(data.zone));
  if (data.route_ir) await enqueueIrWrite(sb, data, irSheetId());
  if (data.route_central_sort) await enqueueRouteWrite(sb, data, 'central_sort', sortTnlSheetId('central_sort'));
  if (data.route_tnl) await enqueueRouteWrite(sb, data, 'tnl', sortTnlSheetId('tnl'));
  // Bell + sound for CM members and CM leads when the issue is CM-assigned. Never blocks the response.
  await notifyNewCmIssue(sb, data);
  return NextResponse.json({ data, duplicate_warning }, { status: 201 });
}

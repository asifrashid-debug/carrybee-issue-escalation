// Raising one escalation (KAM or MX form). Shared by POST /api/escalations (one issue from the form) and
// POST /api/escalations/bulk-upload (the KAM bulk upload, one call per CSV row), so both apply exactly
// the same checks and write exactly the same row.
//
// createEscalation(sb, session, body, cache) returns { status, error } when the issue is refused, or
// { status: 201, data, duplicate_warning } when it is saved. `cache` (optional, one per request) keeps the
// validation config, hubs and category pairs between rows of a bulk upload; the rules do not change.
import { sheetIdForZone } from './sheets';
import { irSheetId } from './irSheet';
import { sortTnlSheetId } from './sortTnlRoutes.mjs';
import { enqueueHubWrite, enqueueIrWrite, enqueueRouteWrite } from './sheetQueue.mjs';
import { isoWeek } from './time';
import { lookupBusiness } from './business';
import { priorityForIssueType } from './priority';
import { windowEndFrom, FEEDBACK_PENDING } from './feedback';
import { pickDeadline, pickJustifyDueFrom } from './pickSla';
import { notifyNewCmIssue } from './notify';
import { nextCmOwner } from './cmAssign';
import { routesFromBody, routeError, cleanMailSubject } from './irEscalation.mjs';
import { routesForCategory, zoneSlaDays, kamTakesMerchant, kamParcelError } from './categoryRouting.mjs';
import { consignmentHubError } from './reescalationIdentity.mjs';

const refuse = (status, error) => ({ status, error });

async function audit(sb, issue_id, field, oldV, newV, actor, source) {
  await sb.from('audit_log').insert({ issue_id, field_name: field, old_value: oldV ? String(oldV) : null, new_value: newV ? String(newV) : null, actor_email: actor, source });
}

async function cached(cache, key, load) {
  if (!cache) return load();
  if (!cache.has(key)) cache.set(key, await load());
  return cache.get(key);
}

export async function createEscalation(sb, session, body, cache = null) {
  if (!body || typeof body !== 'object') return refuse(400, 'Form payload is not valid.');
  if (body.channel !== 'KAM' && body.channel !== 'MX') return refuse(400, 'Channel must be KAM or MX.');
  const isKam = body.channel === 'KAM';
  // Validation AC-03. KAM form: the Consignment ID is required, except for the Pickup Request
  // category, which has a merchant box and needs a Consignment ID or a merchant (as the MX form).
  const kamMerchant = isKam && kamTakesMerchant(body.issue_category);
  if (isKam) {
    const kamErr = kamParcelError(body.issue_category, body.consignment_id, body.merchant_name);
    if (kamErr) return refuse(400, kamMerchant ? kamErr : 'Consignment ID is required for KAM issues.');
  }
  if (!isKam && !body.consignment_id?.trim() && !body.merchant_name?.trim()) {
    return refuse(400, 'Consignment ID and Merchant Name cannot both be empty. Provide at least one.');
  }
  if (!body.issue_details || body.issue_details.trim().length < 20) {
    return refuse(400, 'Issue Details must be at least 20 characters.');
  }
  // Routing boxes as sent by the form. The sub category decides the final routes below.
  const requested = routesFromBody(body);
  // Consignment regex (configurable)
  const cfg = await cached(cache, 'cfg', async () => (await sb.from('app_config').select('value').eq('key', 'validation').single()).data);
  const re = cfg?.value?.consignment_id_regex;
  if (body.consignment_id?.trim() && re) {
    try { if (!new RegExp(re).test(body.consignment_id.trim().toUpperCase())) return refuse(400, `Consignment ID format invalid. Expected pattern ${re}`); } catch {}
  }
  // Hub must exist (no free text)
  const hub = await cached(cache, `hub:${body.concern_hub}`, async () => (await sb.from('hub_master').select('*').eq('hub_name', body.concern_hub).single()).data);
  if (!hub) return refuse(400, 'Concern Hub must be selected from Hub Master (no free text).');
  const identityError = consignmentHubError(body.consignment_id, body.concern_hub);
  if (identityError) return refuse(400, identityError);
  // Category and sub category must be an exact active pair from the requester list (category_master).
  const pair = await cached(cache, `pair:${body.issue_category}\u0000${body.issue_sub_category}`, async () => (await sb.from('category_master').select('issue_type, routing_sheet, sla_isd, sla_osd, sla_ctg').eq('side', 'requester').eq('is_active', true)
    .eq('category', body.issue_category || '').eq('sub_category', body.issue_sub_category || '').maybeSingle()).data);
  if (!pair) return refuse(400, 'Choose a category and sub category from the list.');
  // Routing: HUB, IR, Central Sort or TNL sub categories are locked to that box. Tech, Accounts and KAM: the responder ticks (at least one).
  const { routes, locked } = routesForCategory(pair.routing_sheet, requested);
  if (!locked) {
    const routeErr = routeError(routes);
    if (routeErr) return refuse(400, routeErr);
  }
  // IR resolve target: this sub category's SLA days for the hub's zone (blank = the default, set by the IR sheet).
  const ir_resolve_sla_days = zoneSlaDays(pair, hub.zone);
  // Priority is set by the sub category's issue type (Critical P1, Urgent P2, Regular P3). Client value is ignored.
  const priority_scale = priorityForIssueType(pair.issue_type);
  if (!priority_scale) return refuse(400, 'This sub category has no priority set. Contact admin.');
  // Business: a business ID or name is resolved to the business name. MX: the business also sets the KAM (no match -> 'CM').
  let merchant_name = body.merchant_name?.trim() || null;
  let kam_name = null; // KAM form: set from the signed-in account below. MX form: from the business.
  if (isKam) {
    kam_name = (session.display_name || '').trim() || session.email; // stored account name (users_roles.display_name)
    // KAM form captures a merchant only for Pickup Request. A business ID or name becomes the
    // business name when it matches; otherwise it is kept as typed. The KAM stays the signed-in account.
    if (!kamMerchant || !merchant_name) merchant_name = null;
    else {
      try {
        const biz = await lookupBusiness(sb, merchant_name);
        if (biz.found) merchant_name = biz.business_name;
      } catch (e) {
        return refuse(500, 'Business lookup failed. Try again.');
      }
    }
  } else {
    try {
      const biz = await lookupBusiness(sb, body.merchant_name);
      if (biz.found) merchant_name = biz.business_name;
      kam_name = biz.kam_name;
    } catch (e) {
      return refuse(500, 'Business lookup failed. Try again.');
    }
  }
  // Duplicate guard: open issue same consignment + category
  let duplicate_of = null, duplicate_warning = null;
  if (body.consignment_id?.trim()) {
    const { data: dup } = await sb.from('escalations').select('issue_id').eq('consignment_id', body.consignment_id.trim()).eq('issue_category', body.issue_category).neq('issue_status', 'Closed').limit(1);
    if (dup?.length) { duplicate_of = dup[0].issue_id; duplicate_warning = `Potential duplicate: open issue ${duplicate_of} with same Consignment ID + Category.`; }
  }
  const { data: idRow, error: idErr } = await sb.rpc('next_issue_id');
  if (idErr) return refuse(500, idErr.message);
  const now = new Date().toISOString();
  const row = {
    issue_id: idRow, submitted_at: now, email: session.email, consignment_id: body.consignment_id?.trim() || null, merchant_name,
    channel: body.channel, zone: hub.zone, concern_hub: body.concern_hub, issue_status: body.issue_status || 'Open',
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
  if (error) return refuse(500, error.message);
  // audit_log.source has a CHECK (form, tracker, sheet, system, admin, ...): a bulk-uploaded row is a form raise too.
  await audit(sb, data.issue_id, 'create', null, data.issue_id, session.email, 'form');
  if (data.route_hub) await enqueueHubWrite(sb, data, sheetIdForZone(data.zone));
  if (data.route_ir) await enqueueIrWrite(sb, data, irSheetId());
  if (data.route_central_sort) await enqueueRouteWrite(sb, data, 'central_sort', sortTnlSheetId('central_sort'));
  if (data.route_tnl) await enqueueRouteWrite(sb, data, 'tnl', sortTnlSheetId('tnl'));
  // Bell + sound for CM members and CM leads when the issue is CM-assigned. Never blocks the response.
  await notifyNewCmIssue(sb, data);
  return { status: 201, data, duplicate_warning };
}

// API 2 (Inbound CRM, read-only): database reads for app/api/crm/*. The Supabase client is passed in, so this
// module has no Next.js dependency and is tested with a fake client (tests/crmReadApi.test.mjs).
// Rules and shapes: lib/crmApi.mjs. Key check, rate limit and error responses: lib/crmHttp.js.
// Contract: docs/CRM-API-2-Escalations-Read.md.
import { indexCategories } from './categorySla.js';
import { readAllPages } from './pagination.mjs';
import {
  CRM_COLUMNS, encodeCursor, ilikeExact, keysetFilter, shapeFollowups, shapeHistory, shapeRecord, shapeReference,
} from './crmApi.mjs';

const SELECT = CRM_COLUMNS.join(',');
const CHUNK = 200; // issue IDs per .in() lookup, to keep request URLs short

async function slaIndex(sb) {
  const { data, error } = await sb.from('category_master')
    .select('category, sub_category, side, is_active, sla_isd, sla_osd, sla_ctg')
    .eq('side', 'requester').eq('is_active', true);
  if (error) throw new Error(`category_master: ${error.message}`);
  return indexCategories(data || []);
}

// issue_id -> external_id for the issues the CRM raised through API 1.
async function externalIdsFor(sb, issueIds) {
  const map = new Map();
  for (let i = 0; i < issueIds.length; i += CHUNK) {
    const { data, error } = await sb.from('mx_api_requests').select('external_id, issue_id').in('issue_id', issueIds.slice(i, i + CHUNK));
    if (error) throw new Error(`mx_api_requests: ${error.message}`);
    for (const r of data || []) if (r.issue_id) map.set(r.issue_id, r.external_id);
  }
  return map;
}

// GET /api/crm/escalations: one page, oldest updated_at first, then issue_id (spec section 4).
export async function listEscalations(sb, q, now = new Date()) {
  let issueIds = q.issueIds || null;
  if (q.externalIds) {
    const { data, error } = await sb.from('mx_api_requests').select('external_id, issue_id').in('external_id', q.externalIds);
    if (error) throw new Error(`mx_api_requests: ${error.message}`);
    const found = (data || []).map((r) => r.issue_id).filter(Boolean);
    issueIds = issueIds ? issueIds.filter((id) => found.includes(id)) : found;
  }
  const empty = { data: [], has_more: false, next_cursor: null, server_time: now.toISOString() };
  if (issueIds && issueIds.length === 0) return empty;

  let query = sb.from('escalations').select(SELECT)
    .order('updated_at', { ascending: true })
    .order('issue_id', { ascending: true })
    .limit(q.limit + 1);
  if (issueIds) query = query.in('issue_id', issueIds);
  if (q.updatedSince) query = query.gte('updated_at', q.updatedSince);
  if (q.cursor) query = query.or(keysetFilter(q.cursor));
  if (q.reporterEmail) query = query.ilike('email', ilikeExact(q.reporterEmail));
  if (q.consignmentId) query = query.ilike('consignment_id', ilikeExact(q.consignmentId));
  if (q.channel) query = query.eq('channel', q.channel);
  if (q.zone) query = query.eq('zone', q.zone);
  if (q.issue_status) query = query.eq('issue_status', q.issue_status);
  if (q.submittedFrom) query = query.gte('submitted_at', q.submittedFrom.iso);
  if (q.submittedTo) query = q.submittedTo.exclusive ? query.lt('submitted_at', q.submittedTo.iso) : query.lte('submitted_at', q.submittedTo.iso);
  if (!q.includeArchived) query = query.eq('is_archived', false);

  const { data, error } = await query;
  if (error) throw new Error(`escalations: ${error.message}`);
  const rows = data || [];
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  if (!page.length) return empty;

  const [index, external] = await Promise.all([slaIndex(sb), externalIdsFor(sb, page.map((r) => r.issue_id))]);
  const nowMs = now.getTime();
  const last = page[page.length - 1];
  return {
    data: page.map((r) => shapeRecord(r, { externalId: external.get(r.issue_id) || null, slaIndex: index, nowMs })),
    has_more: hasMore,
    next_cursor: hasMore ? encodeCursor(last) : null,
    server_time: now.toISOString(),
  };
}

// GET /api/crm/escalations/{issue_id}: the record, its history and follow-ups (spec section 5). null = not found.
export async function getEscalation(sb, issueId, now = new Date()) {
  const { data: row, error } = await sb.from('escalations').select(SELECT).eq('issue_id', issueId).maybeSingle();
  if (error) throw new Error(`escalations: ${error.message}`);
  if (!row) return null;
  const [index, external, audit, followups] = await Promise.all([
    slaIndex(sb),
    externalIdsFor(sb, [issueId]),
    readAllPages((from, to) => sb.from('audit_log')
      .select('id, field_name, old_value, new_value, source, created_at')
      .eq('issue_id', issueId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)),
    sb.from('followups').select('level, done_at').eq('issue_id', issueId),
  ]);
  if (followups.error) throw new Error(`followups: ${followups.error.message}`);
  return {
    data: shapeRecord(row, { externalId: external.get(issueId) || null, slaIndex: index, nowMs: now.getTime() }),
    history: shapeHistory(audit.rows),
    followups: shapeFollowups(followups.data || []),
  };
}

// GET /api/crm/reference: hubs and active requester category pairs (spec section 8).
export async function getReference(sb, now = new Date()) {
  const [hubs, pairs] = await Promise.all([
    readAllPages((from, to) => sb.from('hub_master').select('hub_name, zone, division').order('hub_name').range(from, to)),
    readAllPages((from, to) => sb.from('category_master').select('category, sub_category, issue_type, is_active')
      .eq('side', 'requester').eq('is_active', true).order('category').order('sub_category').range(from, to)),
  ]);
  return shapeReference(hubs.rows, pairs.rows, now);
}

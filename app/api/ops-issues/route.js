import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { supabaseOsdAdmin } from '../../../lib/supabaseOsd';
import { requireUser } from '../../../lib/session';
import { canOpenTab } from '../../../lib/access';
import { visibleOpsIssues, canEditKamFeedback, withHubZone, opsKamPatterns, withOpsSource } from '../../../lib/opsIssues.mjs';
import { canManageOpsLifecycle, canProvideOpsFeedback, withOpsDeadlines } from '../../../lib/opsLifecycle.mjs';
import { fetchAll, sourceIds } from '../../../lib/opsIssueSync';
import { listView, listCounts, raisedRefs, inRaisedRange } from '../../../lib/opsListView.mjs';
import { resolveRange, rangeBounds } from '../../../lib/dateRange';
import { withOpsPeople } from '../../../lib/opsPeople.mjs';
import { getOpsIssuesCache, setOpsIssuesCache } from '../../../lib/opsIssuesCache.js';
export const dynamic = 'force-dynamic';

const OSD_SPREADSHEET_ID = '10gHOAFJYA8jL7ykbhYUiBu-YsixOnmzJ3v5UbwNpK7g';
const COLS = 'sheet_spreadsheet_id,issue_id,consignment_id,merchant_name,issue_category,issue_sub_category,hub_feedback,hub_name,kam_name,issue_status,validation,kam_feedback,updated_at,raised_at,pick_due_at,picked_at,picked_by,in_progress_at,resolve_due_at,closed_at,closed_by,validated_at,validated_by';

// The viewer's visible rows are cached briefly so the list, filters and badge
// share reads. Mutations clear this cache, and ?fresh=1 bypasses it across
// serverless instances immediately after a save.
const PEOPLE_CHUNK = 200;

// MX issues keep the raiser and CM owner on escalations. Join only the people
// needed by the visible Ops rows, in batches, so cards and drawers share one shape.
async function withPeople(sb, osd, rows) {
  const ids = [...new Set((rows || []).map((row) => row.issue_id).filter(Boolean))];
  if (!ids.length) return rows || [];
  const escalations = [];
  for (let i = 0; i < ids.length; i += PEOPLE_CHUNK) {
    const { data, error } = await sb.from('escalations')
      .select('issue_id,email,channel,cm_owner_email')
      .in('issue_id', ids.slice(i, i + PEOPLE_CHUNK));
    if (error) throw new Error(`escalations: ${error.message}`);
    escalations.push(...(data || []));
  }

  // OSD-only rows may not exist in the primary escalation table. Their mirror
  // still carries the MX reporter, but not the CM owner, so CM falls back to the
  // queue unless the primary row above supplied an owner.
  const found = new Set(escalations.map((row) => row.issue_id));
  const missing = ids.filter((id) => !found.has(id));
  if (osd && missing.length) {
    for (let i = 0; i < missing.length; i += PEOPLE_CHUNK) {
      const { data, error } = await osd.from('osd_escalations')
        .select('issue_id,email,channel')
        .in('issue_id', missing.slice(i, i + PEOPLE_CHUNK));
      if (error) throw new Error(`osd_escalations: ${error.message}`);
      escalations.push(...(data || []));
    }
  }

  const emails = [...new Set(escalations
    .flatMap((row) => [row.email, row.cm_owner_email])
    .map((email) => String(email || '').trim().toLowerCase())
    .filter(Boolean))];
  const users = [];
  for (let i = 0; i < emails.length; i += PEOPLE_CHUNK) {
    const { data, error } = await sb.from('users_roles')
      .select('email,display_name')
      .in('email', emails.slice(i, i + PEOPLE_CHUNK));
    if (error) throw new Error(`users_roles: ${error.message}`);
    users.push(...(data || []));
  }
  return withOpsPeople(rows, escalations, users);
}

// The Ops Issues the viewer may see, with zone and source. The visibility rule is applied here, in full.
async function visibleRows(user) {
  const sb = supabaseAdmin();
  const pats = opsKamPatterns(user);
  let rows = [];
  if (!(pats && pats.length === 0)) {
    rows = await fetchAll(() => {
      let q = sb.from('ops_issues').select(COLS).not('kam_name', 'is', null)
        // OSD Ops Issues rows now live in the dedicated project; avoid returning stale duplicates here.
        .or(`sheet_spreadsheet_id.is.null,sheet_spreadsheet_id.neq.${OSD_SPREADSHEET_ID}`);
      if (pats) q = q.or(pats.map((p) => `kam_name.ilike.${p}`).join(','));
      return q.order('issue_id');
    });
  }

  // OSD records are mirrored one-way and remain read-only in this app route.
  const osd = process.env.OSD_SUPABASE_URL && process.env.OSD_SUPABASE_SERVICE_ROLE_KEY
    ? supabaseOsdAdmin()
    : null;
  if (!(pats && pats.length === 0) && osd) {
    const osdRows = await fetchAll(() => {
      let q = osd.from('osd_ops_issues')
        .select('issue_id,raised_at,consignment_id,merchant_name,issue_category,issue_sub_category,hub_feedback,hub_name,kam_name,issue_status,validation,kam_feedback,picked_at,resolved_at,source_spreadsheet_id,source_row_number,last_received_at,is_deleted')
        .eq('is_deleted', false).not('kam_name', 'is', null);
      if (pats) q = q.or(pats.map((p) => `kam_name.ilike.${p}`).join(','));
      return q.order('issue_id');
    });
    rows.push(...osdRows.map((r) => {
      const raised = r.raised_at ? new Date(r.raised_at).getTime() : null;
      const status = String(r.issue_status || '');
      const closed = ['Resolved', 'Not Resolved'].includes(status) ? (r.resolved_at || null) : null;
      return {
        ...r,
        zone: 'OSD',
        sheet_spreadsheet_id: r.source_spreadsheet_id,
        sheet_row_number: r.source_row_number,
        updated_at: r.last_received_at,
        resolve_due_at: raised == null ? null : new Date(raised + 24 * 60 * 60 * 1000).toISOString(),
        closed_at: closed,
        _osd_read_only: true,
      };
    }));
  }

  // Zone comes from hub_master (not stored on ops_issues). Inactive hubs are included so older issues keep their zone.
  const hubs = await fetchAll(() => sb.from('hub_master').select('hub_name,zone').order('hub_name'));
  // Pick and KAM feedback deadlines are worked out from the timestamps (1 office hour each, 12:00-20:00 Dhaka).
  const zonedRows = withHubZone(rows, hubs).map((row) => withOpsDeadlines(row._osd_read_only ? { ...row, zone: 'OSD' } : row));
  const peopleRows = await withPeople(sb, osd, visibleOpsIssues(user, zonedRows));
  return withOpsSource(peopleRows, {
    ...sourceIds(),
    OSD: process.env.SHEET_OSD || OSD_SPREADSHEET_ID,
  });
}

// GET /api/ops-issues?source=all|hub|ir|sort|tnl&filter=all|pick|open|closed|overdue&q=...&sort=newest|oldest&size=100&from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns one page of the viewer's issues, the counts for every tab, and the Raised references for the badges.
// from/to (Dhaka days, either may be blank) limit the list and the counts to issues raised in that range.
// The Raised references ignore the range, so the badges always count every new issue.
export async function GET(req) {
  const { user, response } = await requireUser();
  if (response) return response;
  if (!canOpenTab(user.role, 'kam_issues')) return NextResponse.json({ error: 'Your role cannot open this tab' }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const fresh = searchParams.get('fresh') === '1';
  const key = String(user.email || '').toLowerCase();
  let rows;
  try {
    const hit = fresh ? null : getOpsIssuesCache(key);
    if (hit) {
      rows = hit;
    } else {
      rows = await visibleRows(user);
      setOpsIssuesCache(key, rows);
    }
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }

  const now = new Date();
  const bounds = rangeBounds(resolveRange({ key: 'custom', from: searchParams.get('from') || '', to: searchParams.get('to') || '' }));
  const ranged = bounds ? rows.filter((i) => inRaisedRange(i, bounds)) : rows;
  const view = listView(ranged, {
    source: searchParams.get('source') || 'all',
    filter: searchParams.get('filter') || 'all',
    q: String(searchParams.get('q') || '').slice(0, 200),
    sort: searchParams.get('sort') || 'newest',
    size: searchParams.get('size'),
  }, now);
  const issues = view.issues.map((i) => {
    const namedOwner = canEditKamFeedback(user, i);
    return {
      ...i,
      can_edit: !i._osd_read_only && namedOwner && canProvideOpsFeedback(i),
      can_manage: !i._osd_read_only && namedOwner && canManageOpsLifecycle(i),
    };
  });
  return NextResponse.json({
    issues,
    total: view.total,
    counts: listCounts(ranged, now),
    raised: raisedRefs(rows),
    viewer: user.email,
    generated_at: now.toISOString(),
  });
}

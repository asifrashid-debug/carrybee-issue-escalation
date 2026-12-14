import { after, NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser } from '../../../../lib/session';
import { canOpenTab } from '../../../../lib/access';
import { parseBulkBody, planBulkItem } from '../../../../lib/opsBulk.mjs';
import { applyBulkIssueChanges } from '../../../../lib/opsIssueSync';
import { mirrorOpsIssuesToOsdQueued } from '../../../../lib/opsMirror.mjs';
import { invalidateOpsIssuesCache } from '../../../../lib/opsIssuesCache.js';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Same columns as the single-issue PATCH route, so each plan sees the same facts.
const ISSUE_COLS = 'issue_id,kam_name,issue_status,validation,kam_feedback,validated_at,validated_by,raised_at,pick_due_at,picked_at,picked_by,in_progress_at,resolve_due_at,closed_at,closed_by,sheet_spreadsheet_id,sheet_row_number,sla_projection_enabled_at';

const fail = (status, error) => NextResponse.json({ error }, { status });

// POST /api/ops-issues/bulk — Ops-KAM bulk actions, up to OPS_BULK_MAX (100) issues at a time:
//   { issue_ids, action: 'pick' }        Raised -> Picked
//   { issue_ids, action: 'resolve' }     In Progress -> Resolved
//   { issue_ids, validation: 'Valid' }   one validation for all (after the pick)
//   { issue_ids, kam_feedback: '...' }   one feedback text for all (after the pick)
// Each issue gets the single-issue rule (lib/opsBulk.mjs): only the KAM it is named to can write, admin is
// read-only. Issues that do not qualify are skipped with a reason. The DB is claimed first, then each sheet is
// written in one batch; a sheet failure restores the DB (lib/opsIssueSync.js applyBulkIssueChanges).
export async function POST(req) {
  const { user, response } = await requireUser();
  if (response) return response;
  if (!canOpenTab(user.role, 'kam_issues')) return fail(403, 'Your role cannot open this tab');
  if (user.role === 'admin') return fail(403, 'Admin is read-only on Ops-KAM issues');
  const parsed = parseBulkBody(await req.json().catch(() => null));
  if (parsed.error) return fail(400, parsed.error);

  const { data: rows, error } = await supabaseAdmin().from('ops_issues')
    .select(ISSUE_COLS).in('issue_id', parsed.ids);
  if (error) return fail(500, error.message);

  const byId = new Map((rows || []).map((r) => [r.issue_id, r]));
  const now = new Date();
  const items = [];
  const skipped = [];
  for (const id of parsed.ids) {
    const issue = byId.get(id) || null;
    const plan = planBulkItem(issue, parsed, user, now);
    if (plan.skip) { skipped.push({ issue_id: id, reason: plan.skip }); continue; }
    items.push({ issue, ...plan });
  }

  let result = { updated: [], skipped: [], failed: [] };
  if (items.length) {
    try {
      result = await applyBulkIssueChanges(items);
    } catch (e) {
      return fail(502, 'Save failed: ' + e.message);
    }
  }

  const updatedIds = result.updated.map((u) => u.issue_id);
  if (updatedIds.length) {
    invalidateOpsIssuesCache();
    // Best-effort, after the response; the scheduled sync retries any failure.
    after(async () => {
      try { await mirrorOpsIssuesToOsdQueued(updatedIds); } catch (e) { console.error('Ops Issues OSD bulk mirror failed:', e.message); }
    });
  }
  return NextResponse.json({
    kind: parsed.kind,
    updated: result.updated,
    skipped: [...skipped, ...result.skipped],
    failed: result.failed,
  });
}

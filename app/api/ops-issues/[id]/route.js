import { after, NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { requireUser } from '../../../../lib/session';
import { canOpenTab } from '../../../../lib/access';
import { canEditKamFeedback, cleanKamFeedback } from '../../../../lib/opsIssues.mjs';
import { applyAction, applyValidation, requirePickedForFeedback } from '../../../../lib/opsLifecycle.mjs';
import { saveKamFeedback, saveValidationAndKamFeedback, applyLifecycle, applyValidationChange, OpsError } from '../../../../lib/opsIssueSync';
import { mirrorOpsIssueToOsdQueued } from '../../../../lib/opsMirror.mjs';
import { invalidateOpsIssuesCache } from '../../../../lib/opsIssuesCache.js';
export const dynamic = 'force-dynamic';

const ISSUE_COLS = 'issue_id,kam_name,issue_status,validation,kam_feedback,validated_at,validated_by,raised_at,pick_due_at,picked_at,picked_by,in_progress_at,resolve_due_at,closed_at,closed_by,sheet_spreadsheet_id,sheet_row_number,sla_projection_enabled_at';

const fail = (status, error) => NextResponse.json({ error }, { status });

// The source sheet and DB are already consistent when this runs. The OSD copy
// is best-effort and the scheduled sync retries failures, so it must not delay
// the KAM's response.
function mirrorAfterResponse(issueId) {
  after(async () => {
    try { await mirrorOpsIssueToOsdQueued(issueId); } catch (e) { console.error('Ops Issues OSD mirror failed:', e.message); }
  });
}

function saved(issue, patch) {
  invalidateOpsIssuesCache();
  mirrorAfterResponse(issue.issue_id);
  return NextResponse.json({ issue_id: issue.issue_id, ...patch });
}

// One lifecycle action per request, or validation and KAM feedback together:
//   { action: 'pick' | 'start' | 'resolve' | 'not_resolved' }  status change
//   { validation: 'Valid' | 'Invalid' | 'Duplicate' | 'No proper info' }
//   { kam_feedback: '...' }  free text
//   { validation: '...', kam_feedback: '...' }  the tracker's combined save
// Only the KAM the issue is named to can write. Admin is read-only.
// Next 15+ route params are a Promise: read them with await (as the escalation routes do).
export async function PATCH(req, ctx) {
  const { id } = await ctx.params;
  const { user, response } = await requireUser();
  if (response) return response;
  if (!canOpenTab(user.role, 'kam_issues')) return fail(403, 'Your role cannot open this tab');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return fail(400, 'Send a JSON body');
  const kinds = ['action', 'validation', 'kam_feedback'].filter((k) => Object.prototype.hasOwnProperty.call(body, k));
  if (kinds.length === 0) return fail(400, 'Send action, validation, kam_feedback, or validation and kam_feedback together');
  if (kinds.includes('action') && kinds.length !== 1) return fail(400, 'A lifecycle action cannot be combined with validation or KAM feedback');

  const { data: issue, error } = await supabaseAdmin().from('ops_issues')
    .select(ISSUE_COLS).eq('issue_id', id).maybeSingle();
  if (error) return fail(500, error.message);
  if (!issue) return fail(404, 'Issue not found');
  if (!canEditKamFeedback(user, issue)) return fail(403, 'This issue is not named to you');

  const now = new Date();
  try {
    if (kinds.includes('action')) {
      const plan = applyAction(issue, body.action, user.email, now);
      if (plan.error) return fail(plan.status, plan.error);
      const patch = await applyLifecycle(issue, plan);
      return saved(issue, patch);
    }

    // Validation and feedback both stay locked until the issue is picked.
    const pickRequired = requirePickedForFeedback(issue);
    if (pickRequired) return fail(pickRequired.status, pickRequired.error);

    const validationPlan = kinds.includes('validation')
      ? applyValidation(issue, body.validation, user.email, now)
      : null;
    if (validationPlan?.error) return fail(validationPlan.status, validationPlan.error);

    const parsed = kinds.includes('kam_feedback') ? cleanKamFeedback(body.kam_feedback) : null;
    if (parsed?.error) return fail(400, parsed.error);

    if (validationPlan && parsed) {
      const patch = await saveValidationAndKamFeedback(issue, validationPlan, parsed.value);
      return saved(issue, patch);
    }
    if (validationPlan) {
      const patch = await applyValidationChange(issue, validationPlan);
      return saved(issue, patch);
    }
    await saveKamFeedback(issue, parsed.value);
    return saved(issue, { kam_feedback: parsed.value });
  } catch (e) {
    if (e instanceof OpsError) return fail(e.status, e.message);
    return fail(502, 'Save failed: ' + e.message);
  }
}

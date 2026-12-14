// Ops-KAM bulk actions: Pick, Validation, KAM feedback and Resolve on many issues at once.
// Pure rules, no network or DB calls. Used by the bulk route (app/api/ops-issues/bulk/route.js),
// the bulk sheet writer (lib/opsIssueSync.js applyBulkIssueChanges) and the Ops-KAM list (components/KamIssues.js).
//
// Each issue goes through the same rule as the single-issue PATCH route:
//   pick:        Raised -> Picked                   (named KAM only)
//   resolve:     In Progress -> Resolved            (named KAM only)
//   validation:  one of VALIDATIONS, after the pick  (a Picked issue moves to In Progress, as a single save does)
//   kam_feedback: free text, after the pick          (a Picked issue moves to In Progress, as a single save does)
// Issues that do not qualify are skipped with a reason; the rest are saved.

import { applyAction, applyValidation, requirePickedForFeedback, feedbackStartPatch, canManageOpsLifecycle, canProvideOpsFeedback, VALIDATIONS } from './opsLifecycle.mjs';
import { canEditKamFeedback, cleanKamFeedback, L } from './opsIssues.mjs';

// One full list page (OPS_PAGE_SIZE in components/KamIssues.js), so Select all covers the page.
export const OPS_BULK_MAX = 100;

// kind -> button label, the verb for the result line, and the status an issue must have (null: any picked status).
export const OPS_BULK_KINDS = Object.freeze({
  pick: { label: 'Pick', done: 'picked', needs: 'Raised' },
  validation: { label: 'Validation', done: 'validated', needs: null },
  kam_feedback: { label: 'KAM feedback', done: 'given feedback', needs: null },
  resolve: { label: 'Resolve', done: 'resolved', needs: 'In Progress' },
});

// Whether an issue row from GET /api/ops-issues (with can_manage / can_edit) qualifies for a bulk kind.
// The list uses this for the counts on the buttons; the server re-checks every issue.
export function bulkEligible(issue, kind) {
  if (!issue) return false;
  if (kind === 'pick') return Boolean(issue.can_manage) && issue.issue_status === 'Raised';
  if (kind === 'resolve') return Boolean(issue.can_manage) && issue.issue_status === 'In Progress';
  if (kind === 'validation' || kind === 'kam_feedback') return Boolean(issue.can_edit);
  return false;
}

// A row gets a checkbox when at least one bulk action could apply to it.
export function bulkSelectable(issue) {
  return Object.keys(OPS_BULK_KINDS).some((k) => bulkEligible(issue, k));
}

// Skip or failure reasons grouped for one message line: "Pick it first (2), Already Valid (1)".
export function reasonSummary(list = []) {
  const counts = new Map();
  for (const { reason } of list) counts.set(reason, (counts.get(reason) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} (${n})`).join(', ');
}

// Reads the request body: { issue_ids, action: 'pick' | 'resolve' } or { issue_ids, validation } or { issue_ids, kam_feedback }.
// Returns { error } or { ids, kind, value }.
export function parseBulkBody(body) {
  if (!body || typeof body !== 'object') return { error: 'Send a JSON body' };
  const ids = [...new Set((Array.isArray(body.issue_ids) ? body.issue_ids : [])
    .map((v) => String(v ?? '').trim()).filter(Boolean))];
  if (!ids.length) return { error: 'Select at least one issue.' };
  if (ids.length > OPS_BULK_MAX) return { error: `Select up to ${OPS_BULK_MAX} issues at a time.` };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const kinds = ['action', 'validation', 'kam_feedback'].filter(has);
  if (kinds.length !== 1) return { error: 'Send one of: action (pick or resolve), validation, or kam_feedback.' };
  if (kinds[0] === 'action') {
    if (body.action !== 'pick' && body.action !== 'resolve') return { error: 'Bulk action must be pick or resolve.' };
    return { ids, kind: body.action, value: null };
  }
  if (kinds[0] === 'validation') {
    const v = String(body.validation ?? '').trim();
    if (!VALIDATIONS.includes(v)) return { error: `Validation must be one of: ${VALIDATIONS.join(', ')}` };
    return { ids, kind: 'validation', value: v };
  }
  const parsed = cleanKamFeedback(body.kam_feedback);
  if (parsed.error) return { error: parsed.error };
  if (!parsed.value) return { error: 'Write the KAM feedback to save on the selected issues.' };
  return { ids, kind: 'kam_feedback', value: parsed.value };
}

// The change for one issue, or { skip: reason }.
// Returns { guard, patch, rollback, cells } in the shape applyIssueChange uses:
//   guard: { col, value } that must still hold when the DB row is claimed (or null).
export function planBulkItem(issue, { kind, value }, user, now = new Date()) {
  if (!issue) return { skip: 'Not found' };
  if (!canEditKamFeedback(user, issue)) return { skip: 'Not named to you' };
  if (kind === 'pick' || kind === 'resolve') {
    if (!canManageOpsLifecycle(issue)) return { skip: `Already ${String(issue.issue_status || 'closed').toLowerCase()}` };
    const plan = applyAction(issue, kind, user.email, now);
    if (plan.error) {
      return { skip: kind === 'pick' ? `Already ${String(issue.issue_status || '').toLowerCase()}` : `Is ${issue.issue_status || 'not raised'} (Resolve needs In Progress)` };
    }
    return { guard: { col: 'issue_status', value: plan.from }, patch: plan.patch, rollback: plan.rollback, cells: plan.cells };
  }
  if (!canProvideOpsFeedback(issue)) return { skip: 'Pick it first' };
  if (requirePickedForFeedback(issue)) return { skip: 'Pick it first' };

  let patch;
  let rollback;
  let cells;
  if (kind === 'validation') {
    const plan = applyValidation(issue, value, user.email, now);
    if (plan.error) return { skip: plan.error };
    if (issue.validation === value) return { skip: `Already ${value}` };
    ({ patch, rollback, cells } = plan);
  } else if (kind === 'kam_feedback') {
    if (String(issue.kam_feedback ?? '').trim() === value) return { skip: 'Same feedback already saved' };
    patch = { kam_feedback: value };
    rollback = { kam_feedback: issue.kam_feedback ?? null };
    cells = { [L.kam_feedback]: value };
  } else {
    return { skip: 'Unknown bulk action' };
  }
  // A content save on a Picked issue starts it, exactly as the single save does.
  const start = feedbackStartPatch(issue, true, now);
  if (start) {
    patch = { ...patch, ...start.patch };
    rollback = { ...rollback, ...start.rollback };
    cells = { ...cells, ...start.cells };
  }
  return { guard: start ? { col: 'issue_status', value: 'Picked' } : null, patch, rollback, cells };
}

// One result line, e.g. "12 picked · 3 skipped · 1 failed".
export function bulkSummary(kind, { updated = [], skipped = [], failed = [] } = {}) {
  const parts = [`${updated.length} ${OPS_BULK_KINDS[kind]?.done || 'updated'}`];
  if (skipped.length) parts.push(`${skipped.length} skipped`);
  if (failed.length) parts.push(`${failed.length} failed`);
  return parts.join(' · ');
}

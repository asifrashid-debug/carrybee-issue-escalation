// "CM picked" on a CM-assigned MX issue: one rule for the single pick (POST /api/escalations/[id]/pick)
// and the CM lead's bulk pick (POST /api/escalations/bulk-pick). Pure: no DB or network.
// Sets Business Pick timing only. The Ops "issue picked" column (issue_pick_time, ops_issue_status) is for the
// Ops end and is not changed. An issue assigned to 'CM' (no KAM found) takes the picker's name as its KAM.
import { cmPickBlock } from './pickSla.js';
import { canPick } from './roles.js';

// The row's CM picked button: shown to whoever may pick the issue (lib/roles.js canPick), and kept, disabled,
// once the issue is picked. Returns null (no button), 'open' (can press) or 'picked' (disabled).
export function cmPickButtonState(user, esc) {
  if (!esc) return null;
  if (!esc.business_pick_time) return canPick(user, esc) ? 'open' : null;
  return canPick(user, { ...esc, business_pick_time: null }) ? 'picked' : null;
}

// Who may bulk pick: the CM lead and admin (the roles that may pick any CM issue).
export const BULK_PICK_ROLES = ['cm_lead', 'admin'];
export function canBulkPick(user) {
  return !!user && BULK_PICK_ROLES.includes(user.role);
}

// Returns { status, error } when the pick is not allowed, or { patch, audit, takesKam } to write.
export function planCmPick(user, cur, nowIso = new Date().toISOString()) {
  const blocked = cmPickBlock(user, cur);
  if (blocked) return blocked;
  const takesKam = String(cur.kam_name || '').trim().toUpperCase() === 'CM';
  const pickerName = String(user.display_name || '').trim() || user.email;
  const patch = {
    business_pick_time: nowIso,
    row_version: (cur.row_version || 1) + 1,
    pick_missed: new Date(nowIso) > new Date(cur.pick_due_at), // late pick -> justification required
  };
  if (takesKam) patch.kam_name = pickerName;
  const audit = [
    { issue_id: cur.issue_id, field_name: 'business_pick_time', old_value: null, new_value: nowIso, actor_email: user.email },
    ...(takesKam ? [{ issue_id: cur.issue_id, field_name: 'kam_name', old_value: cur.kam_name, new_value: pickerName, actor_email: user.email }] : []),
  ];
  return { patch, audit, takesKam };
}

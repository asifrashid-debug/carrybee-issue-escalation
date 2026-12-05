// People shown on Ops-KAM cards and drawers for MX-raised issues.
// Pure mapping: the API supplies the matching escalations and users_roles rows.

const norm = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();

function initials(name) {
  const parts = String(name || '').trim().split(/[\s@._-]+/).filter(Boolean).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase()).join('') || '—';
}

function displayName(email, usersByEmail) {
  const clean = String(email || '').trim();
  if (!clean) return '';
  return String(usersByEmail.get(clean.toLowerCase()) || '').trim() || clean;
}

export function withOpsPeople(issues = [], escalations = [], users = []) {
  // The primary escalation is authoritative when the same issue is also mirrored
  // in the OSD project. Later sources only fill gaps.
  const escByIssue = new Map();
  for (const row of escalations || []) {
    if (row?.issue_id && !escByIssue.has(row.issue_id)) escByIssue.set(row.issue_id, row);
  }
  const usersByEmail = new Map((users || []).map((row) => [String(row.email || '').trim().toLowerCase(), row.display_name]));

  return (issues || []).map((issue) => {
    const esc = escByIssue.get(issue.issue_id) || null;
    const channel = esc?.channel || issue.channel || null;
    const isMx = norm(channel) === 'mx';
    const isCm = norm(issue.kam_name) === 'cm';
    const cmEmail = String(esc?.cm_owner_email || '').trim();
    const assignedName = isCm
      ? (cmEmail ? displayName(cmEmail, usersByEmail) : 'CM queue')
      : String(issue.kam_name || '').trim();
    const assignedTo = assignedName ? {
      name: assignedName,
      label: isCm ? (cmEmail ? 'CM owner' : 'CM queue') : 'KAM owner',
      role: isCm ? 'CM' : 'KAM',
      email: isCm ? (cmEmail || null) : null,
      initials: initials(assignedName),
    } : null;

    const raisedEmail = String(esc?.email || '').trim();
    const raisedName = displayName(raisedEmail, usersByEmail);
    const raisedBy = raisedName ? {
      name: raisedName,
      label: isMx ? 'MX Team' : 'Reporter',
      role: isMx ? 'MX' : null,
      email: raisedEmail,
      initials: initials(raisedName),
    } : null;

    return {
      ...issue,
      channel,
      raised_by: raisedBy?.name || null,
      raised_by_email: raisedBy?.email || null,
      assigned_to: assignedTo?.name || null,
      assigned_to_role: assignedTo?.role || null,
      assigned_to_email: assignedTo?.email || null,
      routing: isMx && raisedBy && assignedTo ? { raisedBy, assignedTo } : null,
    };
  });
}

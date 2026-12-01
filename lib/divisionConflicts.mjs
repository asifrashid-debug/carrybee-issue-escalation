import { PULL_FIELDS, isoMinutes } from './divisionPull.mjs';

const PULL_FIELD_SET = new Set(PULL_FIELDS.map((p) => p.field));

// Field-level DB changes after one sheet baseline. The webhook uses this to avoid
// treating an unrelated DB edit as a conflict on every division response.
export async function loadIssueFieldChanges(sb, issueId, sinceIso) {
  const { data, error } = await sb.from('audit_log')
    .select('field_name, created_at, source')
    .eq('issue_id', issueId)
    .gt('created_at', sinceIso)
    .order('created_at', { ascending: true });
  if (error) throw error;

  const fields = new Map();
  const baselineMinutes = isoMinutes(sinceIso);
  for (const row of data || []) {
    // Mirror receipts audit a sheet write; they are not DB field changes and must not become
    // evidence for a later overwrite or block a division response.
    if (row.source === 'division_refresh') continue;
    // AE has minute precision, so changes inside the baseline minute are not newer.
    if (PULL_FIELD_SET.has(row.field_name) && isoMinutes(row.created_at) > baselineMinutes) {
      fields.set(row.field_name, row.created_at);
    }
  }
  return fields;
}

// Batch version for the polling pull. Each issue has its own AE baseline, so the
// query starts at the earliest baseline and rows are filtered again per issue.
export async function loadDivisionFieldChanges(sb, sinceByIssue) {
  const entries = [...sinceByIssue.entries()].filter(([id, since]) => id && since);
  const out = new Map(entries.map(([id]) => [id, new Map()]));
  if (!entries.length) return out;

  const earliest = entries.reduce((min, [, since]) => (
    Date.parse(since) < Date.parse(min) ? since : min
  ), entries[0][1]);
  const ids = entries.map(([id]) => id);

  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.from('audit_log')
      .select('issue_id, field_name, created_at, source')
      .in('issue_id', ids.slice(i, i + 200))
      .gt('created_at', earliest)
      .order('created_at', { ascending: true });
    if (error) throw error;

    for (const row of data || []) {
      if (row.source === 'division_refresh') continue;
      const since = sinceByIssue.get(row.issue_id);
      if (!since || !PULL_FIELD_SET.has(row.field_name)) continue;
      if (isoMinutes(row.created_at) > isoMinutes(since)) {
        out.get(row.issue_id)?.set(row.field_name, row.created_at);
      }
    }
  }
  return out;
}

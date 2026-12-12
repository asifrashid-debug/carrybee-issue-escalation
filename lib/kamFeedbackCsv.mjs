// Admin & Masters → KAM Feedback: export the issues still waiting for KAM feedback as a CSV,
// then upload the same file with the "New KAM Feedback" column filled in.
// Pure functions only (no database or network), so the rules can be tested directly.
//
// Rules:
// - The export lists every live (not archived) issue whose KAM feedback is Pending, one row per issue.
// - The upload is matched by Issue ID. Only the Issue ID and New KAM Feedback columns are read;
//   every other column is context for the person filling the file and is ignored.
// - A blank New KAM Feedback (or "Pending") leaves the issue as it is.
// - Only issues that are still Pending are changed. An issue that already has feedback is skipped,
//   so an old file uploaded twice cannot overwrite feedback a KAM gave in the meantime.
// - The write is the same as a feedback save in the tracker: Resolved and Auto Resolved close the
//   issue, the other outcomes leave it open (or reopen a Closed one), each change is audited.
import { FEEDBACK_OUTCOMES, FEEDBACK_PENDING, isResolvedFeedback } from './feedback.js';

export const NEW_FEEDBACK_HEADER = 'New KAM Feedback';
export const MAX_UPLOAD_ROWS = 5000;
// Byte-order mark: first character of the export so Excel reads Bangla text as UTF-8.
export const BOM = String.fromCharCode(0xFEFF);

const dhaka = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 6 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
};

// [header, value(row)] in file order. The last column is the one to fill in.
export const EXPORT_COLUMNS = [
  ['Issue ID', (r) => r.issue_id],
  ['Consignment ID', (r) => r.consignment_id],
  ['Merchant', (r) => r.merchant_name],
  ['Channel', (r) => r.channel],
  ['Zone', (r) => r.zone],
  ['Hub', (r) => r.concern_hub],
  ['Category', (r) => r.issue_category],
  ['Sub Category', (r) => r.issue_sub_category],
  ['KAM', (r) => r.kam_name],
  ['Raised (Dhaka)', (r) => dhaka(r.submitted_at)],
  ['Feedback Due (Dhaka)', (r) => dhaka(r.feedback_due_at)],
  ['Issue Status', (r) => r.issue_status],
  ['Ops Status', (r) => r.ops_issue_status],
  ['Layer 1 Response', (r) => r.layer1_response],
  ['Layer 2 Response', (r) => r.layer2_response],
  ['Layer 3 Response', (r) => r.layer3_response],
  ['Current KAM Feedback', (r) => r.kam_feedback_status],
  [NEW_FEEDBACK_HEADER, () => ''],
];
// Columns the export route must select.
export const EXPORT_DB_COLUMNS = 'issue_id,consignment_id,merchant_name,channel,zone,concern_hub,issue_category,issue_sub_category,kam_name,submitted_at,feedback_due_at,issue_status,ops_issue_status,layer1_response,layer2_response,layer3_response,kam_feedback_status';

// A cell that starts with = + - @ would run as a formula when the file is opened in a spreadsheet.
// Hub replies are free text typed by many people, so those cells get a leading apostrophe.
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function pendingFeedbackCsv(rows) {
  const lines = [EXPORT_COLUMNS.map(([h]) => cell(h)).join(',')];
  for (const r of rows) lines.push(EXPORT_COLUMNS.map(([, get]) => cell(get(r))).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

const key = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const OUTCOME_BY_KEY = new Map(FEEDBACK_OUTCOMES.map((o) => [key(o), o]));
OUTCOME_BY_KEY.set('autoresolved', 'Auto Resolved (HUB No Response)');
OUTCOME_BY_KEY.set('unresolved', 'Not Resolved');
OUTCOME_BY_KEY.set('notexecuted', 'Not executed as requested');

// Text from the file -> one of FEEDBACK_OUTCOMES, '' for blank / Pending (leave as is), or null when unknown.
// Case, spaces and punctuation are ignored, so "auto resolved (hub no response)" and "Not-Resolved" both match.
export function normalizeOutcome(text) {
  const k = key(text);
  if (!k || k === key(FEEDBACK_PENDING)) return '';
  return OUTCOME_BY_KEY.get(k) || null;
}

const ID_HEADERS = ['issueid'];
const NEW_HEADERS = ['newkamfeedback', 'updatedkamfeedback', 'kamfeedback', 'kamfeedbackstatus', 'feedback'];

// table: rows of cells from parseCsv, header first. Returns [{ line, issue_id, raw }] (line = row number in the file).
export function uploadRecords(table) {
  if (!table || table.length === 0) throw new Error('The file is empty.');
  const header = table[0].map(key);
  const find = (names) => { for (const n of names) { const i = header.indexOf(n); if (i >= 0) return i; } return -1; };
  const iId = find(ID_HEADERS);
  const iNew = find(NEW_HEADERS);
  if (iId < 0 || iNew < 0) {
    throw new Error(`Missing columns. The file needs "Issue ID" and "${NEW_FEEDBACK_HEADER}". Found: ${table[0].map((h) => String(h).trim()).join(' | ')}`);
  }
  const records = table.slice(1).map((r, i) => ({ line: i + 2, issue_id: String(r[iId] ?? '').trim(), raw: String(r[iNew] ?? '').trim() }));
  if (records.length > MAX_UPLOAD_ROWS) throw new Error(`The file has ${records.length} rows. Upload at most ${MAX_UPLOAD_ROWS} at a time.`);
  return records;
}

// Issue IDs the route must load before planning.
export function idsToLoad(records) {
  return [...new Set(records.filter((r) => r.issue_id && normalizeOutcome(r.raw)).map((r) => r.issue_id))];
}

// records: from uploadRecords. current: escalation rows for idsToLoad (any order).
// Returns { updates: [{ issue_id, outcome, row }], skipped: [{ line, issue_id, reason }], counts }.
export function planFeedbackUpload(records, current) {
  const byId = new Map((current || []).map((r) => [r.issue_id, r]));
  const updates = [];
  const skipped = [];
  const seen = new Set();
  let blank = 0;
  for (const rec of records) {
    const outcome = normalizeOutcome(rec.raw);
    if (!rec.issue_id) { if (rec.raw) skipped.push({ line: rec.line, issue_id: '', reason: 'No Issue ID' }); else blank++; continue; }
    if (outcome === '') { blank++; continue; }
    if (outcome === null) { skipped.push({ line: rec.line, issue_id: rec.issue_id, reason: `Unknown feedback "${rec.raw}"` }); continue; }
    if (seen.has(rec.issue_id)) { skipped.push({ line: rec.line, issue_id: rec.issue_id, reason: 'Issue ID repeated in the file (first row used)' }); continue; }
    seen.add(rec.issue_id);
    const row = byId.get(rec.issue_id);
    if (!row) { skipped.push({ line: rec.line, issue_id: rec.issue_id, reason: 'Issue ID not found' }); continue; }
    if (row.is_archived) { skipped.push({ line: rec.line, issue_id: rec.issue_id, reason: 'Issue is archived' }); continue; }
    if (row.kam_feedback_status !== FEEDBACK_PENDING) {
      skipped.push({ line: rec.line, issue_id: rec.issue_id, reason: `Already has feedback: ${row.kam_feedback_status || 'none'}` });
      continue;
    }
    updates.push({ issue_id: rec.issue_id, outcome, row });
  }
  const byOutcome = {};
  for (const u of updates) byOutcome[u.outcome] = (byOutcome[u.outcome] || 0) + 1;
  return {
    updates,
    skipped,
    counts: {
      rowsInFile: records.length,
      toUpdate: updates.length,
      leftPending: blank,
      skipped: skipped.length,
      willClose: updates.filter((u) => nextIssueStatus(u.row, u.outcome) === 'Closed' && u.row.issue_status !== 'Closed').length,
      byOutcome,
    },
  };
}

// Issue status after this feedback: Resolved outcomes close, others reopen a Closed issue, else unchanged.
export function nextIssueStatus(row, outcome) {
  if (isResolvedFeedback(outcome)) return 'Closed';
  return row.issue_status === 'Closed' ? 'Reopened' : row.issue_status;
}

// Updates that can share one UPDATE statement: same outcome, same current issue status and row version.
// Each group carries the patch to write and the guard values the UPDATE must match.
export function groupUpdates(updates, nowIso) {
  const groups = new Map();
  for (const u of updates) {
    const version = u.row.row_version ?? null;
    const status = u.row.issue_status ?? null;
    const k = `${u.outcome}|${status}|${version}`;
    if (!groups.has(k)) {
      const patch = { kam_feedback_status: u.outcome, feedback_given_at: nowIso, row_version: (version || 1) + 1 };
      const next = nextIssueStatus(u.row, u.outcome);
      if (next !== status) patch.issue_status = next;
      groups.set(k, { outcome: u.outcome, oldStatus: status, oldVersion: version, patch, ids: [] });
    }
    groups.get(k).ids.push(u.issue_id);
  }
  return [...groups.values()];
}

// audit_log rows for the issues a group actually changed. source must be one audit_log allows ('admin').
export function auditRows(group, changedIds, actorEmail) {
  const rows = [];
  for (const issue_id of changedIds) {
    rows.push({ issue_id, field_name: 'kam_feedback_status', old_value: FEEDBACK_PENDING, new_value: group.outcome, actor_email: actorEmail, source: 'admin' });
    if (group.patch.issue_status) {
      rows.push({ issue_id, field_name: 'issue_status', old_value: group.oldStatus, new_value: group.patch.issue_status, actor_email: actorEmail, source: 'admin' });
    }
  }
  return rows;
}

// The texts the panel shows are worded here and sent by the API, to keep the client bundle small.
const num = (v) => Number(v || 0).toLocaleString('en-US');

// Confirm box before Apply. counts: plan.counts from planFeedbackUpload.
export function confirmText(counts) {
  return `Set KAM feedback on ${num(counts.toUpdate)} issues? ${num(counts.willClose)} of them will be closed. Each change is written to the audit log and queued for the hub sheets.`;
}

// Result line after Apply. out: what applyFeedbackUpload returns.
export function applyMessage(out) {
  const parts = [`Updated ${num(out.updated)} issues`, `${num(out.closed)} closed`, `${num(out.sheet_jobs)} hub sheet rows queued`];
  if (out.no_sheet) parts.push(`${num(out.no_sheet)} have no hub sheet row`);
  if (out.failed.length) parts.push(`${num(out.failed.length)} not updated`);
  const errors = [out.audit_error && `Audit log error: ${out.audit_error}.`, out.queue_error && `Sheet queue error: ${out.queue_error}.`].filter(Boolean);
  return [`${parts.join(', ')}. The sheets update over the next few minutes.`, ...errors].join(' ');
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../lib/businessUpload.js';
import {
  EXPORT_COLUMNS, NEW_FEEDBACK_HEADER, MAX_UPLOAD_ROWS, pendingFeedbackCsv, normalizeOutcome,
  uploadRecords, idsToLoad, planFeedbackUpload, nextIssueStatus, groupUpdates, auditRows, confirmText, applyMessage,
} from '../lib/kamFeedbackCsv.mjs';

const pending = (over) => ({ issue_id: 'CB-1', kam_feedback_status: 'Pending', issue_status: 'Open', row_version: 1, is_archived: false, zone: 'ISD', route_hub: true, ...over });
const table = (...rows) => [['Issue ID', 'Consignment ID', 'Current KAM Feedback', NEW_FEEDBACK_HEADER], ...rows];

test('export: one row per issue, blank column to fill in, and it parses back', () => {
  const csv = pendingFeedbackCsv([
    { issue_id: 'CB-1', consignment_id: 'F1', merchant_name: 'Shop, "Best"', submitted_at: '2026-12-01T00:30:00Z', layer1_response: 'line one\nline two', kam_feedback_status: 'Pending' },
    { issue_id: 'CB-2', consignment_id: 'F2', kam_feedback_status: 'Pending' },
  ]);
  assert.equal(csv.charCodeAt(0), 0xFEFF); // byte-order mark first, so Excel reads the file as UTF-8
  assert.equal(csv[1], '"');
  const parsed = parseCsv(csv.slice(1));
  assert.deepEqual(parsed[0], EXPORT_COLUMNS.map(([h]) => h));
  assert.equal(parsed.length, 3);
  const col = (name) => parsed[0].indexOf(name);
  assert.equal(parsed[1][col('Merchant')], 'Shop, "Best"');
  assert.equal(parsed[1][col('Raised (Dhaka)')], '2026-12-01 06:30');
  assert.equal(parsed[1][col('Layer 1 Response')], 'line one\nline two');
  assert.equal(parsed[1][col(NEW_FEEDBACK_HEADER)], '');
  // The exported file is a valid upload: nothing filled in means nothing to change.
  const plan = planFeedbackUpload(uploadRecords(parsed), []);
  assert.equal(plan.counts.toUpdate, 0);
  assert.equal(plan.counts.leftPending, 2);
});

test('export: text that a spreadsheet would run as a formula is neutralised', () => {
  const csv = pendingFeedbackCsv([{ issue_id: 'CB-1', layer1_response: '=HYPERLINK("http://x")', merchant_name: '+8801700000000' }]);
  const parsed = parseCsv(csv.slice(1));
  assert.equal(parsed[1][parsed[0].indexOf('Layer 1 Response')], `'=HYPERLINK("http://x")`);
  assert.equal(parsed[1][parsed[0].indexOf('Merchant')], `'+8801700000000`);
});

test('normalizeOutcome ignores case, spaces and punctuation', () => {
  assert.equal(normalizeOutcome('resolved'), 'Resolved');
  assert.equal(normalizeOutcome('  Not-Resolved '), 'Not Resolved');
  assert.equal(normalizeOutcome('Auto Resolved (Hub No Response)'), 'Auto Resolved (HUB No Response)');
  assert.equal(normalizeOutcome('auto resolved'), 'Auto Resolved (HUB No Response)');
  assert.equal(normalizeOutcome('IMPROPER REMARKS'), 'Improper Remarks');
  assert.equal(normalizeOutcome('Not executed as requested'), 'Not executed as requested');
  assert.equal(normalizeOutcome(''), '');
  assert.equal(normalizeOutcome('Pending'), '');
  assert.equal(normalizeOutcome('Done'), null);
});

test('uploadRecords needs the Issue ID and New KAM Feedback columns', () => {
  assert.throws(() => uploadRecords([]), /empty/);
  assert.throws(() => uploadRecords([['Consignment ID', NEW_FEEDBACK_HEADER]]), /Missing columns/);
  assert.throws(() => uploadRecords([['Issue ID', 'Order Status']]), /Missing columns/);
  const recs = uploadRecords(table(['CB-1', 'F1', 'Pending', ' Resolved ']));
  assert.deepEqual(recs, [{ line: 2, issue_id: 'CB-1', raw: 'Resolved' }]);
  // "Current KAM Feedback" is never read as the new value, wherever it sits.
  assert.equal(uploadRecords([[NEW_FEEDBACK_HEADER, 'Current KAM Feedback', 'issue_id'], ['Not Resolved', 'Pending', 'CB-9']])[0].raw, 'Not Resolved');
  const big = table(...Array.from({ length: MAX_UPLOAD_ROWS + 1 }, (_, i) => [`CB-${i}`, '', 'Pending', '']));
  assert.throws(() => uploadRecords(big), /at most/);
});

test('plan: only Pending, live, known issues are updated; everything else is skipped with a reason', () => {
  const records = uploadRecords(table(
    ['CB-1', 'F1', 'Pending', 'Resolved'],
    ['CB-2', 'F2', 'Pending', ''],                     // blank: left Pending
    ['CB-3', 'F3', 'Pending', 'Sorted'],               // unknown value
    ['CB-4', 'F4', 'Pending', 'Not Resolved'],         // already has feedback in the DB
    ['CB-5', 'F5', 'Pending', 'Resolved'],             // archived
    ['CB-6', 'F6', 'Pending', 'Resolved'],             // not in the DB
    ['CB-1', 'F1', 'Pending', 'Not Resolved'],         // repeated id
    ['', 'F7', 'Pending', 'Resolved'],                 // no id
    ['CB-7', 'F8', 'Pending', 'auto resolved'],
  ));
  assert.deepEqual(idsToLoad(records).sort(), ['CB-1', 'CB-4', 'CB-5', 'CB-6', 'CB-7']);
  const plan = planFeedbackUpload(records, [
    pending({ issue_id: 'CB-1' }),
    pending({ issue_id: 'CB-4', kam_feedback_status: 'Resolved', issue_status: 'Closed' }),
    pending({ issue_id: 'CB-5', is_archived: true }),
    pending({ issue_id: 'CB-7' }),
  ]);
  assert.deepEqual(plan.updates.map((u) => [u.issue_id, u.outcome]), [['CB-1', 'Resolved'], ['CB-7', 'Auto Resolved (HUB No Response)']]);
  assert.deepEqual(plan.skipped.map((s) => [s.line, s.issue_id, s.reason]), [
    [4, 'CB-3', 'Unknown feedback "Sorted"'],
    [5, 'CB-4', 'Already has feedback: Resolved'],
    [6, 'CB-5', 'Issue is archived'],
    [7, 'CB-6', 'Issue ID not found'],
    [8, 'CB-1', 'Issue ID repeated in the file (first row used)'],
    [9, '', 'No Issue ID'],
  ]);
  assert.deepEqual(plan.counts, { rowsInFile: 9, toUpdate: 2, leftPending: 1, skipped: 6, willClose: 2, byOutcome: { Resolved: 1, 'Auto Resolved (HUB No Response)': 1 } });
});

test('issue status follows the tracker: resolved outcomes close, others reopen a closed issue', () => {
  assert.equal(nextIssueStatus({ issue_status: 'Open' }, 'Resolved'), 'Closed');
  assert.equal(nextIssueStatus({ issue_status: 'Reopened' }, 'Auto Resolved (HUB No Response)'), 'Closed');
  assert.equal(nextIssueStatus({ issue_status: 'Open' }, 'Not Resolved'), 'Open');
  assert.equal(nextIssueStatus({ issue_status: 'Closed' }, 'Improper Remarks'), 'Reopened');
  assert.equal(nextIssueStatus({ issue_status: 'Closed' }, 'Resolved'), 'Closed');
});

test('groups: one patch per outcome, issue status and row version, with matching audit rows', () => {
  const now = '2026-12-12T00:00:00.000Z';
  const groups = groupUpdates([
    { issue_id: 'A', outcome: 'Resolved', row: pending({ issue_id: 'A' }) },
    { issue_id: 'B', outcome: 'Resolved', row: pending({ issue_id: 'B' }) },
    { issue_id: 'C', outcome: 'Resolved', row: pending({ issue_id: 'C', row_version: 4 }) },
    { issue_id: 'D', outcome: 'Not Resolved', row: pending({ issue_id: 'D' }) },
    { issue_id: 'E', outcome: 'Not Resolved', row: pending({ issue_id: 'E', issue_status: 'Closed', row_version: null }) },
    { issue_id: 'F', outcome: 'Resolved', row: pending({ issue_id: 'F', issue_status: 'Closed' }) },
  ], now);
  assert.equal(groups.length, 5);
  const g = (id) => groups.find((x) => x.ids.includes(id));
  assert.deepEqual(g('A').ids, ['A', 'B']);
  assert.deepEqual(g('A').patch, { kam_feedback_status: 'Resolved', feedback_given_at: now, row_version: 2, issue_status: 'Closed' });
  assert.deepEqual([g('A').oldStatus, g('A').oldVersion], ['Open', 1]);
  assert.equal(g('C').patch.row_version, 5);
  assert.deepEqual(g('D').patch, { kam_feedback_status: 'Not Resolved', feedback_given_at: now, row_version: 2 }); // stays Open
  assert.deepEqual(g('E').patch, { kam_feedback_status: 'Not Resolved', feedback_given_at: now, row_version: 2, issue_status: 'Reopened' });
  assert.equal(g('E').oldVersion, null);
  assert.equal(g('F').patch.issue_status, undefined); // already Closed

  assert.deepEqual(auditRows(g('A'), ['A'], 'admin@cb.com'), [
    { issue_id: 'A', field_name: 'kam_feedback_status', old_value: 'Pending', new_value: 'Resolved', actor_email: 'admin@cb.com', source: 'admin' },
    { issue_id: 'A', field_name: 'issue_status', old_value: 'Open', new_value: 'Closed', actor_email: 'admin@cb.com', source: 'admin' },
  ]);
  assert.equal(auditRows(g('D'), ['D'], 'admin@cb.com').length, 1);
  assert.equal(auditRows(g('A'), [], 'admin@cb.com').length, 0); // nothing changed, nothing audited
});

test('messages for the panel: confirm text and the result line', () => {
  assert.equal(confirmText({ toUpdate: 1200, willClose: 950 }),
    'Set KAM feedback on 1,200 issues? 950 of them will be closed. Each change is written to the audit log and queued for the hub sheets.');
  const clean = { updated: 1200, closed: 950, sheet_jobs: 1190, no_sheet: 0, failed: [], audit_error: null, queue_error: null };
  assert.equal(applyMessage(clean), 'Updated 1,200 issues, 950 closed, 1,190 hub sheet rows queued. The sheets update over the next few minutes.');
  assert.equal(applyMessage({ ...clean, no_sheet: 10, failed: [{ issue_id: 'CB-1' }, { issue_id: 'CB-2' }], audit_error: 'audit down', queue_error: 'queue down' }),
    'Updated 1,200 issues, 950 closed, 1,190 hub sheet rows queued, 10 have no hub sheet row, 2 not updated. The sheets update over the next few minutes. Audit log error: audit down. Sheet queue error: queue down.');
});

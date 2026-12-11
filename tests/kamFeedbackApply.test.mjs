import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFeedbackUpload, uploadRecords, NEW_FEEDBACK_HEADER } from '../lib/kamFeedbackCsv.mjs';
import { applyFeedbackUpload, ID_CHUNK } from '../lib/kamFeedbackApply.mjs';

// In-memory stand-in for the Supabase client: escalations rows that honour the update filters,
// plus the rows inserted into audit_log and sync_log.
function fakeSb(escalations, { failInsert = {}, beforeUpdate = null } = {}) {
  const inserted = { audit_log: [], sync_log: [] };
  const updates = [];
  const sb = {
    from(table) {
      if (table !== 'escalations') {
        return { insert: async (rows) => {
          if (failInsert[table]) return { error: { message: failInsert[table] } };
          inserted[table].push(...rows);
          return { error: null };
        } };
      }
      return {
        update(patch) {
          const filters = [];
          const q = {
            in(col, vals) { filters.push((r) => vals.includes(r[col])); return q; },
            eq(col, val) { filters.push((r) => r[col] === val); return q; },
            is(col, val) { filters.push((r) => (r[col] ?? null) === val); return q; },
            async select() {
              if (beforeUpdate) beforeUpdate(escalations);
              const hit = escalations.filter((r) => filters.every((f) => f(r)));
              for (const r of hit) Object.assign(r, patch);
              updates.push({ patch, ids: hit.map((r) => r.issue_id) });
              return { data: hit.map((r) => ({ issue_id: r.issue_id, zone: r.zone, route_hub: r.route_hub })), error: null };
            },
          };
          return q;
        },
      };
    },
  };
  return { sb, inserted, updates };
}

const esc = (over) => ({ issue_id: 'CB-1', kam_feedback_status: 'Pending', issue_status: 'Open', row_version: 1, is_archived: false, zone: 'ISD', route_hub: true, feedback_given_at: null, ...over });
const sheetIdForZone = (zone) => ({ ISD: 'sheet-isd', OSD: 'sheet-osd' }[zone]);
const NOW = '2026-12-12T03:00:00.000Z';
const planFor = (db, rows) => planFeedbackUpload(uploadRecords([['Issue ID', NEW_FEEDBACK_HEADER], ...rows]), db);
const opts = { actorEmail: 'admin@cb.com', nowIso: NOW, sheetIdForZone };

test('apply: sets feedback, closes resolved issues, audits each change and queues the hub sheets', async () => {
  const db = [
    esc({ issue_id: 'CB-1' }),
    esc({ issue_id: 'CB-2', zone: 'OSD', row_version: 3 }),
    esc({ issue_id: 'CB-3' }),
    esc({ issue_id: 'CB-4', route_hub: false }),   // not hub-routed: no hub sheet row
    esc({ issue_id: 'CB-5', zone: 'CTG' }),         // zone without a configured sheet
    esc({ issue_id: 'CB-6' }),                      // not in the file: untouched
  ];
  const plan = planFor(db, [['CB-1', 'Resolved'], ['CB-2', 'Auto Resolved'], ['CB-3', 'Not Resolved'], ['CB-4', 'Resolved'], ['CB-5', 'Improper Remarks']]);
  const { sb, inserted } = fakeSb(db);
  const out = await applyFeedbackUpload(sb, plan.updates, opts);

  assert.deepEqual(out, { updated: 5, closed: 3, sheet_jobs: 3, no_sheet: 2, failed: [], audit_error: null, queue_error: null });
  const by = Object.fromEntries(db.map((r) => [r.issue_id, r]));
  assert.deepEqual([by['CB-1'].kam_feedback_status, by['CB-1'].issue_status, by['CB-1'].row_version, by['CB-1'].feedback_given_at], ['Resolved', 'Closed', 2, NOW]);
  assert.deepEqual([by['CB-2'].kam_feedback_status, by['CB-2'].issue_status, by['CB-2'].row_version], ['Auto Resolved (HUB No Response)', 'Closed', 4]);
  assert.deepEqual([by['CB-3'].kam_feedback_status, by['CB-3'].issue_status, by['CB-3'].row_version], ['Not Resolved', 'Open', 2]);
  assert.deepEqual([by['CB-6'].kam_feedback_status, by['CB-6'].row_version, by['CB-6'].feedback_given_at], ['Pending', 1, null]);

  // 5 feedback audits + 3 issue_status audits, all by the admin with a source audit_log accepts.
  assert.equal(inserted.audit_log.length, 8);
  assert.ok(inserted.audit_log.every((a) => a.actor_email === 'admin@cb.com' && a.source === 'admin'));
  assert.deepEqual(inserted.audit_log.filter((a) => a.field_name === 'issue_status').map((a) => [a.issue_id, a.old_value, a.new_value]).sort(),
    [['CB-1', 'Open', 'Closed'], ['CB-2', 'Open', 'Closed'], ['CB-4', 'Open', 'Closed']]);

  assert.deepEqual(inserted.sync_log.map((j) => [j.issue_id, j.spreadsheet_id, j.status, j.payload.target, j.payload.zone]).sort(), [
    ['CB-1', 'sheet-isd', 'queued', 'hub', 'ISD'],
    ['CB-2', 'sheet-osd', 'queued', 'hub', 'OSD'],
    ['CB-3', 'sheet-isd', 'queued', 'hub', 'ISD'],
  ]);
  assert.ok(inserted.sync_log.every((j) => j.direction === 'db_to_sheet' && j.retries === 0 && j.payload.source === 'kam_feedback_csv'));
});

test('apply: an issue that got feedback or was edited after the plan is not overwritten', async () => {
  const db = [esc({ issue_id: 'CB-1' }), esc({ issue_id: 'CB-2' }), esc({ issue_id: 'CB-3' })];
  const plan = planFor(db, [['CB-1', 'Resolved'], ['CB-2', 'Resolved'], ['CB-3', 'Resolved']]);
  // Between the plan and the write: a KAM answers CB-2, and someone edits CB-3 (row version moves on).
  let raced = false;
  const { sb, inserted } = fakeSb(db, { beforeUpdate: (rows) => {
    if (raced) return; raced = true;
    Object.assign(rows[1], { kam_feedback_status: 'Not Resolved', row_version: 2 });
    Object.assign(rows[2], { row_version: 2 });
  } });
  const out = await applyFeedbackUpload(sb, plan.updates, opts);
  assert.equal(out.updated, 1);
  assert.deepEqual(out.failed, [
    { issue_id: 'CB-2', reason: 'Changed by someone else during the upload' },
    { issue_id: 'CB-3', reason: 'Changed by someone else during the upload' },
  ]);
  assert.equal(db[1].kam_feedback_status, 'Not Resolved');
  assert.equal(db[2].kam_feedback_status, 'Pending');
  assert.deepEqual([...new Set(inserted.audit_log.map((a) => a.issue_id))], ['CB-1']);
  assert.deepEqual(inserted.sync_log.map((j) => j.issue_id), ['CB-1']);
});

test('apply: large uploads are written in chunks and every row is covered', async () => {
  const n = ID_CHUNK * 2 + 7;
  const db = Array.from({ length: n }, (_, i) => esc({ issue_id: `CB-${i}` }));
  const plan = planFor(db, db.map((r) => [r.issue_id, 'Not Resolved']));
  const { sb, inserted, updates } = fakeSb(db);
  const out = await applyFeedbackUpload(sb, plan.updates, opts);
  assert.equal(out.updated, n);
  assert.equal(out.closed, 0);
  assert.equal(updates.length, 3);
  assert.ok(updates.every((u) => u.ids.length <= ID_CHUNK));
  assert.equal(inserted.audit_log.length, n);
  assert.equal(inserted.sync_log.length, n);
  assert.ok(db.every((r) => r.kam_feedback_status === 'Not Resolved' && r.issue_status === 'Open'));
});

test('apply: an audit or queue insert error is reported, not hidden', async () => {
  const db = [esc({ issue_id: 'CB-1' })];
  const plan = planFor(db, [['CB-1', 'Resolved']]);
  const { sb } = fakeSb(db, { failInsert: { audit_log: 'audit down', sync_log: 'queue down' } });
  const out = await applyFeedbackUpload(sb, plan.updates, opts);
  assert.equal(out.updated, 1);
  assert.equal(out.sheet_jobs, 0);
  assert.equal(out.audit_error, 'audit down');
  assert.equal(out.queue_error, 'queue down');
});

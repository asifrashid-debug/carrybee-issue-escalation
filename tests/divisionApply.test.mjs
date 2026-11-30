import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRowChanges } from '../lib/divisionApply.mjs';

// A supabase client double. Records the update chain and the inserts, and returns a fixed row.
// The guarded update is the interesting part: eq('row_version', <what we read>) is what stops a
// concurrent DB write from being overwritten.
function fakeSb({ dbRow = null, updateError = null, dataRows = null } = {}) {
  const calls = { updates: [], inserts: [] };
  function query(table) {
    const q = {
      _patch: null,
      _eqs: [],
      update(patch) { q._patch = patch; return q; },
      insert(rows) { calls.inserts.push({ table, rows }); return Promise.resolve({ error: null }); },
      eq(col, val) { q._eqs.push([col, val]); return q; },
      select() {
        calls.updates.push({ table, patch: q._patch, eqs: q._eqs.slice() });
        if (updateError) return Promise.resolve({ data: null, error: updateError });
        // dataRows: [] models an update that matched 0 rows (a concurrent write won the race).
        return Promise.resolve({ data: dataRows === null ? [dbRow] : dataRows, error: null });
      },
    };
    return q;
  }
  return { sb: { from: query }, calls };
}

const baseRow = () => ({
  issue_id: 'OSD-1', row_version: 7, updated_at: '2026-11-30T10:00:00Z',
  layer1_response: null, layer2_response: null, remarks: 'old',
  ops_status: null, completed_at: null, issue_response_datetime: null,
});

const change = (field, from, to) => ({ field, from, to });
const eq = (calls, col) => {
  for (const u of calls.updates) {
    const hit = u.eqs.find((e) => e[0] === col);
    if (hit) return hit[1];
  }
  return undefined;
};

test('applies a change and bumps row_version', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 'sheet-123',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.equal(res.status, 'applied');
  assert.equal(calls.updates.length, 1);
  assert.equal(calls.updates[0].patch.row_version, 8);
  assert.equal(calls.updates[0].patch.remarks, 'new');
  assert.ok(calls.updates[0].patch.updated_at, 'updated_at is set');
});

test('the update is guarded by the row_version that was read', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.equal(eq(calls, 'issue_id'), 'OSD-1');
  assert.equal(eq(calls, 'row_version'), 7);
});

test('empty sheet text is stored as null, not as an empty string', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', '')],
  });
  assert.equal(calls.updates[0].patch.remarks, null);
});

test('completed_at is stamped on the first Completed', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('ops_status', '', 'Completed')],
  });
  assert.ok(calls.updates[0].patch.completed_at, 'completed_at set');
});

test('an existing completed_at is kept, not overwritten', async () => {
  const dbRow = { ...baseRow(), completed_at: '2026-11-20T04:00:00Z' };
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('ops_status', 'Completed', 'Completed')],
  });
  assert.equal(calls.updates[0].patch.completed_at, '2026-11-20T04:00:00Z');
});

test('moving off Completed clears completed_at', async () => {
  const dbRow = { ...baseRow(), completed_at: '2026-11-20T04:00:00Z' };
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('ops_status', 'Completed', 'Pending')],
  });
  assert.equal(calls.updates[0].patch.completed_at, null);
});

test('issue_response_datetime is set on the first layer response only', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('layer1_response', '', 'done')],
  });
  assert.ok(calls.updates[0].patch.issue_response_datetime);

  const dbRow2 = { ...baseRow(), issue_response_datetime: '2026-11-21T04:00:00Z' };
  const second = fakeSb({ dbRow: dbRow2 });
  await applyRowChanges(second.sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow: dbRow2, sid: 's',
    changes: [change('layer2_response', '', 'done')],
  });
  // Not in the patch at all: the first response time is kept, not re-stamped.
  assert.ok(!('issue_response_datetime' in second.calls.updates[0].patch));
});

test('a concurrent DB write reports raced and writes nothing else', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow, dataRows: [] }); // update matched 0 rows
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.equal(res.status, 'raced');
  assert.equal(calls.inserts.length, 0, 'no audit or sync_log rows on a race');
});

test('a failed DB update reports error and writes nothing else', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow, updateError: { message: 'boom' } });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.equal(res.status, 'error');
  assert.match(res.error, /boom/);
  assert.equal(calls.inserts.length, 0);
});

test('audit_log gets one row per change, with the division as the actor', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Meghna', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new'), change('ops_status', '', 'Completed')],
  });
  const audit = calls.inserts.find((i) => i.table === 'audit_log');
  assert.equal(audit.rows.length, 2);
  for (const r of audit.rows) {
    assert.equal(r.source, 'sheet');
    assert.equal(r.actor_email, 'division:Meghna');
    assert.equal(r.issue_id, 'OSD-1');
  }
  assert.equal(audit.rows[0].old_value, 'old');
  assert.equal(audit.rows[0].new_value, 'new');
});

test('an empty old value is logged as null', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', '', 'new')],
  });
  const audit = calls.inserts.find((i) => i.table === 'audit_log');
  assert.equal(audit.rows[0].old_value, null);
});

test('sync_log records the spreadsheet id and the change payload', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  await applyRowChanges(sb, {
    division: 'Rangpur', issueId: 'OSD-1', dbRow, sid: 'sheet-xyz',
    changes: [change('remarks', 'old', 'new')],
  });
  const log = calls.inserts.find((i) => i.table === 'sync_log');
  assert.equal(log.rows.direction, 'sheet_to_db');
  assert.equal(log.rows.spreadsheet_id, 'sheet-xyz');
  assert.equal(log.rows.status, 'success');
  assert.equal(log.rows.payload.division, 'Rangpur');
  assert.equal(log.rows.payload.changes.length, 1);
});

test('every change notifies', async () => {
  const dbRow = baseRow();
  const { sb } = fakeSb({ dbRow });
  const seen = [];
  await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new'), change('ops_status', '', 'Completed')],
  }, { notify: async (s, esc, field, value) => { seen.push([field, value]); } });
  assert.deepEqual(seen, [['remarks', 'new'], ['ops_status', 'Completed']]);
});

test('a failing notification never blocks the write', async () => {
  const dbRow = baseRow();
  const { sb } = fakeSb({ dbRow });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  }, { notify: async () => { throw new Error('push down'); } });
  assert.equal(res.status, 'applied');
});

test('the stamp is a Dhaka minute-precision string', async () => {
  const dbRow = baseRow();
  const { sb } = fakeSb({ dbRow });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.match(res.stamp, /^\d{2}-[A-Za-z]{3}-\d{4} \d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(typeof res.version, 'number');
});

test('no changes is a no-op that touches nothing', async () => {
  const dbRow = baseRow();
  const { sb, calls } = fakeSb({ dbRow });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow, sid: 's', changes: [],
  });
  assert.equal(res.status, 'noop');
  assert.equal(calls.updates.length, 0);
  assert.equal(calls.inserts.length, 0);
});

test('a missing db row is an error, not a crash', async () => {
  const { sb } = fakeSb({ dbRow: null });
  const res = await applyRowChanges(sb, {
    division: 'Sylhet', issueId: 'OSD-1', dbRow: null, sid: 's',
    changes: [change('remarks', 'old', 'new')],
  });
  assert.equal(res.status, 'error');
});

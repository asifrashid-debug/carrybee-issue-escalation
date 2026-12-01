import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordDivisionRefreshReceipts, refreshReceiptId } from '../lib/divisionRefreshCommit.mjs';

const receipt = (over = {}) => ({
  issue_id: 'OSD-1', row: 2, field: 'layer1_response',
  old_value: 'division note', new_value: 'Delivered', row_version: 6, ...over,
});

function fakeSb({ dbRow = { issue_id: 'OSD-1', row_version: 6, layer1_response: 'Delivered' }, existing = false, auditError = null } = {}) {
  const calls = { audits: [], syncs: [] };
  const sb = {
    calls,
    from(table) {
      if (table === 'audit_log') return { insert: async (row) => { calls.audits.push(row); return { error: auditError }; } };
      if (table === 'sync_log') {
        const query = {
          select() { return query; }, eq() { return query; }, contains() { return query; }, limit() { return query; },
          then(resolve, reject) { return Promise.resolve({ data: existing ? [{ id: 'sync-1' }] : [], error: null }).then(resolve, reject); },
          insert: async (row) => { calls.syncs.push(row); return { error: null }; },
        };
        return query;
      }
      if (table === 'escalations') {
        const query = {
          select() { return query; }, eq() { return query; },
          single: async () => ({ data: dbRow, error: null }),
        };
        return query;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return sb;
}

const run = (sb, receipts = [receipt()]) => recordDivisionRefreshReceipts(sb, {
  division: 'Sylhet', sid: 'sheet-1', receipts,
});

test('records both the old division value and the new OSD value', async () => {
  const sb = fakeSb();
  const out = await run(sb);
  assert.equal(out.recorded.length, 1);
  assert.deepEqual(sb.calls.audits[0], {
    issue_id: 'OSD-1', field_name: 'layer1_response', old_value: 'division note', new_value: 'Delivered',
    actor_email: 'division:Sylhet', source: 'division_refresh',
  });
  assert.equal(sb.calls.syncs[0].direction, 'db_to_sheet');
  assert.equal(sb.calls.syncs[0].payload.old_value, 'division note');
  assert.equal(sb.calls.syncs[0].payload.new_value, 'Delivered');
  assert.equal(sb.calls.syncs[0].payload.division_refresh_receipt, refreshReceiptId('Sylhet', receipt()));
});

test('receipt commit is idempotent', async () => {
  const sb = fakeSb({ existing: true });
  const out = await run(sb);
  assert.equal(out.recorded.length, 0);
  assert.equal(out.skipped[0].reason, 'already_recorded');
  assert.equal(sb.calls.audits.length, 0);
  assert.equal(sb.calls.syncs.length, 0);
});

test('a DB version or value change after planning is not audited as applied', async () => {
  for (const dbRow of [
    { issue_id: 'OSD-1', row_version: 7, layer1_response: 'Delivered' },
    { issue_id: 'OSD-1', row_version: 6, layer1_response: 'Return' },
  ]) {
    const sb = fakeSb({ dbRow });
    const out = await run(sb);
    assert.equal(out.recorded.length, 0);
    assert.equal(out.skipped[0].reason, 'db_changed_since_refresh');
    assert.equal(sb.calls.audits.length, 0);
  }
});

test('non-layer fields and blank new values are rejected', async () => {
  await assert.rejects(() => run(fakeSb(), [receipt({ field: 'final_response' })]), /invalid refresh receipt/);
  await assert.rejects(() => run(fakeSb(), [receipt({ new_value: '' })]), /invalid refresh receipt/);
});

test('audit failures are surfaced so Apps Script keeps the receipt pending', async () => {
  await assert.rejects(() => run(fakeSb({ auditError: { message: 'audit down' } })), /audit_log: audit down/);
});

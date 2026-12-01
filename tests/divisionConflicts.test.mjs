import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadIssueFieldChanges, loadDivisionFieldChanges } from '../lib/divisionConflicts.mjs';

function fakeSb(rows) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = {
        _filters: [],
        select(cols) { q._cols = cols; return q; },
        eq(col, val) { q._filters.push(['eq', col, val]); return q; },
        in(col, vals) { q._filters.push(['in', col, vals]); return q; },
        gt(col, val) { q._filters.push(['gt', col, val]); return q; },
        order() { return Promise.resolve({ data: rows, error: null }); },
      };
      calls.push({ table, q });
      return q;
    },
  };
}

test('loadIssueFieldChanges keeps only division-editable fields and the latest change', async () => {
  const sb = fakeSb([
    { field_name: 'layer2_response', created_at: '2026-11-30T09:00:30Z' },
    { field_name: 'layer1_response', created_at: '2026-11-30T10:00:00Z' },
    { field_name: 'layer1_response', created_at: '2026-11-30T11:00:00Z' },
    { field_name: 'email', created_at: '2026-11-30T12:00:00Z' },
  ]);
  const fields = await loadIssueFieldChanges(sb, 'CB-1', '2026-11-30T09:00:00Z');
  assert.deepEqual([...fields.entries()], [['layer1_response', '2026-11-30T11:00:00Z']]);
  assert.ok(sb.calls[0].q._filters.some((f) => f[0] === 'eq' && f[1] === 'issue_id' && f[2] === 'CB-1'));
  assert.ok(sb.calls[0].q._filters.some((f) => f[0] === 'gt' && f[1] === 'created_at'));
});

test('loadDivisionFieldChanges applies each issue baseline independently', async () => {
  const sb = fakeSb([
    { issue_id: 'CB-1', field_name: 'layer1_response', created_at: '2026-11-30T10:00:00Z' },
    { issue_id: 'CB-1', field_name: 'layer2_response', created_at: '2026-11-30T10:30:45Z' },
    { issue_id: 'CB-1', field_name: 'ops_status', created_at: '2026-11-30T12:00:00Z' },
    { issue_id: 'CB-2', field_name: 'layer2_response', created_at: '2026-11-30T11:00:00Z' },
  ]);
  const out = await loadDivisionFieldChanges(sb, new Map([
    ['CB-1', '2026-11-30T10:30:00Z'],
    ['CB-2', '2026-11-30T11:30:00Z'],
  ]));
  assert.deepEqual([...out.get('CB-1').entries()], [['ops_status', '2026-11-30T12:00:00Z']]);
  assert.equal(out.get('CB-2').size, 0);
});

test('division_refresh mirror receipts are not DB field-change evidence', async () => {
  const sb = fakeSb([
    { issue_id: 'CB-1', field_name: 'layer1_response', created_at: '2026-11-30T12:00:00Z', source: 'division_refresh' },
    { issue_id: 'CB-1', field_name: 'layer2_response', created_at: '2026-11-30T12:00:00Z', source: 'tracker' },
  ]);
  const out = await loadDivisionFieldChanges(sb, new Map([['CB-1', '2026-11-30T09:00:00Z']]));
  assert.deepEqual([...out.get('CB-1').entries()], [['layer2_response', '2026-11-30T12:00:00Z']]);

  const one = fakeSb([
    { field_name: 'layer1_response', created_at: '2026-11-30T12:00:00Z', source: 'division_refresh' },
  ]);
  assert.equal((await loadIssueFieldChanges(one, 'CB-1', '2026-11-30T09:00:00Z')).size, 0);
});

test('loadDivisionFieldChanges returns empty maps without querying when there are no baselines', async () => {
  const sb = fakeSb([]);
  const out = await loadDivisionFieldChanges(sb, new Map());
  assert.equal(out.size, 0);
  assert.equal(sb.calls.length, 0);
});

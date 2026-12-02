import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planResponseWithinMirror,
  mirrorDivisionResponseWithin,
} from '../lib/divisionResponseWithinMirror.mjs';

const row = (response_within) => ({ response_within });

test('Response Within planner writes stale values and replaces formulas', () => {
  const plan = planResponseWithinMirror({
    ids: ['A', 'B', 'C', 'D'],
    sheetValues: [[['Responded']], [['Overdue']], [['=NOW()']], [['Layer 1 - 1:00 PM']]],
    dbById: new Map([
      ['A', row('Responded')],
      ['B', row('Responded')],
      ['C', row('Responded late')],
      ['D', row('Layer 1 - 1:00 PM')],
    ]),
  });
  assert.deepEqual(plan.writes, [
    { row: 3, issue_id: 'B', values: [['Responded']] },
    { row: 4, issue_id: 'C', values: [['Responded late']] },
  ]);
  assert.equal(plan.compared, 4);
  assert.equal(plan.matched, 2);
});

test('Response Within planner preserves unknown rows and uncalculable DB values', () => {
  const plan = planResponseWithinMirror({
    ids: ['A', 'B', 'C'],
    sheetValues: [[['Overdue']], [['Overdue']], [['Responded']]],
    dbById: new Map([
      ['B', row('')],
      ['C', row('Responded')],
    ]),
  });
  assert.deepEqual(plan.writes, []);
  assert.equal(plan.compared, 1);
  assert.equal(plan.matched, 1);
  assert.equal(plan.skippedInvalid, 1);
});

test('Response Within mirror asks the DB RPC, writes RAW text, and verifies it', async () => {
  const calls = { rpc: [], get: [], update: [] };
  const sheetStore = new Map([
    [2, ['Overdue']],
    [3, ['=NOW()']],
    [4, ['Responded']],
  ]);
  const sb = {
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      return { data: [
        { issue_id: 'A', response_within: 'Responded' },
        { issue_id: 'B', response_within: 'Responded late' },
        { issue_id: 'C', response_within: 'Responded' },
      ], error: null };
    },
  };
  const sheets = {
    spreadsheets: {
      values: {
        get: async (args) => {
          calls.get.push(args);
          if (args.range === "'Active'!A2:A") return { data: { values: [['A'], ['B'], ['C']] } };
          return { data: { values: [2, 3, 4].map((row) => sheetStore.get(row)) } };
        },
        batchUpdate: async (args) => {
          calls.update.push(args);
          for (const item of args.requestBody.data) {
            const row = Number(item.range.match(/U(\d+)$/)[1]);
            sheetStore.set(row, item.values[0]);
          }
          return { data: {} };
        },

      },
    },
  };

  const out = await mirrorDivisionResponseWithin(sb, sheets, {
    division: 'Sylhet', spreadsheetId: 'sheet', nowIso: '2026-12-03T06:00:00Z',
  });
  assert.equal(calls.rpc[0].name, 'get_escalation_response_within');
  assert.deepEqual(calls.rpc[0].args.p_issue_ids, ['A', 'B', 'C']);
  assert.equal(calls.rpc[0].args.p_now, '2026-12-03T06:00:00Z');
  assert.equal(calls.update[0].requestBody.valueInputOption, 'RAW');
  assert.equal(calls.get.filter((x) => x.range === "'Active'!U2:U").length, 2, 'initial read plus verification read');
  assert.deepEqual(calls.update[0].requestBody.data.map((x) => x.range), ["'Active'!U2", "'Active'!U3"]);
  assert.equal(out.written, 2);
  assert.equal(out.verified, 2);
  assert.equal(out.failed, 0);
});

test('Response Within mirror dry run never writes', async () => {
  let writes = 0;
  const sb = { rpc: async () => ({ data: [{ issue_id: 'A', response_within: 'Responded' }], error: null }) };
  const sheets = {
    spreadsheets: { values: {
      get: async ({ range }) => ({ data: { values: range.endsWith('A2:A') ? [['A']] : [['Overdue']] } }),
      batchUpdate: async () => { writes++; },
    } },
  };
  const out = await mirrorDivisionResponseWithin(sb, sheets, {
    division: 'Sylhet', spreadsheetId: 'sheet', dryRun: true,
  });
  assert.equal(out.toWrite, 1);
  assert.equal(writes, 0);
});

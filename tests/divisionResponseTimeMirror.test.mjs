import test from 'node:test';
import assert from 'node:assert/strict';
import { planResponseTimeMirror, responseTimeKey } from '../lib/divisionResponseTimeMirror.mjs';

const db = (l1, l2 = null, l3 = null) => ({
  layer1_response_time: l1, layer2_response_time: l2, layer3_response_time: l3,
});
const stamp = '30-Nov-2026 08:50 AM';

test('response times compare by minute across Sheets display formats', () => {
  assert.equal(responseTimeKey(stamp), responseTimeKey('30-Nov-2026 8:50 AM'));
  assert.equal(responseTimeKey(stamp), responseTimeKey(new Date('2026-11-30T02:50:00Z')));
  assert.equal(responseTimeKey(''), null);
  assert.equal(responseTimeKey('=NOW()'), null);
});

test('mirror plans only rows whose DB timestamps differ', () => {
  const ids = ['A', 'B', 'C'];
  const dbById = new Map([
    ['A', db('2026-11-30T02:50:00Z')],
    ['B', db('2026-11-30T02:50:00Z', '2026-11-30T03:36:00Z')],
    ['C', db(null, null, '2026-12-02T04:12:00Z')],
  ]);
  const plan = planResponseTimeMirror({
    ids,
    sheetTimes: [[stamp], [], ['', '', '']],
    dbById,
  });
  assert.deepEqual(plan.writes, [
    { row: 3, issue_id: 'B', values: [[stamp, '30-Nov-2026 09:36 AM', '']] },
    { row: 4, issue_id: 'C', values: [['', '', '02-Dec-2026 10:12 AM']] },
  ]);
  assert.equal(plan.matched, 1);
  assert.equal(plan.compared, 3);
});

test('unknown DB rows and formulas are never overwritten', () => {
  const plan = planResponseTimeMirror({
    ids: ['A', 'B'],
    sheetTimes: [[stamp], ['=NOW()']],
    dbById: new Map([['B', db('2026-11-30T02:50:00Z')]]),
  });
  assert.deepEqual(plan.writes, []);
  assert.deepEqual(plan.invalidSheetValues, [{ row: 3, issue_id: 'B' }]);
});

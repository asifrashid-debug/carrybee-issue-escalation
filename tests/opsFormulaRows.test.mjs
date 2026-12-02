import test from 'node:test';
import assert from 'node:assert/strict';
import { opsFormulaRows, hasOpsFormulaTemplate } from '../lib/opsFormulaRows.mjs';

test('Ops formula rows copy N:P and adjust relative references only', () => {
  const source = new Array(16).fill('');
  source[0] = 'CB-1';
  source[13] = '=IF(B2="","",B2+1)';
  source[14] = '=SUM($B$2,B2,Q2,R2)';
  source[15] = '=B2';
  assert.equal(hasOpsFormulaTemplate([['Issue ID'], source]), true);
  assert.deepEqual(opsFormulaRows(source, 2, 8), ['=IF(B8="","",B8+1)', '=SUM($B$2,B8,Q8,R8)', '=B8']);
});

test('Ops formula rows are blank for a non-formula template', () => {
  const row = new Array(16).fill('');
  row[0] = 'CB-1';
  row[13] = 'Responded';
  assert.equal(hasOpsFormulaTemplate([row]), false);
  assert.deepEqual(opsFormulaRows(row, 2, 3), ['', '', '']);
});

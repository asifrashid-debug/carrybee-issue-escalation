import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLS } from '../lib/sheets.js';
import { PULL_FIELDS } from '../lib/divisionPull.mjs';

// The division webhook pushes the changed fields to the OSD sheet with pushFields(), which looks
// up each field's column in COLS. A division field must sit at the same column index on the OSD sheet.
test('every division-editable field is at the same column on the OSD sheet', () => {
  for (const { idx, field } of PULL_FIELDS) {
    assert.equal(COLS[idx], field, `division column ${idx} is ${field}, OSD COLS[${idx}] is ${COLS[idx]}`);
  }
});

test('the OSD push never touches U (Response Within) or the requester columns', () => {
  const fields = PULL_FIELDS.map((p) => p.field);
  assert.ok(!fields.includes('issue_pick_time'), 'issue_pick_time maps to U and must not be pushed');
  for (const { idx } of PULL_FIELDS) {
    assert.ok(idx !== 20, 'column U (index 20) is formula-owned');
    assert.ok(idx >= 16, 'requester columns A:P are never pushed');
  }
});

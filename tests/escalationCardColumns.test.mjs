import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARD_COLUMNS,
  IR_CARD_COLUMNS,
  CARD_CONSUMER_FIELDS,
  IR_CARD_CONSUMER_FIELDS,
} from '../lib/escalationCardColumns.mjs';

test('escalation list selects every field consumed by tracker cards and CSV export', () => {
  const selected = new Set(CARD_COLUMNS);
  const missing = CARD_CONSUMER_FIELDS.filter((field) => !selected.has(field));
  assert.deepEqual(missing, [], `missing from CARD_COLUMNS: ${missing.join(', ')}`);
  for (const detailOnly of ['issue_details', 'final_response', 'remarks', 'ir_feedback', 'ir_lead_feedback']) {
    assert.equal(selected.has(detailOnly), false, `${detailOnly} should be loaded by the detail endpoint, not the list`);
  }
});

test('IR escalation list selects every additional field consumed by IR cards', () => {
  const selected = new Set([...CARD_COLUMNS, ...IR_CARD_COLUMNS]);
  const missing = IR_CARD_CONSUMER_FIELDS.filter((field) => !selected.has(field));
  assert.deepEqual(missing, [], `missing from IR list columns: ${missing.join(', ')}`);
  for (const detailOnly of ['issue_details', 'ir_feedback', 'ir_lead_feedback']) {
    assert.equal(selected.has(detailOnly), false, `${detailOnly} should be loaded by IrDrawer's detail request`);
  }
});

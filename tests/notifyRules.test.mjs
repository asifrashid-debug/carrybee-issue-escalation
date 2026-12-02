// Which sheet edits ring the bell. Rule: the three layer responses always notify, Ops Status notifies only when
// the issue reaches Completed, and nothing else does - not Final Response, not ISSUE STATUS, not Validation.
// lib/opsNotify.mjs (a NEW Ops Issue for a KAM) is a separate notice and is not affected by this rule.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubNotice, NOTIFY_FIELDS, NOTIFY_OPS_STATUS_VALUE } from '../lib/notify.js';

const esc = { issue_id: 'CB-30-11-9RAN', email: 'raiser@carrybee.com' };

test('the three layer responses notify, with the response text as the body', () => {
  assert.deepEqual(NOTIFY_FIELDS, {
    layer1_response: 'Layer 1 response',
    layer2_response: 'Layer 2 response',
    layer3_response: 'Layer 3 response',
    ops_status: 'ops status',
  });
  assert.equal(hubNotice('layer1_response', 'Driver called', esc).title, 'CB-30-11-9RAN: hub updated the Layer 1 response');
  assert.equal(hubNotice('layer1_response', 'Driver called', esc).body, 'Driver called');
  assert.equal(hubNotice('layer2_response', 'Cluster lead replied', esc).title, 'CB-30-11-9RAN: hub updated the Layer 2 response');
  assert.equal(hubNotice('layer3_response', 'Regional lead replied', esc).title, 'CB-30-11-9RAN: hub updated the Layer 3 response');
});

test('Ops Status notifies only when the issue is Completed', () => {
  assert.equal(NOTIFY_OPS_STATUS_VALUE, 'Completed');
  assert.deepEqual(hubNotice('ops_status', 'Completed', esc), {
    title: 'CB-30-11-9RAN: Ops Status is now Completed', body: 'Completed',
  });
  // Hand-typed text is accepted whatever its capitalisation.
  assert.ok(hubNotice('ops_status', ' completed ', esc));
  for (const v of ['Pending', 'In Progress', 'In progress', 'Escalated', 'Not Completed']) {
    assert.equal(hubNotice('ops_status', v, esc), null, `Ops Status "${v}" must stay silent`);
  }
});

test('Final Response, ISSUE STATUS and Validation no longer notify', () => {
  for (const field of ['final_response', 'ops_issue_status', 'validation']) {
    assert.equal(hubNotice(field, 'something changed', esc), null, `${field} must stay silent`);
  }
});

test('fields that were never news stay silent, and a blank or oversized value is handled', () => {
  for (const field of ['remarks', 'ops_category', 'merchant_name', 'issue_details', 'nope']) {
    assert.equal(hubNotice(field, 'x', esc), null);
  }
  assert.equal(hubNotice('layer1_response', '   ', esc), null, 'a blank response is not a response');
  assert.equal(hubNotice('layer1_response', null, esc), null);
  assert.equal(hubNotice('ops_status', '', esc), null, 'clearing Ops Status is not a completion');
  const long = hubNotice('layer2_response', 'a'.repeat(400), esc);
  assert.equal(long.body.length, 160);
  assert.ok(long.body.endsWith('...'));
});

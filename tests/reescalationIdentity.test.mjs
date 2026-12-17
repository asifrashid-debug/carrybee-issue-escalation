import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  consignmentMatchesHub,
  consignmentHubError,
  consignmentView,
  resolveReescalationIdentity,
} from '../lib/reescalationIdentity.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a normal re-escalation preserves the stored Consignment ID, not the hub', () => {
  const identity = resolveReescalationIdentity(
    { consignment_id: 'CB-2026110845', concern_hub: 'Sunamganj-Derai' },
    'Sunamganj-Derai',
  );
  assert.deepEqual(identity, {
    consignment_id: 'CB-2026110845',
    concern_hub: 'Sunamganj-Derai',
    corrected: false,
  });
});

test('a hub name cannot silently propagate from a legacy re-escalation source', () => {
  const identity = resolveReescalationIdentity(
    { consignment_id: 'Sunamganj-Derai', concern_hub: 'Sunamganj-Derai' },
    '',
  );
  assert.equal(identity.code, 'CONSIGNMENT_IS_HUB');
  assert.match(identity.error, /Enter the correct Consignment ID/);
});

test('a legacy hub-valued source may be corrected explicitly, but only with a real ID', () => {
  const parent = { consignment_id: 'Sunamganj-Derai', concern_hub: 'Sunamganj-Derai' };
  const corrected = resolveReescalationIdentity(parent, 'CB-2026120001');
  assert.deepEqual(corrected, {
    consignment_id: 'CB-2026120001',
    concern_hub: 'Sunamganj-Derai',
    corrected: true,
  });

  const stillHub = resolveReescalationIdentity(parent, ' sunamganj-derai ');
  assert.equal(stillHub.code, 'CONSIGNMENT_IS_HUB');
  assert.match(stillHub.error, /cannot be the hub name/);
});

test('blank consignment IDs stay blank for merchant-only issues', () => {
  assert.deepEqual(
    resolveReescalationIdentity({ consignment_id: null, concern_hub: 'Badda' }, null),
    { consignment_id: null, concern_hub: 'Badda', corrected: false },
  );
  assert.equal(consignmentMatchesHub('', 'Badda'), false);
  assert.equal(consignmentHubError('CB-1', 'Badda'), null);
});

test('legacy hub-valued IDs are not rendered as consignment IDs', () => {
  assert.deepEqual(consignmentView('Sunamganj-Derai', 'Sunamganj-Derai'), { value: null, invalid: true });
  assert.deepEqual(consignmentView('CB-2026110845', 'Sunamganj-Derai'), { value: 'CB-2026110845', invalid: false });
  assert.deepEqual(consignmentView(null, 'Badda'), { value: null, invalid: false });

  const tracker = read('app/page.js');
  assert.match(tracker, /Consignment ID needs correction/);
  const card = read('components/TrackerCard.js');
  assert.match(card, /consignmentView\(e\.consignment_id, e\.concern_hub\)/);
  const drawer = read('components/IssueDrawer.js');
  assert.match(drawer, /Consignment ID needs correction/);
});

test('both new-escalation entry points reject the hub name as Consignment ID', () => {
  const form = read('components/EscalationForm.js');
  assert.match(form, /consignmentHubError\(form\.consignment_id, form\.concern_hub\)/);

  const post = read('lib/escalationCreate.js'); // POST /api/escalations and the KAM bulk upload share it
  assert.match(post, /consignmentHubError\(body\.consignment_id, body\.concern_hub\)/);

  const mx = read('lib/mxApi.mjs');
  assert.match(mx, /Consignment ID cannot be the hub name/);
});

test('the re-escalation route uses the guarded identity fields for the inserted row', () => {
  const route = read('app/api/escalations/[id]/reescalate/route.js');
  assert.match(route, /resolveReescalationIdentity\(parent, body\?\.consignment_id\)/);
  assert.match(route, /consignment_id: identity\.consignment_id/);
  assert.match(route, /concern_hub: identity\.concern_hub/);
  assert.doesNotMatch(route, /consignment_id: parent\.consignment_id/);
  assert.doesNotMatch(route, /concern_hub: parent\.concern_hub/);
});

test('the modal shows Consignment ID and Concern Hub from the current detail', () => {
  const modal = read('components/ReescalateModal.js');
  assert.match(modal, /consignmentView\(detail\?\.consignment_id, concernHub\)/);
  assert.match(modal, /detail\?\.concern_hub \|\| detail\?\.hub_name/);
  assert.match(modal, /Correct Consignment ID/);
  assert.match(modal, /identityBroken\) payload\.consignment_id = correctedConsignment\.trim\(\)/);
  assert.doesNotMatch(modal, /issue\.hub_name/);
});
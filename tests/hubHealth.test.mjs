import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubHealth, hubKey, isBlank } from '../lib/hubHealth.mjs';

const full = { cluster_lead: 'A', pickup_poc: 'B', inbound_poc: 'C', outbound_poc: 'D', regional_lead: 'R' };

test('placeholders count as blank', () => {
  for (const v of [null, undefined, '', '  ', 'TBD', 'tba', 'N/A', '-']) assert.equal(isBlank(v), true, String(v));
  assert.equal(isBlank('Rahim'), false);
});

test('hub names normalise for duplicate checks', () => {
  assert.equal(hubKey('Mirpur-1 Hub'), 'mirpur1');
  assert.equal(hubKey('MIRPUR 1 (DC)'), 'mirpur1');
  assert.notEqual(hubKey('Mirpur 1'), hubKey('Mirpur 10'));
});

test('missing contacts, lead TBD and duplicates are reported', () => {
  const r = hubHealth([
    { hub_name: 'Alpha', zone: 'Z1', ...full },
    { hub_name: 'Beta', zone: 'Z1', ...full, pickup_poc: '', outbound_poc: 'TBD' },
    { hub_name: 'Gamma Hub', zone: 'Z2', ...full, regional_lead: 'TBD' },
    { hub_name: 'gamma', zone: 'Z2', ...full },
    { hub_name: 'Delta', zone: 'Z3', ...full, cluster_lead: null, is_active: false },
  ]);
  assert.equal(r.total, 4);
  assert.deepEqual(r.missingContacts, [{ hub_name: 'Beta', zone: 'Z1', missing: ['pickup_poc', 'outbound_poc'] }]);
  assert.equal(r.missingByContact.pickup_poc, 1);
  assert.equal(r.missingByContact.cluster_lead, 0);
  assert.deepEqual(r.leadTbd, [{ hub_name: 'Gamma Hub', zone: 'Z2' }]);
  assert.deepEqual(r.duplicates, [['gamma', 'Gamma Hub']]);
  assert.equal(r.healthy, 1);
});

test('empty input', () => {
  const r = hubHealth();
  assert.equal(r.total, 0);
  assert.equal(r.healthy, 0);
  assert.deepEqual(r.duplicates, []);
});

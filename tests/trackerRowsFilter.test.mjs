import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackerBadgeFilter, trackerItems, exactUnseenTrackerCount, hasLayerResponse, trackerNamePattern } from '../lib/trackerBadge.mjs';
import { TRACKER_ROUTE_OR } from '../lib/irEscalation.mjs';

test('database filter pairs viewer clauses with each non-whitespace layer response', () => {
  const f = trackerBadgeFilter(['email.eq."a@x.com"', 'kam_name.ilike."*ann*"'], TRACKER_ROUTE_OR);
  assert.equal(f.split(',and(').length, 6, 'two clauses x three layers');
  assert.ok(f.includes('and(or(route_hub.eq.true,route_ir.eq.true,route_central_sort.eq.true,route_tnl.eq.true),email.eq."a@x.com",layer1_response.not.is.null,layer1_response.not.match."^[[:space:]]*$")'));
  assert.ok(f.includes('and(or(route_hub.eq.true,route_ir.eq.true,route_central_sort.eq.true,route_tnl.eq.true),kam_name.ilike."*ann*",layer3_response.not.is.null,layer3_response.not.match."^[[:space:]]*$")'));
});

test('small-count exact fallback rejects a wildcard-only partial KAM-name match', () => {
  const viewer = { email: 'nadia@example.com', display_name: 'Nadia', role: 'requester', kam_aliases: [] };
  const longerName = { issue_id: 'CB-PARTIAL', channel: 'MX', kam_name: 'Nadia Noor Rahman', layer1_response: 'Updated' };
  const sqlPattern = trackerNamePattern('Nadia').slice(1, -1).replaceAll('*', '.*');
  assert.match(longerName.kam_name, new RegExp(`^${sqlPattern}$`, 'i'), 'DB wildcard candidate includes the longer name');
  assert.equal(trackerItems([longerName], viewer).length, 0, 'exact JS rule rejects the partial match');
  assert.equal(exactUnseenTrackerCount([longerName], viewer, {}), 0);
  assert.equal(exactUnseenTrackerCount([{ ...longerName, kam_name: 'Nadia' }], viewer, {}), 1);
});

test('no viewer clauses gives an empty database filter', () => {
  assert.equal(trackerBadgeFilter([]), '');
});

test('the JS rules still reject whitespace-only responses', () => {
  const viewer = { email: 'a@x.com', display_name: 'Ann', role: 'requester' };
  const rows = [
    { issue_id: 'A', channel: 'MX', email: 'a@x.com', layer1_response: 'ok' },
    { issue_id: 'B', channel: 'MX', email: 'a@x.com', layer1_response: '   ', layer2_response: null },
    { issue_id: 'C', channel: 'MX', email: 'a@x.com', layer1_response: null, layer2_response: '\t ' },
  ];
  assert.deepEqual(trackerItems(rows, viewer).map((i) => i.issue_id), ['A']);
  assert.equal(hasLayerResponse(rows[1]), false);
  assert.equal(hasLayerResponse(rows[2]), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackerBadgeFilter, trackerItems, hasLayerResponse } from '../lib/trackerBadge.mjs';

test('database count filter pairs every viewer clause, route, and non-empty layer response', () => {
  const f = trackerBadgeFilter(['email.eq."a@x.com"', 'kam_name.ilike."ann"']);
  assert.equal(f.split(',and(').length, 24, 'two clauses x four routes x three layers');
  assert.match(f, /and\(route_hub\.eq\.true,email\.eq\."a@x\.com",layer1_response\.not\.is\.null,layer1_response\.neq\.\)/);
  assert.match(f, /and\(route_tnl\.eq\.true,kam_name\.ilike\."ann",layer3_response\.not\.is\.null,layer3_response\.neq\.\)/);
});

test('no viewer clauses gives an empty database filter', () => {
  assert.equal(trackerBadgeFilter([]), '');
});

test('the rule itself is unchanged: rows without a real response are still excluded', () => {
  const viewer = { email: 'a@x.com', display_name: 'Ann', role: 'requester' };
  const rows = [
    { issue_id: 'A', channel: 'MX', email: 'a@x.com', layer1_response: 'ok' },
    { issue_id: 'B', channel: 'MX', email: 'a@x.com', layer1_response: '   ', layer2_response: null },
    { issue_id: 'C', channel: 'MX', email: 'a@x.com', layer1_response: null, layer2_response: '' },
  ];
  assert.deepEqual(trackerItems(rows, viewer).map((i) => i.issue_id), ['A']);
  assert.equal(hasLayerResponse(rows[1]), false);
})

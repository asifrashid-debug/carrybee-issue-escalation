import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTeamQuery, teamViewChips, teamQueueOptions, teamFilterCount, toCsv, toSpreadsheetML, TEAM_PAGE, TEAM_VIEW_CARDS, EXPORT_HEAD } from '../lib/teamTracker.mjs';

const q = (s) => Object.fromEntries(new URLSearchParams(s));

test('query carries the route, zone, dates, search and filters, and the page size of the tracker', () => {
  const s = q(buildTeamQuery({ route: 'ir', zone: 'ISD', from: '2026-11-01', to: '2026-11-14', search: 'CB-1', prio: 'P1', channel: 'KAM', istat: 'Open', ostat: 'Picked', view: 'all', page: 2 }));
  assert.equal(s.route, 'ir');
  assert.equal(s.zone, 'ISD');
  assert.equal(s.from, '2026-11-01');
  assert.equal(s.to, '2026-11-14');
  assert.equal(s.search, 'CB-1');
  assert.equal(s.priority_scale, 'P1');
  assert.equal(s.channel, 'KAM');
  assert.equal(s.issue_status, 'Open');
  assert.equal(s.ops_issue_status, 'Picked');
  assert.equal(s.page, '2');
  assert.equal(s.pageSize, String(TEAM_PAGE));
  assert.equal(s.view, undefined, 'All issues sends no view');
});

test('feedback and pick failures use their own parameters, not the view name', () => {
  assert.equal(q(buildTeamQuery({ route: 'tnl', view: 'failures' })).feedback, 'failure');
  assert.equal(q(buildTeamQuery({ route: 'tnl', view: 'failures' })).view, undefined);
  assert.equal(q(buildTeamQuery({ route: 'central_sort', view: 'pick_failures' })).pick, 'failure');
  assert.equal(q(buildTeamQuery({ route: 'central_sort', view: 'mine' })).view, 'mine');
});

test('the view cards (overdue, resolved, open) reach the API on a team tab', () => {
  assert.equal(q(buildTeamQuery({ route: 'ir', view: 'breaches' })).view, 'breaches');
  assert.equal(q(buildTeamQuery({ route: 'tnl', view: 'resolved' })).view, 'resolved');
  assert.equal(q(buildTeamQuery({ route: 'central_sort', view: 'open' })).view, 'open');
  assert.equal(q(buildTeamQuery({ route: 'ir', view: 'board' })).view, undefined, 'unknown views are not sent');
});

test('team view cards and the queue list do not repeat a view', () => {
  const cards = TEAM_VIEW_CARDS.map((c) => c.key);
  assert.deepEqual(cards, ['all', 'breaches', 'awaiting', 'unpicked', 'resolved']);
  const queue = teamQueueOptions('admin').map((o) => o.key);
  for (const k of queue) assert.equal(cards.includes(k), false, k);
  assert.ok(queue.includes('mine'));
  assert.ok(queue.includes('failures'));
  assert.equal(teamQueueOptions('agent').some((o) => o.key === 'failures'), false);
});

test('an unknown route is not sent', () => {
  assert.equal(q(buildTeamQuery({ route: 'hub' })).route, undefined);
});

test('view chips follow the roles of the main tracker', () => {
  const keys = (r) => teamViewChips(r).map((c) => c.key);
  assert.ok(keys('agent').includes('mine'));
  assert.equal(keys('agent').includes('failures'), false);
  assert.equal(keys('agent').includes('pick_failures'), false);
  assert.ok(keys('team_lead').includes('failures'));
  assert.equal(keys('team_lead').includes('pick_failures'), false);
  assert.ok(keys('cm_lead').includes('pick_failures'));
  assert.ok(keys('admin').includes('failures'));
});

test('filter count counts the four select filters only', () => {
  assert.equal(teamFilterCount({ prio: 'P1', channel: '', istat: 'Open', ostat: '' }), 2);
  assert.equal(teamFilterCount({ zone: 'ISD', search: 'x' }), 0);
});

test('export has the same columns as the main tracker and escapes quotes', () => {
  const row = { issue_id: 'CB-1', submitted_at: '2026-11-14T10:00:00Z', merchant_name: 'Shop "A"', email: 'k@x.com', channel: 'KAM', zone: 'ISD' };
  const csv = toCsv([row]);
  assert.equal(csv.split('\n')[0], EXPORT_HEAD.map((h) => `"${h}"`).join(','));
  assert.ok(csv.includes('"Shop ""A"""'));
  const xml = toSpreadsheetML([row]);
  assert.ok(xml.includes('<Data ss:Type="String">Shop &quot;A&quot;</Data>'));
});

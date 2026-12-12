import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planCmPick, canBulkPick, cmPickButtonState } from '../lib/cmPick.mjs';
import { canPick } from '../lib/roles.js';
import { CARD_COLUMNS } from '../lib/escalationCardColumns.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const NOW = '2026-12-13T08:00:00.000Z';
const esc = (over = {}) => ({
  issue_id: 'CB-13-12-0001', channel: 'MX', kam_name: 'CM', cm_assigned: true, cm_owner_email: 'cm1@carrybee.com',
  business_pick_time: null, pick_due_at: '2026-12-13T08:10:00.000Z', row_version: 3, ...over,
});
const member = { role: 'cm_member', email: 'cm1@carrybee.com', display_name: 'CM One' };
const otherMember = { role: 'cm_member', email: 'cm2@carrybee.com', display_name: 'CM Two' };
const lead = { role: 'cm_lead', email: 'cmlead@carrybee.com', display_name: 'CM Lead' };

test('bulk pick: CM lead and admin only', () => {
  assert.equal(canBulkPick(lead), true);
  assert.equal(canBulkPick({ role: 'admin' }), true);
  assert.equal(canBulkPick(member), false);
  assert.equal(canBulkPick({ role: 'team_lead' }), false);
  assert.equal(canBulkPick(null), false);
});

test('plan: on-time pick sets Business Pick time once and takes the CM KAM name', () => {
  const p = planCmPick(member, esc(), NOW);
  assert.equal(p.error, undefined);
  assert.deepEqual(p.patch, { business_pick_time: NOW, row_version: 4, pick_missed: false, kam_name: 'CM One' });
  assert.equal(p.takesKam, true);
  assert.deepEqual(p.audit.map((a) => a.field_name), ['business_pick_time', 'kam_name']);
  assert.equal(p.audit[1].old_value, 'CM');
});

test('plan: a late pick is flagged; a named KAM is kept', () => {
  const p = planCmPick(lead, esc({ kam_name: 'Rahim', pick_due_at: '2026-12-13T07:00:00.000Z' }), NOW);
  assert.equal(p.patch.pick_missed, true);
  assert.equal(p.patch.kam_name, undefined);
  assert.equal(p.takesKam, false);
  assert.equal(p.audit.length, 1);
});

test('plan: the same blocks as the single pick', () => {
  assert.equal(planCmPick(member, esc({ cm_assigned: false }), NOW).status, 409);
  assert.equal(planCmPick(otherMember, esc(), NOW).status, 403);
  assert.equal(planCmPick({ role: 'team_lead', email: 'tl@carrybee.com' }, esc(), NOW).status, 403);
  assert.equal(planCmPick(lead, esc({ business_pick_time: NOW }), NOW).status, 400);
});

test('the row button uses canPick, which the list rows can now answer', () => {
  assert.equal(canPick(member, esc()), true);
  assert.equal(canPick(otherMember, esc()), false);
  assert.equal(canPick(lead, esc()), true);
  assert.equal(canPick(member, esc({ business_pick_time: NOW })), false);
  for (const f of ['channel', 'kam_name', 'cm_assigned', 'cm_owner_email', 'business_pick_time']) assert.ok(CARD_COLUMNS.includes(f), f);
  const route = read('app/api/escalations/route.js');
  for (const f of ['kam_name', 'cm_owner_email']) assert.match(route, new RegExp(`'${f}'`), `list route selects ${f}`);
});

test('single and bulk routes share the rule and only write an unpicked row', () => {
  const single = read('app/api/escalations/[id]/pick/route.js');
  const bulk = read('app/api/escalations/bulk-pick/route.js');
  for (const src of [single, bulk]) {
    assert.match(src, /planCmPick\(/);
    assert.match(src, /\.is\('business_pick_time', null\)/);
  }
  assert.match(bulk, /canBulkPick\(session\)/);
  assert.match(bulk, /isVisible\(scope, cur\)/);
});

test('row button: open until picked, then stays as a disabled picked button for the same people', () => {
  assert.equal(cmPickButtonState(member, esc()), 'open');
  assert.equal(cmPickButtonState(member, esc({ business_pick_time: NOW })), 'picked');
  assert.equal(cmPickButtonState(lead, esc({ business_pick_time: NOW })), 'picked');
  assert.equal(cmPickButtonState(otherMember, esc()), null);
  assert.equal(cmPickButtonState(otherMember, esc({ business_pick_time: NOW })), null);
  assert.equal(cmPickButtonState({ role: 'team_lead', email: 'tl@carrybee.com' }, esc()), null);
  assert.equal(cmPickButtonState(member, esc({ cm_assigned: false })), null);
  const btn = read('components/CmPickButton.js');
  assert.match(btn, /disabled=\{busy \|\| locked\}/);
  assert.match(btn, /setDone\(true\)/);
});

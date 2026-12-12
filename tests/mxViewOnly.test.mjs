// MX members see every issue but may change only the issues they raised themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canView, isViewOnlyFor, VIEW_ONLY_MESSAGE } from '../lib/roles.js';

const mx = { email: 'mafi@carrybee.com', role: 'mx', teams: ['IB'], display_name: 'Md Mojahidul Islam Mafi' };
const own = { issue_id: 'CB-1', email: 'Mafi@CarryBee.com', channel: 'MX', kam_name: 'CM' };
const otherMx = { issue_id: 'CB-2', email: 'rakib.c@carrybee.com', channel: 'MX', kam_name: 'Anik Ahamed' };
const kamRaised = { issue_id: 'CB-3', email: 'anik@carrybee.com', channel: 'KAM', kam_name: 'Other' };
const cmRaised = { issue_id: 'CB-4', email: 'tanzim@carrybee.com', channel: 'KAM', kam_name: 'CM' };

test('MX member sees own, other MX, KAM and CM raised issues', () => {
  for (const esc of [own, otherMx, kamRaised, cmRaised]) assert.equal(canView(mx, esc, null), true, esc.issue_id);
});

test('MX member is view only on issues raised by someone else', () => {
  assert.equal(isViewOnlyFor(mx, own), false, 'own issue (email case ignored)');
  assert.equal(isViewOnlyFor(mx, otherMx), true);
  assert.equal(isViewOnlyFor(mx, kamRaised), true);
  assert.equal(isViewOnlyFor(mx, cmRaised), true);
});

test('view-only rule applies to MX only', () => {
  for (const role of ['admin', 'requester', 'team_lead', 'cm_lead', 'cm_member']) {
    assert.equal(isViewOnlyFor({ email: 'x@carrybee.com', role }, kamRaised), false, role);
  }
  assert.equal(isViewOnlyFor(null, kamRaised), false);
  assert.ok(VIEW_ONLY_MESSAGE.length > 0);
});

test('every route that changes an issue refuses MX on issues they did not raise', () => {
  const routes = [
    'app/api/escalations/[id]/route.js',
    'app/api/escalations/[id]/escalate/route.js',
    'app/api/escalations/[id]/retry-sheet/route.js',
    'app/api/escalations/[id]/reescalate/route.js',
    'app/api/escalations/[id]/pick/route.js',
    'app/api/ir/[id]/kam-status/route.js',
  ];
  for (const r of routes) {
    const src = readFileSync(new URL(`../${r}`, import.meta.url), 'utf8');
    assert.match(src, /isViewOnlyFor\(session, (cur|parent)\)/, r);
    assert.match(src, /VIEW_ONLY_MESSAGE \}, \{ status: 403 \}/, r);
  }
});

test('tracker cards hide action buttons on view-only issues', () => {
  const page = readFileSync(new URL('../app/page.js', import.meta.url), 'utf8');
  assert.match(page, /const viewOnly = isViewOnlyFor\(user, e\)/);
  assert.match(page, /!viewOnly && !e\.escalated_to && <EscalateButton/);
  assert.match(page, /!viewOnly && s\.state === 'br'/);
  assert.match(page, /!viewOnly && e\.escalated_to && !isOnTeamSheet\(e\) && <RetrySheetButton/);
});

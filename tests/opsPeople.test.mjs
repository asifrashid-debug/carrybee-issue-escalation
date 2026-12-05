import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withOpsPeople } from '../lib/opsPeople.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const users = [
  { email: 'reporter@carrybee.com', display_name: 'Asif Rashid' },
  { email: 'cm@carrybee.com', display_name: 'Tanzim Iniat Islam' },
];

test('MX KAM issue exposes the reporter and named KAM as separate routing people', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-1', kam_name: 'Nazmul Huda' }],
    [{ issue_id: 'CB-1', email: 'reporter@carrybee.com', channel: 'MX' }],
    users,
  );
  assert.equal(row.raised_by, 'Asif Rashid');
  assert.equal(row.raised_by_email, 'reporter@carrybee.com');
  assert.equal(row.assigned_to, 'Nazmul Huda');
  assert.equal(row.assigned_to_role, 'KAM');
  assert.deepEqual(row.routing.raisedBy, {
    name: 'Asif Rashid', label: 'MX Team', role: 'MX', email: 'reporter@carrybee.com', initials: 'AR',
  });
  assert.deepEqual(row.routing.assignedTo, {
    name: 'Nazmul Huda', label: 'KAM owner', role: 'KAM', email: null, initials: 'NH',
  });
});

test('MX CM issue uses the individual CM owner when present', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-2', kam_name: 'CM' }],
    [{ issue_id: 'CB-2', email: 'reporter@carrybee.com', channel: 'MX', cm_owner_email: 'cm@carrybee.com' }],
    users,
  );
  assert.equal(row.assigned_to, 'Tanzim Iniat Islam');
  assert.equal(row.assigned_to_email, 'cm@carrybee.com');
  assert.equal(row.routing.assignedTo.label, 'CM owner');
  assert.equal(row.routing.assignedTo.role, 'CM');
});

test('MX CM issue falls back to the CM queue without an individual owner', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-3', kam_name: ' cm ' }],
    [{ issue_id: 'CB-3', email: 'reporter@carrybee.com', channel: 'mx' }],
    users,
  );
  assert.equal(row.assigned_to, 'CM queue');
  assert.equal(row.assigned_to_email, null);
  assert.equal(row.routing.assignedTo.label, 'CM queue');
  assert.equal(row.routing.assignedTo.initials, 'CQ');
});

test('reporter email is shown when no display name is available', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-4', kam_name: 'Nazmul Huda' }],
    [{ issue_id: 'CB-4', email: 'unknown@carrybee.com', channel: 'MX' }],
    users,
  );
  assert.equal(row.raised_by, 'unknown@carrybee.com');
  assert.equal(row.routing.raisedBy.name, 'unknown@carrybee.com');
});

test('primary escalation data wins over an OSD mirror for the same issue', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-5', kam_name: 'CM' }],
    [
      { issue_id: 'CB-5', email: 'reporter@carrybee.com', channel: 'MX', cm_owner_email: 'cm@carrybee.com' },
      { issue_id: 'CB-5', email: 'stale@carrybee.com', channel: 'MX' },
    ],
    users,
  );
  assert.equal(row.raised_by_email, 'reporter@carrybee.com');
  assert.equal(row.assigned_to_email, 'cm@carrybee.com');
});

test('OSD-only escalation data can supply the MX reporter', () => {
  const [row] = withOpsPeople(
    [{ issue_id: 'CB-6', kam_name: 'CM' }],
    [{ issue_id: 'CB-6', email: 'reporter@carrybee.com', channel: 'MX' }],
    users,
  );
  assert.equal(row.routing.raisedBy.name, 'Asif Rashid');
  assert.equal(row.routing.assignedTo.name, 'CM queue');
});

test('non-MX and unmatched rows do not get an MX routing row', () => {
  const [nonMx, unmatched] = withOpsPeople(
    [{ issue_id: 'CB-7', kam_name: 'Nazmul Huda' }, { issue_id: 'CB-8', kam_name: 'Nazmul Huda' }],
    [{ issue_id: 'CB-7', email: 'reporter@carrybee.com', channel: 'KAM' }],
    users,
  );
  assert.equal(nonMx.routing, null);
  assert.equal(nonMx.raised_by, 'Asif Rashid');
  assert.equal(nonMx.assigned_to, 'Nazmul Huda');
  assert.equal(unmatched.routing, null);
  assert.equal(unmatched.raised_by, null);
  assert.equal(unmatched.assigned_to, 'Nazmul Huda');
});

test('Ops Issues API enriches visible rows from primary and OSD escalation sources', () => {
  const route = read('app/api/ops-issues/route.js');
  assert.match(route, /import \{ withOpsPeople \}/);
  assert.match(route, /withPeople\(sb, osd, visibleOpsIssues/);
  assert.match(route, /from\('escalations'\)/);
  assert.match(route, /from\('osd_escalations'\)/);
  assert.match(route, /from\('users_roles'\)/);
  assert.match(route, /select\('email,display_name'\)/);
});

test('both comfortable and compact shared cards render the routing row', () => {
  const card = read('components/IssueCard.js');
  assert.match(card, /function RoutingPeople/);
  assert.match(card, /Raised by/);
  assert.match(card, /Assigned to/);
  assert.equal((card.match(/<RoutingPeople routing=\{routing\}/g) || []).length, 2);
  assert.match(card, /owner && !routing/);
});

test('Ops-KAM passes routing to cards and shows both people in the drawer', () => {
  const src = read('components/KamIssues.js');
  assert.match(src, /routing=\{i\.routing\}/);
  assert.match(src, /Raised by \$\{raisedBy\.name\}/);
  assert.match(src, /Raised by\{raisedBy\.label/);
  assert.match(src, /Assigned to\{assignedTo\.label/);
  assert.doesNotMatch(src, /Raised by \$\{issue\.kam_name/);
  assert.doesNotMatch(src, /Named KAM/);
});

test('routing styles cover light, compact, mobile and dark card views', () => {
  const css = read('app/issue-cards.css');
  assert.match(css, /\.icard-routing\{/);
  assert.match(css, /\.icard-compact \.icard-routing\{/);
  assert.match(css, /@media \(max-width:420px\)/);
  assert.match(css, /html\[data-theme=dark\] \.icard-routing\{/);
});

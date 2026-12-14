import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OPS_BULK_MAX, OPS_BULK_KINDS, bulkEligible, bulkSelectable, parseBulkBody, planBulkItem, bulkSummary, reasonSummary } from '../lib/opsBulk.mjs';
import { L } from '../lib/opsIssues.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const kam = { email: 'a@example.com', role: 'requester', display_name: 'Rahim Uddin', kam_aliases: [] };
const admin = { email: 'boss@example.com', role: 'admin', display_name: 'Rahim Uddin' };
const NOW = new Date('2026-12-14T08:00:00Z');
const issue = (over = {}) => ({ issue_id: 'OPS-1', kam_name: 'Rahim Uddin', issue_status: 'Raised', validation: null, kam_feedback: null, raised_at: '2026-12-14T06:00:00Z', ...over });

test('the bulk bar offers exactly Pick, Validation, KAM feedback and Resolve, one full page (100) at a time', () => {
  assert.deepEqual(Object.keys(OPS_BULK_KINDS), ['pick', 'validation', 'kam_feedback', 'resolve']);
  assert.equal(OPS_BULK_MAX, 100);
});

test('eligibility follows the list flags and the lifecycle step', () => {
  const raised = { issue_status: 'Raised', can_manage: true, can_edit: false };
  const picked = { issue_status: 'Picked', can_manage: true, can_edit: true };
  const working = { issue_status: 'In Progress', can_manage: true, can_edit: true };
  const closed = { issue_status: 'Resolved', can_manage: false, can_edit: true };
  const notMine = { issue_status: 'Raised', can_manage: false, can_edit: false };
  assert.equal(bulkEligible(raised, 'pick'), true);
  assert.equal(bulkEligible(picked, 'pick'), false);
  assert.equal(bulkEligible(raised, 'validation'), false);
  assert.equal(bulkEligible(picked, 'kam_feedback'), true);
  assert.equal(bulkEligible(picked, 'resolve'), false);
  assert.equal(bulkEligible(working, 'resolve'), true);
  assert.equal(bulkEligible(closed, 'resolve'), false);
  assert.equal(bulkEligible(closed, 'validation'), true);
  assert.equal(bulkSelectable(notMine), false);
  assert.equal(bulkSelectable(raised), true);
});

test('the request body is checked before anything is read', () => {
  assert.match(parseBulkBody(null).error, /JSON/);
  assert.match(parseBulkBody({ issue_ids: [], action: 'pick' }).error, /at least one/);
  const many = Array.from({ length: 101 }, (_, i) => `OPS-${i}`);
  assert.match(parseBulkBody({ issue_ids: many, action: 'pick' }).error, /up to 100/);
  assert.equal(parseBulkBody({ issue_ids: many.slice(0, 100), action: 'pick' }).ids.length, 100);
  assert.match(parseBulkBody({ issue_ids: ['A'], action: 'start' }).error, /pick or resolve/);
  assert.match(parseBulkBody({ issue_ids: ['A'], action: 'pick', validation: 'Valid' }).error, /one of/);
  assert.match(parseBulkBody({ issue_ids: ['A'], validation: 'Maybe' }).error, /Validation must be/);
  assert.match(parseBulkBody({ issue_ids: ['A'], kam_feedback: '   ' }).error, /Write the KAM feedback/);
  assert.deepEqual(parseBulkBody({ issue_ids: ['A', 'A', ' B '], action: 'resolve' }), { ids: ['A', 'B'], kind: 'resolve', value: null });
  assert.deepEqual(parseBulkBody({ issue_ids: ['A'], validation: 'Duplicate' }), { ids: ['A'], kind: 'validation', value: 'Duplicate' });
  assert.deepEqual(parseBulkBody({ issue_ids: ['A'], kam_feedback: '  Called the merchant  ' }), { ids: ['A'], kind: 'kam_feedback', value: 'Called the merchant' });
});

test('bulk Pick and Resolve use the single-issue lifecycle, guarded on the current status', () => {
  const pick = planBulkItem(issue(), { kind: 'pick' }, kam, NOW);
  assert.deepEqual(pick.guard, { col: 'issue_status', value: 'Raised' });
  assert.equal(pick.patch.issue_status, 'Picked');
  assert.equal(pick.patch.picked_by, kam.email);
  assert.equal(pick.patch.picked_at, NOW.toISOString());
  assert.deepEqual(pick.cells, { [L.issue_status]: 'Picked' });
  assert.equal(pick.rollback.issue_status, 'Raised');

  const resolve = planBulkItem(issue({ issue_status: 'In Progress' }), { kind: 'resolve' }, kam, NOW);
  assert.deepEqual(resolve.guard, { col: 'issue_status', value: 'In Progress' });
  assert.equal(resolve.patch.issue_status, 'Resolved');
  assert.equal(resolve.patch.closed_by, kam.email);

  assert.match(planBulkItem(issue({ issue_status: 'Picked' }), { kind: 'pick' }, kam, NOW).skip, /Already picked/);
  assert.match(planBulkItem(issue({ issue_status: 'Picked' }), { kind: 'resolve' }, kam, NOW).skip, /needs In Progress/);
  assert.match(planBulkItem(issue({ issue_status: 'Resolved' }), { kind: 'resolve' }, kam, NOW).skip, /Already resolved/);
});

test('only the named KAM can act; admin stays read-only; a missing issue is skipped', () => {
  assert.equal(planBulkItem(issue({ kam_name: 'Someone Else' }), { kind: 'pick' }, kam, NOW).skip, 'Not named to you');
  assert.equal(planBulkItem(issue(), { kind: 'pick' }, admin, NOW).skip, 'Not named to you');
  assert.equal(planBulkItem(null, { kind: 'pick' }, kam, NOW).skip, 'Not found');
});

test('bulk validation and feedback need the pick, and start a Picked issue like a single save', () => {
  assert.equal(planBulkItem(issue(), { kind: 'validation', value: 'Valid' }, kam, NOW).skip, 'Pick it first');
  assert.equal(planBulkItem(issue(), { kind: 'kam_feedback', value: 'Done' }, kam, NOW).skip, 'Pick it first');

  const v = planBulkItem(issue({ issue_status: 'Picked' }), { kind: 'validation', value: 'Valid' }, kam, NOW);
  assert.deepEqual(v.guard, { col: 'issue_status', value: 'Picked' });
  assert.equal(v.patch.validation, 'Valid');
  assert.equal(v.patch.validated_by, kam.email);
  assert.equal(v.patch.issue_status, 'In Progress');
  assert.deepEqual(v.cells, { [L.validation]: 'Valid', [L.issue_status]: 'In Progress' });
  assert.equal(v.rollback.issue_status, 'Picked');
  assert.equal(v.rollback.validation, null);

  const f = planBulkItem(issue({ issue_status: 'In Progress', kam_feedback: 'old' }), { kind: 'kam_feedback', value: 'Called the merchant' }, kam, NOW);
  assert.equal(f.guard, null);
  assert.deepEqual(f.patch, { kam_feedback: 'Called the merchant' });
  assert.deepEqual(f.rollback, { kam_feedback: 'old' });
  assert.deepEqual(f.cells, { [L.kam_feedback]: 'Called the merchant' });

  const closed = planBulkItem(issue({ issue_status: 'Resolved' }), { kind: 'validation', value: 'Invalid' }, kam, NOW);
  assert.equal(closed.patch.issue_status, undefined);
  assert.equal(closed.patch.validation, 'Invalid');

  assert.equal(planBulkItem(issue({ issue_status: 'In Progress', validation: 'Valid' }), { kind: 'validation', value: 'Valid' }, kam, NOW).skip, 'Already Valid');
  assert.equal(planBulkItem(issue({ issue_status: 'In Progress', kam_feedback: 'Done' }), { kind: 'kam_feedback', value: 'Done' }, kam, NOW).skip, 'Same feedback already saved');
});

test('result lines count each outcome and group the reasons', () => {
  assert.equal(bulkSummary('pick', { updated: [1, 2], skipped: [1], failed: [] }), '2 picked · 1 skipped');
  assert.equal(bulkSummary('resolve', { updated: [], skipped: [], failed: [1] }), '0 resolved · 1 failed');
  assert.equal(reasonSummary([{ reason: 'Pick it first' }, { reason: 'Already Valid' }, { reason: 'Pick it first' }]), 'Pick it first (2), Already Valid (1)');
});

test('the bulk route checks each issue, writes each sheet once, and mirrors to OSD after the response', () => {
  const route = read('app/api/ops-issues/bulk/route.js');
  assert.match(route, /requireUser\(\)/);
  assert.match(route, /canOpenTab\(user\.role, 'kam_issues'\)/);
  assert.match(route, /user\.role === 'admin'/);
  assert.match(route, /parseBulkBody\(/);
  assert.match(route, /planBulkItem\(issue, parsed, user, now\)/);
  assert.match(route, /applyBulkIssueChanges\(items\)/);
  assert.match(route, /invalidateOpsIssuesCache\(\)/);
  assert.match(route, /after\(async \(\) => \{[\s\S]*mirrorOpsIssuesToOsdQueued\(updatedIds\)/);

  const sync = read('lib/opsIssueSync.js');
  const fn = sync.slice(sync.indexOf('export async function applyBulkIssueChanges'), sync.indexOf('export async function applyLifecycle'));
  assert.ok(fn.length > 100, 'applyBulkIssueChanges exists');
  assert.match(fn, /if \(it\.guard\) q = q\.eq\(it\.guard\.col, it\.guard\.value\)/);
  assert.match(fn, /range: rangeOn\(tab, 'A1:A'\)/, 'reads column A once per sheet');
  assert.equal((fn.match(/values\.batchUpdate/g) || []).length, 1, 'one batch write per sheet');
  assert.match(fn, /await undo\(it, `Sheet write failed/);
  assert.match(fn, /Issue row not found on the sheet/);
});

test('the Ops-KAM list wires checkboxes, Select all and the bulk bar', () => {
  const list = read('components/KamIssues.js');
  assert.match(list, /import OpsKamBulkBar from '\.\/OpsKamBulkBar'/);
  assert.match(list, /fetch\('\/api\/ops-issues\/bulk'/);
  assert.match(list, /leading=\{bulkSelectable\(i\) \? <input type="checkbox"/);
  assert.match(list, /canSelect=\{bulkSelectable\}/);
  assert.match(list, /className="ok-selall"/);
  assert.match(list, /mutationRef\.current = true;[\s\S]*load\(\{ fresh: true \}\)/);

  const table = read('components/OpsKamTable.js');
  assert.match(table, /canSelect\(i\) && <input type="checkbox"/);

  const bar = read('components/OpsKamBulkBar.js');
  for (const label of ['Pick (', 'Validation (', 'KAM feedback (', 'Resolve (']) assert.ok(bar.includes(label), label);
  assert.match(bar, /window\.confirm\(/);
  assert.match(bar, /KAM_FEEDBACK_QUICK_REPLIES\.map/);
  assert.match(bar, /VALIDATIONS\.map/);
});

test('Select all is easy to find: a row above the list, the table header and the bulk bar', () => {
  const list = read('components/KamIssues.js');
  assert.match(list, /className=\{`ok-selrow/);
  assert.match(list, /Select all \$\{fmtN\(Math\.min\(selectableIds\.length, OPS_BULK_MAX\)\)\}/);
  assert.match(list, /el\.indeterminate = selectedRows\.length > 0 && !pageAllSelected/);
  assert.match(list, /onTogglePage=\{togglePage\}/);
  assert.match(list, /onSelectAll=\{pageAllSelected \? null : togglePage\}/);
  assert.doesNotMatch(list.slice(list.indexOf('className="ok-bar-r"'), list.indexOf('className="ok-bar-r"') + 300), /ok-selall/, 'no longer hidden beside the view switch');

  const table = read('components/OpsKamTable.js');
  assert.match(table, /aria-label="Select every issue on this page"/);
  assert.match(table, /el\.indeterminate = someSelected/);

  const bar = read('components/OpsKamBulkBar.js');
  assert.match(bar, /Select all \{selectableCount\}/);
});

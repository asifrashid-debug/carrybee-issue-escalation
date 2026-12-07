import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feedbackStartPatch } from '../lib/opsLifecycle.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = new Date('2026-12-07T10:00:00.000Z');

test('a content feedback save on a Picked issue starts it with the start-action shape', () => {
  const plan = feedbackStartPatch({ issue_status: 'Picked', in_progress_at: null }, true, NOW);
  assert.deepEqual(plan.patch, { issue_status: 'In Progress', in_progress_at: '2026-12-07T10:00:00.000Z' });
  assert.deepEqual(plan.rollback, { issue_status: 'Picked', in_progress_at: null });
  assert.deepEqual(plan.cells, { J: 'In Progress' }); // L.issue_status is column J
});

test('rollback restores a pre-existing in_progress_at', () => {
  const plan = feedbackStartPatch({ issue_status: 'Picked', in_progress_at: '2026-12-06T08:00:00.000Z' }, true, NOW);
  assert.equal(plan.rollback.in_progress_at, '2026-12-06T08:00:00.000Z');
});

test('no transition without content, or outside Picked', () => {
  assert.equal(feedbackStartPatch({ issue_status: 'Picked' }, false, NOW), null);
  assert.equal(feedbackStartPatch({ issue_status: 'Picked' }, '', NOW), null);
  assert.equal(feedbackStartPatch({ issue_status: 'Raised' }, true, NOW), null);
  assert.equal(feedbackStartPatch({ issue_status: 'In Progress' }, true, NOW), null);
  assert.equal(feedbackStartPatch({ issue_status: 'Resolved' }, true, NOW), null);
  assert.equal(feedbackStartPatch({ issue_status: 'Not Resolved' }, true, NOW), null);
  assert.equal(feedbackStartPatch(null, true, NOW), null);
  assert.equal(feedbackStartPatch(undefined, true, NOW), null);
});

test('all three tracker save paths wire the auto-start and guard the claim', () => {
  const sync = read('lib/opsIssueSync.js');
  assert.match(sync, /import \{ planSyncLifecycle, feedbackStartPatch \} from '\.\/opsLifecycle\.mjs'/);
  assert.equal((sync.match(/feedbackStartPatch\(issue,/g) || []).length, 3, 'validation, combined and feedback-only saves');
  assert.match(sync, /const guard = start \? \{ col: 'issue_status', value: 'Picked' \} : null;/);
  // feedback-only save writes the status cell J next to L and guards the DB update
  assert.match(sync, /\{ range: rangeOn\(tab, `\$\{L\.issue_status\}\$\{row\}`\), values: \[\[start\.patch\.issue_status\]\] \}/);
  assert.match(sync, /if \(start\) q = q\.eq\('issue_status', 'Picked'\)/);
  assert.match(sync, /if \(start && !data\) throw new OpsError\(409, 'The issue changed\. Reload the page and try again\.'\)/);
  assert.match(sync, /return \{ row, kam_feedback: text, \.\.\.\(start \? start\.patch : \{\}\) \}/);
});

test('the route returns the start fields for a feedback-only save', () => {
  const route = read('app/api/ops-issues/[id]/route.js');
  assert.match(route, /const fbPatch = await saveKamFeedback\(issue, parsed\.value\)/);
  assert.match(route, /return saved\(issue, fbPatch\)/);
  // existing gate order stays: pick-required check before any write
  assert.ok(route.indexOf('const pickRequired') < route.indexOf('await saveKamFeedback'));
});

test('the tracker save message announces the automatic status move', () => {
  const ui = read('components/KamIssues.js');
  assert.match(ui, /const willStart = issue\.issue_status === 'Picked' && hasContent/);
  assert.match(ui, /status set to In Progress/);
  // the explicit start button remains for Picked issues without feedback
  assert.match(ui, /Picked: \[\{ action: 'start', label: 'Mark In Progress' \}\]/);
});

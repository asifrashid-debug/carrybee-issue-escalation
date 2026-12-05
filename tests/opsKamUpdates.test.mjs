import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('KAM feedback justification is required but has no 20-character minimum', () => {
  const route = read('app/api/escalations/[id]/feedback-justification/route.js');
  const inline = read('components/KamFeedbackAction.js');
  const drawer = read('components/IssueDrawer.js');
  assert.match(route, /if \(!text\)/);
  assert.doesNotMatch(route, /text\.length < 20/);
  for (const src of [inline, drawer]) {
    assert.doesNotMatch(src, /at least 20 characters|length < 20|length >= 20/);
  }
  assert.match(inline, /Justification is required\./);
  assert.match(inline, /!justification\.trim\(\)/);
  assert.match(drawer, /!String\(drafts\.just \|\| ''\)\.trim\(\)/);

  const migration = read('supabase/migrations/041_feedback_justification_no_min_length.sql');
  assert.match(migration, /DROP CONSTRAINT IF EXISTS kam_feedback_justifications_justification_check/);
  assert.match(migration, /char_length\(btrim\(justification\)\) > 0/);
  assert.doesNotMatch(migration, />= 20/);
});

test('Ops-KAM cards remove Open and offer a direct Pick issue action for Raised issues', () => {
  const ui = read('components/KamIssues.js');
  const card = read('components/IssueCard.js');
  assert.match(card, /cardAction !== undefined \? cardAction : defaultAction/);
  assert.match(ui, /cardAction=\{i\.can_manage && i\.issue_status === 'Raised'/);
  assert.match(ui, /body: JSON\.stringify\(\{ action: 'pick' \}\)/);
  assert.match(ui, /Pick issue/);
  assert.doesNotMatch(ui, />Open</);
});

test('Ops-KAM validation and KAM feedback share one persisted save action', () => {
  const ui = read('components/KamIssues.js');
  const route = read('app/api/ops-issues/[id]/route.js');
  const sync = read('lib/opsIssueSync.js');
  assert.match(ui, /function saveDetails\(\)/);
  assert.match(ui, /if \(validationDirty\) body\.validation = validation/);
  assert.match(ui, /if \(feedbackDirty\) body\.kam_feedback = text/);
  assert.match(ui, /Save validation & feedback/);
  assert.doesNotMatch(ui, />Save validation</);
  assert.doesNotMatch(ui, />Save feedback</);

  assert.match(route, /kinds\.includes\('action'\) && kinds\.length !== 1/);
  assert.match(route, /if \(validationPlan && parsed\)/);
  assert.match(route, /saveValidationAndKamFeedback\(issue, validationPlan, parsed\.value\)/);
  assert.match(sync, /const cells = \{ \.\.\.validationPlan\.cells, \[L\.kam_feedback\]: text \?\? '' \}/);
});
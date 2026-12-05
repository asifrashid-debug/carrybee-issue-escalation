// New KAM feedback outcomes must be accepted by the UI, API and database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NEW = ['Auto Resolved (HUB No Response)', 'Not executed as requested'];

test('the feedback dropdown has the three existing and two new outcomes in order', async () => {
  const { FEEDBACK_OUTCOMES } = await import('../lib/feedback.js');
  assert.deepEqual(FEEDBACK_OUTCOMES, [
    'Resolved',
    'Not Resolved',
    'Improper Remarks',
    ...NEW,
  ]);
});

test('the drawer and card action share the same outcome list', () => {
  const drawer = read('components/IssueDrawer.js');
  const action = read('components/KamFeedbackAction.js');
  assert.match(drawer, /import \{ FEEDBACK_OUTCOMES, isResolvedFeedback \} from '\.\.\/lib\/feedback'/);
  assert.match(drawer, /FEEDBACK_OUTCOMES\.map/);
  assert.doesNotMatch(drawer, /const FB_OUTCOMES/);
  assert.match(action, /FEEDBACK_OUTCOMES\.map/);
});

test('Auto Resolved closes an issue through the shared resolved-outcome rule', () => {
  const route = read('app/api/escalations/[id]/route.js');
  assert.match(route, /isResolvedFeedback/);
  assert.match(route, /isResolvedFeedback\(body\.kam_feedback_status\)/);
});

test('the database migration allows both new outcome values', () => {
  const sql = read('supabase/migrations/040_kam_feedback_outcomes.sql');
  for (const outcome of NEW) assert.ok(sql.includes(`'${outcome}'`), outcome);
  assert.match(sql, /DROP CONSTRAINT IF EXISTS escalations_kam_feedback_status_check/);
  assert.match(sql, /ADD CONSTRAINT escalations_kam_feedback_status_check/);
});

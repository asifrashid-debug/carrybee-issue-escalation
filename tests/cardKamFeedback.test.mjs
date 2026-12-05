// The card action replaces Open on escalation cards. It must open the drawer
// from the card itself, but never from the KAM feedback control, and must use
// the same three outcomes and justification flow as the drawer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('shared card opens its drawer from the card, not from the KAM feedback action', () => {
  const card = read('components/IssueCard.js');
  assert.match(card, /import KamFeedbackAction from '\.\/KamFeedbackAction'/);
  assert.match(card, /const open = \(\) => onOpen\?\.\(issueId\)/);
  assert.match(card, /onClick=\{open\}/);
  assert.match(card, /kamFeedbackAction\s*\?\s*<KamFeedbackAction/);
  assert.match(card, /<KamFeedbackAction issueId=\{issueId\} onChanged=\{onKamFeedbackChanged\} \/>/);
});

test('KAM feedback menu offers every configured outcome', () => {
  const action = read('components/KamFeedbackAction.js');
  const feedback = read('lib/feedback.js');
  assert.match(feedback, /Auto Resolved \(HUB No Response\)/);
  assert.match(feedback, /Not executed as requested/);
  assert.match(action, /FEEDBACK_OUTCOMES\.map/);
  assert.match(action, />KAM feedback</);
  assert.match(action, /aria-haspopup="menu"/);
  assert.match(action, /feedbackQuickAction\(next\)/);
});

test('a missed feedback window opens a justification popup before activating outcomes', () => {
  const action = read('components/KamFeedbackAction.js');
  assert.match(action, /action\.kind === 'justify'/);
  assert.match(action, /role="dialog"/);
  assert.match(action, /Justification is required\./);
  assert.doesNotMatch(action, /at least 20 characters|length < 20/);
  assert.match(action, /feedback-justification/);
  assert.match(action, /KAM feedback is now active/);
  // Justification is followed by the outcome menu; no drawer navigation.
  assert.match(action, /setJustifying\(false\);\s*setMenuOpen\(true\)/);
  assert.doesNotMatch(action, /onOpen/);
});

test('the quick action writes through the existing audited escalation API and refreshes the card', () => {
  const action = read('components/KamFeedbackAction.js');
  assert.match(action, /method: 'PATCH'/);
  assert.match(action, /kam_feedback_status: outcome/);
  assert.match(action, /source: 'tracker_card'/);
  assert.match(action, /onChanged\?\.\(\)/);
});

test('the main tracker and all shared tracker cards wire the inline feedback action', () => {
  assert.match(read('app/page.js'), /kamFeedbackAction/);
  assert.match(read('components/TrackerCard.js'), /kamFeedbackAction/);
  for (const path of ['components/IrIssues.js', 'components/RouteIssues.js']) {
    assert.match(read(path), /onKamFeedbackChanged=\{t\.reload\}/);
  }
});

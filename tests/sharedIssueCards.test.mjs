// Every operational issue list uses the same card and view toggle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('IR, Central Sort and TNL render the shared IssueCard through TrackerCard', () => {
  const tracker = read('components/TrackerCard.js');
  const ir = read('components/IrIssues.js');
  const routes = read('components/RouteIssues.js');
  assert.match(tracker, /import IssueCard from '\.\/IssueCard'/);
  assert.match(tracker, /<IssueCard\b/);
  assert.match(ir, /<TrackerCard\b/);
  assert.match(routes, /<TrackerCard\b/);
});

test('IR, Central Sort and TNL expose Table, Cards and Compact views', () => {
  for (const path of ['components/IrIssues.js', 'components/RouteIssues.js']) {
    const src = read(path);
    assert.match(src, /useListLayout\(\)/);
    assert.match(src, /<IssueCardViewToggle\b[^>]*withTable/);
    assert.match(src, /<TrackerTable\b/);
    assert.match(src, /className="icard-list"/);
    assert.match(src, /compact=\{cardView === 'compact'\}/);
    // The table keeps the cards' inline KAM feedback control.
    assert.match(src, /<KamFeedbackAction issueId=\{r\.issue_id\} onChanged=\{t\.reload\} \/>/);
  }
  // Phones never get the table: the layout hook falls back to cards below 760px.
  const toggle = read('components/IssueCardViewToggle.js');
  assert.match(toggle, /matchMedia\('\(max-width: 760px\)'\)/);
  assert.match(toggle, /narrow && value === 'table' \? 'cards' : value/);
});

test('Ops-KAM uses only the shared card styling, not legacy card effects', () => {
  const src = read('components/KamIssues.js');
  assert.match(src, /<IssueCard\b/);
  assert.doesNotMatch(src, /ops-card|ops-enter/);
});

test('cards without a leading checkbox use the full card width', () => {
  const css = read('app/issue-cards.css');
  const rules = css.match(/(?:^|\n)\s*\.icard-no-leading\{[^}]+\}/g) || [];
  assert.ok(rules.length >= 2, 'desktop and mobile no-leading rules should exist');
  for (const rule of rules) {
    assert.match(rule, /grid-template-columns:minmax\(0,1fr\)/);
  }
});

test('recent tracker updates are visible on shared cards', () => {
  const card = read('components/IssueCard.js');
  const css = read('app/issue-cards.css');
  assert.match(card, /update\?\.recent/);
  assert.match(card, /icard-update-badge/);
  assert.match(css, /\.icard-updated\{/);
  assert.match(css, /@keyframes icard-update-glow/);
});

test('cards anchor injected absolute status controls to the card', () => {
  const css = read('app/issue-cards.css');
  const rule = css.match(/(?:^|\n)\s*\.icard\{([^}]+)\}/)?.[1] || '';
  assert.match(rule, /(?:^|;)\s*position:relative(?:;|$)/);
});

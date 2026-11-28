// The IR, Central Sort and TNL tabs each have two views: Issues (cards) and Analytics (charts).
// Only one shows at a time. Checked by reading the source, the same way as tests/hubTabNames.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ir = readFileSync(new URL('../components/IrIssues.js', import.meta.url), 'utf8');
const route = readFileSync(new URL('../components/RouteIssues.js', import.meta.url), 'utf8');
const tabs = readFileSync(new URL('../components/TeamTabs.js', import.meta.url), 'utf8');

test('two views, Issues first, Analytics second', () => {
  const views = [...tabs.matchAll(/\{ id: '([a-z]+)', label: '([A-Za-z]+)' \}/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(views, [['issues', 'Issues'], ['analytics', 'Analytics']]);
});

for (const [name, src, analytics] of [['IrIssues', ir, '<IrAnalytics />'], ['RouteIssues', route, '<RouteAnalytics route={route} label={label} />']]) {
  test(`${name} shows the tab switch and only renders the analytics on the Analytics view`, () => {
    assert.ok(src.includes('<TeamTabs'), 'has the Issues / Analytics switch');
    assert.ok(src.includes("useState('issues')"), 'starts on Issues');
    const at = src.indexOf(analytics);
    assert.ok(at > 0, 'analytics component present');
    const before = src.slice(0, at);
    assert.ok(/view === 'analytics'\s*\?/.test(before), 'analytics only when the Analytics view is selected');
    assert.ok(src.indexOf('<TrackerCard') > at, 'cards are in the Issues branch after the analytics ternary');
  });
}

// The escalate menu and confirmation must not be an inline popover in the card (it overflowed on phones).
// Checked by reading the source, the same way as tests/teamTabs.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../components/EscalateButton.js', import.meta.url), 'utf8');

test('the menu and confirm open through a portal on document.body', () => {
  assert.ok(src.includes("import { createPortal } from 'react-dom'"));
  assert.ok(/createPortal\(/.test(src));
  assert.ok(/document\.body/.test(src));
});

test('the dialog is centred and fits a phone screen', () => {
  assert.ok(src.includes("position: 'fixed'"));
  assert.ok(src.includes("width: 'min(340px, 100%)'"));
  assert.equal(/minWidth:\s*240/.test(src), false, 'no fixed minimum width inside the card');
  assert.equal(/position:\s*'absolute'/.test(src), false, 'no absolute popover inside the card');
});

test('clicks and keys in the dialog do not reach the card', () => {
  assert.ok(/onClick=\{\(ev\) => \{ stop\(ev\)/.test(src), 'backdrop click stops propagation');
  assert.ok(/onKeyDown=\{\(ev\) => \{ stop\(ev\)/.test(src), 'backdrop key stops propagation');
});

test('Escape and a backdrop tap close it, but not while sending', () => {
  assert.ok(/ev\.key === 'Escape' && !busy/.test(src));
  assert.ok(/ev\.target === ev\.currentTarget && !busy/.test(src));
});

test('the escalation API call is unchanged', () => {
  assert.ok(src.includes('/api/escalations/${encodeURIComponent(issueId)}/escalate'));
  assert.ok(src.includes("mail_subject: team.key === 'ir' ? subject : undefined"));
});

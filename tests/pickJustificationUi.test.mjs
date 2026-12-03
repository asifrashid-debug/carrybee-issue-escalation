import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('CM pick justification uses the reason dropdown instead of a written box', () => {
  const drawer = read('components/IssueDrawer.js');
  assert.match(drawer, /PICK_JUSTIFICATION_REASONS\.map/);
  assert.match(drawer, /<select className="inp" value=\{drafts\.pjust/);
  assert.match(drawer, /disabled=\{!!busy \|\| !drafts\.pjust\}/);
  assert.doesNotMatch(drawer, /Why the pick was missed/);
});

test('CM pick justification API accepts only supported reasons', () => {
  const route = read('app/api/escalations/[id]/pick-justification/route.js');
  assert.match(route, /isPickJustificationReason\(text\)/);
  assert.doesNotMatch(route, /text\.length < 20/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OPS_ISSUES_CACHE_MS,
  OPS_ISSUES_CACHE_MAX_VIEWERS,
  getOpsIssuesCache,
  setOpsIssuesCache,
  invalidateOpsIssuesCache,
} from '../lib/opsIssuesCache.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Ops Issues cache expires at the documented boundary', () => {
  invalidateOpsIssuesCache();
  const rows = [{ issue_id: 'CB-1', issue_status: 'Raised' }];
  setOpsIssuesCache('kam@example.com', rows, 1000);
  assert.equal(getOpsIssuesCache('kam@example.com', 1000 + OPS_ISSUES_CACHE_MS - 1), rows);
  assert.equal(getOpsIssuesCache('kam@example.com', 1000 + OPS_ISSUES_CACHE_MS), null);
});

test('a mutation can invalidate one viewer or every viewer', () => {
  invalidateOpsIssuesCache();
  const kamRows = [{ issue_id: 'CB-1' }];
  const adminRows = [{ issue_id: 'CB-1' }, { issue_id: 'CB-2' }];
  setOpsIssuesCache('kam@example.com', kamRows, 1000);
  setOpsIssuesCache('admin@example.com', adminRows, 1000);

  invalidateOpsIssuesCache('kam@example.com');
  assert.equal(getOpsIssuesCache('kam@example.com', 1001), null);
  assert.equal(getOpsIssuesCache('admin@example.com', 1001), adminRows);

  invalidateOpsIssuesCache();
  assert.equal(getOpsIssuesCache('admin@example.com', 1001), null);
});

test('Ops Issues cache stays bounded by evicting the oldest viewer', () => {
  invalidateOpsIssuesCache();
  for (let i = 0; i < OPS_ISSUES_CACHE_MAX_VIEWERS; i++) {
    setOpsIssuesCache(`viewer-${i}@example.com`, [{ issue_id: `CB-${i}` }], 1000);
  }
  setOpsIssuesCache('newest@example.com', [{ issue_id: 'CB-new' }], 1001);
  assert.equal(getOpsIssuesCache('viewer-0@example.com', 1001), null);
  assert.deepEqual(getOpsIssuesCache('newest@example.com', 1001), [{ issue_id: 'CB-new' }]);
});

test('Ops Issues GET uses the shared cache and supports a post-save fresh bypass', () => {
  const route = read('app/api/ops-issues/route.js');
  assert.match(route, /import \{ getOpsIssuesCache, setOpsIssuesCache \}/);
  assert.match(route, /searchParams\.get\('fresh'\) === '1'/);
  assert.match(route, /fresh \? null : getOpsIssuesCache\(key\)/);
  assert.match(route, /setOpsIssuesCache\(key, rows\)/);
});

test('successful Ops Issues mutations invalidate the list and defer the OSD mirror', () => {
  const route = read('app/api/ops-issues/[id]/route.js');
  assert.match(route, /import \{ after, NextResponse \} from 'next\/server'/);
  assert.match(route, /import \{ mirrorOpsIssueToOsdQueued \}/);
  assert.match(route, /await mirrorOpsIssueToOsdQueued\(issueId\)/);
  assert.match(route, /import \{ invalidateOpsIssuesCache \}/);
  assert.match(route, /after\(async \(\) =>/);
  assert.match(route, /invalidateOpsIssuesCache\(\)/);
  assert.match(route, /return saved\(issue, patch\)/);
  // the feedback-only save echoes the save result (kam_feedback, and the auto-start fields when it applies)
  assert.match(route, /return saved\(issue, fbPatch\)/);
  assert.match(read('lib/opsIssueSync.js'), /return \{ row, kam_feedback: text, \.\.\.\(start \? start\.patch : \{\}\) \}/);
});

test('the request path no longer waits for the best-effort OSD mirror', () => {
  const sync = read('lib/opsIssueSync.js');
  assert.doesNotMatch(sync, /mirrorOpsIssueToOsd/);
  assert.match(sync, /await writeOpsCells\(issue, cells\)/);
  assert.match(sync, /The route schedules the best-effort OSD mirror after the response/);
});

test('post-response OSD mirrors are serialized to protect the shared sheet', () => {
  const mirror = read('lib/opsMirror.mjs');
  assert.match(mirror, /let opsIssueMirrorQueue = Promise\.resolve\(\)/);
  assert.match(mirror, /opsIssueMirrorQueue\.then\(\(\) => mirrorOpsIssueToOsd\(issueId\)\)/);
  assert.match(mirror, /opsIssueMirrorQueue = job\.catch\(\(\) => \{\}\)/);
});

test('KAM lifecycle clicks are optimistic, duplicate-safe and reload fresh', () => {
  const ui = read('components/KamIssues.js');
  assert.match(ui, /const busyRef = useRef\(false\)/);
  assert.match(ui, /if \(busyRef\.current\) return/);
  assert.match(ui, /applyAction\(issue, action, viewer \|\| '', new Date\(\)\)/);
  assert.match(ui, /mutation: 'start'/);
  assert.match(ui, /mutation: 'end'/);
  assert.match(ui, /load\(\{ fresh: true \}\)/);
  assert.match(ui, /if \(seq !== loadSeq\.current\) return/);
  assert.match(ui, /if \(mutationRef\.current\) return/);
});

test('Raised issues cannot submit validation or feedback through the API', () => {
  const route = read('app/api/ops-issues/[id]/route.js');
  assert.match(route, /requirePickedForFeedback/);
  assert.match(route, /const pickRequired = requirePickedForFeedback\(issue\);\s*if \(pickRequired\) return fail\(pickRequired\.status, pickRequired\.error\);/);
  assert.match(route, /await saveKamFeedback\(issue, parsed\.value\)/);
  assert.ok(route.indexOf('const pickRequired') < route.indexOf('await saveKamFeedback'), 'feedback is gated before any write');

  const lifecycle = read('lib/opsLifecycle.mjs');
  assert.match(lifecycle, /const pickRequired = requirePickedForFeedback\(issue\);\s*if \(pickRequired\) return pickRequired;/);
});

test('the issue list separates Raised lifecycle actions from locked feedback editing', () => {
  const route = read('app/api/ops-issues/route.js');
  assert.match(route, /canManageOpsLifecycle, canProvideOpsFeedback/);
  assert.match(route, /can_edit: !i\._osd_read_only && namedOwner && canProvideOpsFeedback\(i\)/);
  assert.match(route, /can_manage: !i\._osd_read_only && namedOwner && canManageOpsLifecycle\(i\)/);
});

test('Raised issues show a direct Pick issue action in the drawer and on cards', () => {
  const ui = read('components/KamIssues.js');
  assert.match(ui, /issue\.can_manage && issue\.issue_status === 'Raised'/);
  assert.match(ui, /\} else if \(issue\.can_manage && next\.length\) \{/);
  assert.match(ui, /const primary = issue\.can_manage && next\.length/);
  assert.match(ui, /issue\.can_manage && next\.length > 1/);
  assert.match(ui, /Pick available/);
  assert.match(ui, /cardAction=\{i\.can_manage && i\.issue_status === 'Raised'/);
  assert.match(ui, /onClick=\{\(\) => pickFromCard\(i\)\}/);
  assert.match(ui, /Pick issue/);
  assert.match(ui, /onClick=\{\(\) => runAction\(primary\.action\)\}/);

  const card = read('components/IssueCard.js');
  assert.match(card, /cardAction !== undefined \? cardAction : defaultAction/);
  assert.match(card, /Open <span aria-hidden=\"true\">→<\/span>/);
});

test('the drawer disables validation, quick replies and feedback until picking', () => {
  const ui = read('components/KamIssues.js');
  assert.match(ui, /PICK_REQUIRED_FEEDBACK_ERROR, applyAction, canManageOpsLifecycle, canProvideOpsFeedback/);
  assert.match(ui, /if \(!canProvideOpsFeedback\(issue\)\) \{\s*setMsg\(\{ tone: 'bad', text: PICK_REQUIRED_FEEDBACK_ERROR \}\);\s*return;\s*\}/);
  assert.match(ui, /id="kam-validation"[\s\S]*?disabled=\{busy \|\| !canProvideOpsFeedback\(issue\)\}/);
  assert.match(ui, /id="kam-feedback-quick-reply"[\s\S]*?disabled=\{busy \|\| !canProvideOpsFeedback\(issue\)\}/);
  assert.match(ui, /id="kam-feedback"[\s\S]*?disabled=\{busy \|\| !canProvideOpsFeedback\(issue\)\}/);
  assert.match(ui, /onClick=\{saveDetails\}[^>]*disabled=\{busy \|\| !canProvideOpsFeedback\(issue\) \|\| !detailsDirty \|\| !validationReady\}/);
  assert.match(ui, /Pick the issue first\./);
});

test('one save action sends validation and KAM feedback together', () => {
  const ui = read('components/KamIssues.js');
  assert.match(ui, /KAM_FEEDBACK_QUICK_REPLIES\.map/);
  assert.match(ui, /htmlFor="kam-feedback-quick-reply"/);
  assert.match(ui, /onChange=\{\(e\) => chooseQuickReply\(e\.target\.value\)\}/);
  assert.match(ui, /setText\(value\)/);
  assert.match(ui, /<textarea[\s\S]*?id="kam-feedback"/);
  assert.match(ui, /const body = \{\};/);
  assert.match(ui, /if \(validationDirty\) body\.validation = validation;/);
  assert.match(ui, /if \(feedbackDirty\) body\.kam_feedback = text;/);
  assert.match(ui, /Save validation & feedback/);
  assert.doesNotMatch(ui, />Save validation</);
  assert.doesNotMatch(ui, />Save feedback</);

  const route = read('app/api/ops-issues/[id]/route.js');
  assert.match(route, /saveValidationAndKamFeedback/);
  assert.match(route, /validationPlan && parsed/);
  assert.match(route, /A lifecycle action cannot be combined/);

  const sync = read('lib/opsIssueSync.js');
  assert.match(sync, /export async function saveValidationAndKamFeedback/);
  assert.match(sync, /const cells = \{ \.\.\.validationPlan\.cells, \[L\.kam_feedback\]: text \?\? '' \}/);
  assert.match(sync, /range: rangeOn\(tab, `\$\{L\.kam_feedback\}\$\{row\}`\)/);
  assert.match(sync, /valueInputOption: 'RAW'/);
  assert.match(sync, /requestBody: \{ values: \[\[text \?\? ''\]\] \}/);
  assert.match(sync, /\.update\(\{\s*kam_feedback: text,/);
});

test('Google OAuth and Sheets clients are reused between requests', () => {
  const sheets = read('lib/sheets.js');
  assert.match(sheets, /let googleAuthPromise = null/);
  assert.match(sheets, /let sheetsClientPromise = null/);
  assert.match(sheets, /if \(!googleAuthPromise\)/);
  assert.match(sheets, /if \(!sheetsClientPromise\)/);
});

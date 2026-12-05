import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRACKER_UPDATE_WINDOW_MS, trackerUpdate, sortTrackerUpdates } from '../lib/trackerUpdates.mjs';

const NOW = Date.parse('2026-12-03T06:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

test('latest layer response becomes the tracker update', () => {
  const update = trackerUpdate({
    layer1_response_time: iso(NOW - 5 * 3600e3),
    layer2_response_time: iso(NOW - 2 * 3600e3),
    layer3_response_time: iso(NOW - 3 * 3600e3),
  }, NOW);
  assert.equal(update.label, 'Layer 2 response');
  assert.equal(update.at, iso(NOW - 2 * 3600e3));
  assert.equal(update.recent, true);
});

test('Ops Completed only qualifies when the status is Completed', () => {
  const completed_at = iso(NOW - 3600e3);
  assert.equal(trackerUpdate({ ops_status: 'Completed', completed_at }, NOW).label, 'Ops completed');
  assert.equal(trackerUpdate({ ops_status: 'In Progress', completed_at }, NOW), null);
});

test('updates older than 24 hours are not highlighted', () => {
  const update = trackerUpdate({ layer1_response_time: iso(NOW - TRACKER_UPDATE_WINDOW_MS - 1) }, NOW);
  assert.equal(update.recent, false);
});

test('recent updates sort first, newest first, while other rows keep their order', () => {
  const rows = [
    { issue_id: 'normal-1', tracker_update: null },
    { issue_id: 'older-update', tracker_update: { at: iso(NOW - 5 * 3600e3), label: 'Layer 1 response', recent: true } },
    { issue_id: 'normal-2', tracker_update: null },
    { issue_id: 'newer-update', tracker_update: { at: iso(NOW - 3600e3), label: 'Ops completed', recent: true } },
  ];
  assert.deepEqual(sortTrackerUpdates(rows, NOW).map((r) => r.issue_id), ['newer-update', 'older-update', 'normal-1', 'normal-2']);
});

test('tracker API keeps creation order — an update never moves a card, glow data still attached', () => {
  const src = readFileSync(new URL('../app/api/escalations/route.js', import.meta.url), 'utf8');
  for (const field of ['layer1_response_time', 'layer2_response_time', 'layer3_response_time', 'completed_at', 'updated_at']) {
    assert.ok(src.includes(`'${field}'`), `${field} should be selected`);
  }
  // Newest by creation only: ordering by updated_at made KAM edits float issues to the top.
  assert.match(src, /\.order\('created_at', \{ ascending: false \}\)/);
  assert.doesNotMatch(src, /\.order\('updated_at'/);
  // The recent-update re-sort is gone from the route (the lib helper stays for its unit tests).
  assert.doesNotMatch(src, /sortTrackerUpdates\(/);
  assert.match(src, /tracker_update: trackerUpdate\(e, now\.getTime\(\)\)/);
});

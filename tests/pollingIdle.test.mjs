import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveInterval, IDLE_AFTER_MS, IDLE_POLL_MS } from '../components/cw/useVisibleInterval.js';

test('active user: pollers keep their own interval', () => {
  assert.equal(effectiveInterval(30000, 0), 30000);
  assert.equal(effectiveInterval(60000, IDLE_AFTER_MS - 1), 60000);
});

test('idle for 10 minutes: pollers slow to every 5 minutes', () => {
  assert.equal(effectiveInterval(30000, IDLE_AFTER_MS), IDLE_POLL_MS);
  assert.equal(effectiveInterval(60000, IDLE_AFTER_MS * 3), IDLE_POLL_MS);
});

test('idle never speeds up a poller that is already slower than the idle rate', () => {
  assert.equal(effectiveInterval(10 * 60 * 1000, IDLE_AFTER_MS), 10 * 60 * 1000);
});

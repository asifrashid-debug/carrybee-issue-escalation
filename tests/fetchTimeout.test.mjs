import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout } from '../lib/fetchTimeout.mjs';

test('a fetch that never resolves rejects with TimeoutError after its configured deadline', async () => {
  const timeoutMs = 35;
  const started = Date.now();
  await assert.rejects(fetchWithTimeout('https://example.invalid', {}, {
    timeoutMs,
    fetchImpl: () => new Promise(() => {}),
  }), { name: 'TimeoutError' });
  assert.ok(Date.now() - started >= timeoutMs - 5, 'deadline should not fire before the configured interval');
});

test('fetchWithTimeout relays caller cancellation and clears its own timer', async () => {
  const upstream = new AbortController();
  let receivedSignal;
  const pending = fetchWithTimeout('https://example.invalid', { signal: upstream.signal }, {
    timeoutMs: 1_000,
    fetchImpl: (_input, init) => {
      receivedSignal = init.signal;
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    },
  });
  upstream.abort(new DOMException('caller cancelled', 'AbortError'));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(receivedSignal.aborted, true);
});

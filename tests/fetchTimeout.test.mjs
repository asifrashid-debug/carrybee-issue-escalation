import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout } from '../lib/fetchTimeout.mjs';

test('fetchWithTimeout aborts a request after the configured deadline', async () => {
  let receivedSignal;
  await assert.rejects(fetchWithTimeout('https://example.invalid', {}, {
    timeoutMs: 5,
    fetchImpl: (_input, init) => {
      receivedSignal = init.signal;
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    },
  }), { name: 'TimeoutError' });
  assert.equal(receivedSignal.aborted, true);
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

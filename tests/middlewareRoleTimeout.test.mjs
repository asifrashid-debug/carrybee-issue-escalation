import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_API_TIMEOUT_MS, OUTBOUND_API_TIMEOUT_MS, configuredTimeout } from '../lib/fetchTimeout.mjs';
import { ROLE_LOOKUP_UNAVAILABLE_MESSAGE, roleLookupForMiddleware } from '../lib/roleLookup.mjs';

test('background Supabase calls get a longer configurable deadline than user-facing calls', () => {
  assert.equal(OUTBOUND_API_TIMEOUT_MS, 15_000);
  assert.equal(BACKGROUND_API_TIMEOUT_MS, 60_000);
  assert.ok(BACKGROUND_API_TIMEOUT_MS > OUTBOUND_API_TIMEOUT_MS);
  assert.equal(configuredTimeout({ API_TIMEOUT: '45000' }, 'API_TIMEOUT', 15000), 45000);
  assert.equal(configuredTimeout({ API_TIMEOUT: '-1' }, 'API_TIMEOUT', 15000), 15000);
});

test('middleware role lookup failure returns a 503 response with a clear retry message', async () => {
  const result = await roleLookupForMiddleware(
    async () => { throw new Error('database unavailable'); },
    (body, init) => ({ status: init.status, body }),
  );
  assert.equal(result.role, null);
  assert.equal(result.response.status, 503);
  assert.deepEqual(result.response.body, { error: ROLE_LOOKUP_UNAVAILABLE_MESSAGE });
  assert.match(result.cause.message, /database unavailable/);
});

test('middleware role lookup success has no error response', async () => {
  const result = await roleLookupForMiddleware(async () => 'admin', (body, init) => ({ status: init.status, body }));
  assert.equal(result.role, 'admin');
  assert.equal(result.response, null);
});

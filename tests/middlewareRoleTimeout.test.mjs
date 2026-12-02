import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BACKGROUND_API_TIMEOUT_MS, OUTBOUND_API_TIMEOUT_MS, configuredTimeout } from '../lib/fetchTimeout.mjs';
import { guardedRoleLookup, ROLE_LOOKUP_UNAVAILABLE_MESSAGE } from '../lib/roleLookup.mjs';

test('background Supabase calls get a longer configurable deadline than user-facing calls', () => {
  assert.equal(OUTBOUND_API_TIMEOUT_MS, 15_000);
  assert.equal(BACKGROUND_API_TIMEOUT_MS, 60_000);
  assert.ok(BACKGROUND_API_TIMEOUT_MS > OUTBOUND_API_TIMEOUT_MS);
  assert.equal(configuredTimeout({ API_TIMEOUT: '45000' }, 'API_TIMEOUT', 15000), 45000);
  assert.equal(configuredTimeout({ API_TIMEOUT: '-1' }, 'API_TIMEOUT', 15000), 15000);
});

test('role lookup failures are surfaced as an availability response, not a missing role', async () => {
  const result = await guardedRoleLookup(async () => { throw new Error('network down'); });
  assert.equal(result.status, 503);
  assert.equal(result.role, null);
  assert.equal(result.error, ROLE_LOOKUP_UNAVAILABLE_MESSAGE);
  assert.match(result.cause.message, /network down/);
});

test('middleware maps guarded role lookup failures to HTTP 503', async () => {
  const source = await readFile(new URL('../middleware.js', import.meta.url), 'utf8');
  assert.match(source, /guardedRoleLookup\(\(\) => roleFor\(/);
  assert.match(source, /roleResult\.status === 503[\s\S]*?NextResponse\.json\(\{ error: roleResult\.error \}, \{ status: 503 \}\)/);
});

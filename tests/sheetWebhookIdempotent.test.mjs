import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../app/api/webhook/sheet/route.js', import.meta.url), 'utf8');

test('sheet webhook no-ops values the DB already holds before any side effect', () => {
  const guard = route.indexOf('unchanged: true');
  assert.ok(guard > -1, 'idempotency short-circuit must be present');
  // Trim-aware equality: whitespace-only differences are not changes.
  assert.match(route, /String\(cur\[field\] \?\? ''\)\.trim\(\) === String\(new_value \?\? ''\)\.trim\(\)/);
  // The guard runs after the 404 lookup and before every side effect:
  // audit, sync_log, notifications, and derived sheet writes.
  assert.ok(route.indexOf('Issue not found') < guard, 'guard after issue lookup');
  assert.ok(guard < route.indexOf("audit_log').insert"), 'guard before audit writes');
  assert.ok(guard < route.indexOf("sync_log').insert"), 'guard before sync_log writes');
  assert.ok(guard < route.indexOf('notifyHubResponse('), 'guard before notifications');
  assert.ok(guard < route.indexOf('pushFields('), 'guard before sheet pushes');
});

test('backfill catch-up script documents a resumable, secret-checked run', () => {
  const doc = readFileSync(new URL('../docs/sheet-backfill.md', import.meta.url), 'utf8');
  assert.match(doc, /backfillLayerResponses/);
  assert.match(doc, /WEBHOOK_SECRET/);
  assert.match(doc, /backfillRowStart/, 'must resume from a stored row cursor');
  assert.match(doc, /muteHttpExceptions/);
});

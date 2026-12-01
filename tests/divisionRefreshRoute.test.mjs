import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const refresh = read('app/api/divisions/refresh/route.js');
const divisionRoutes = [
  'app/api/divisions/feed/route.js',
  'app/api/divisions/refresh/route.js',
  'app/api/divisions/refresh/commit/route.js',
  'app/api/sync/divisions/route.js',
  'app/api/webhook/division-sheet/route.js',
];

test('every division route authenticates with DIVISION_SYNC_SECRET', () => {
  for (const path of divisionRoutes) {
    const src = read(path);
    assert.match(src, /process\.env\.DIVISION_SYNC_SECRET/, path);
    assert.doesNotMatch(src, /process\.env\.CRON_SECRET/, path);
  }
});

test('the daily-report cron keeps CRON_SECRET', () => {
  assert.match(read('app/api/cron/daily-report/route.js'), /process\.env\.CRON_SECRET/);
});

test('middleware public-lists refresh without opening all sync routes', () => {
  const src = read('middleware.js');
  assert.match(src, /'\/api\/divisions\/refresh'/);
  assert.match(src, /'\/api\/divisions\/feed'/);
  assert.match(src, /'\/api\/webhook\/division-sheet'/);
  assert.match(src, /'\/api\/sync\/divisions'/);
  assert.doesNotMatch(src, /'\/api\/sync\/\*'/);
});

test('refresh route accepts bearer or body secret and fails closed when unset', () => {
  assert.match(refresh, /DIVISION_SYNC_SECRET is not set on the server/);
  assert.match(refresh, /Bearer \$\{secret\}/);
  assert.match(refresh, /body\?\.secret/);
  assert.match(refresh, /Bad secret/);
});

test('refresh route validates division, row count, row number and A:AF width', () => {
  assert.match(refresh, /DIVISIONS\.includes\(division\)/);
  assert.match(refresh, /MAX_ROWS = 2000/);
  assert.match(refresh, /rows\.length > MAX_ROWS/);
  assert.match(refresh, /Number\.isInteger\(row\)/);
  assert.match(refresh, /r\.values\.length < 32/);
});

test('refresh route delegates the DB read to the tested loader', () => {
  assert.match(refresh, /loadRefreshPlan/);
  assert.match(refresh, /supabaseAdmin\(\)/);
  assert.doesNotMatch(refresh, /sheetsClient|SpreadsheetApp|\.update\(|\.insert\(|\.delete\(/);
});

test('refresh route is dynamic and returns server errors as JSON', () => {
  assert.match(refresh, /export const dynamic = 'force-dynamic'/);
  assert.match(refresh, /String\(e\?\.message \|\| e\), 500/);
});

test('refresh commit route is read-only for escalations and validates layer-only receipts', () => {
  const src = read('app/api/divisions/refresh/commit/route.js');
  assert.match(src, /recordDivisionRefreshReceipts/);
  assert.match(src, /LAYER_FIELDS\.has\(field\)/);
  assert.match(src, /MAX_RECEIPTS/);
  assert.doesNotMatch(src, /from\('escalations'\)\.update|\.delete\(/);
});

test('env example and Apps Script instructions name the division secret consistently', () => {
  assert.match(read('.env.example'), /DIVISION_SYNC_SECRET=<\.\.\.>/);
  const gs = read('apps-script/division-sync.gs');
  assert.match(gs, /DIVISION_SYNC_SECRET = <DIVISION_SYNC_SECRET from Vercel>/);
  assert.doesNotMatch(gs, /DIVISION_SYNC_SECRET = <CRON_SECRET/);
});

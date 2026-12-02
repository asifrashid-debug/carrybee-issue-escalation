import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);

test('cron routes bypass session middleware before the Supabase auth client is created', () => {
  const src = readFileSync(new URL('middleware.js', root), 'utf8');
  const middleware = src.slice(src.indexOf('export async function middleware'));
  const cronGuard = middleware.indexOf("if (pathname.startsWith('/api/cron/')) return NextResponse.next();");
  const authClient = middleware.indexOf('createServerClient');
  assert.ok(cronGuard >= 0, 'cron paths must return before session handling');
  assert.ok(authClient > cronGuard, 'the Supabase auth client must not be created for cron paths');
});

test('scheduled drain invocations persist a heartbeat for operations', () => {
  const src = readFileSync(new URL('app/api/cron/drain-sheet-queue/route.js', root), 'utf8');
  assert.match(src, /x-vercel-cron-schedule/);
  assert.match(src, /cron:drain-sheet-queue:last/);
  assert.match(src, /status: authorized \? 'started' : 'unauthorized'/);
  assert.match(src, /status: 'done'/);
  assert.match(src, /status: 'error'/);
});

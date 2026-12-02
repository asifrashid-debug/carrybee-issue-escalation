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
  assert.match(src, /maxDuration = 300/);
  assert.match(src, /x-vercel-cron-schedule/);
  assert.match(src, /cron:drain-sheet-queue:last/);
  assert.match(src, /status: authorized \? 'started' : 'unauthorized'/);
  assert.match(src, /status: 'done'/);
  assert.match(src, /status: 'error'/);
});

test('scheduled Ops Issues sync persists a heartbeat and allows a full multi-source run', () => {
  const src = readFileSync(new URL('app/api/cron/ops-issues-sync/route.js', root), 'utf8');
  assert.match(src, /maxDuration = 300/);
  assert.match(src, /x-vercel-cron-schedule/);
  assert.match(src, /cron:ops-issues-sync:last/);
  assert.match(src, /status: authorized \? 'started' : 'unauthorized'/);
  assert.match(src, /status: report\.errors\.length \? 'error' : 'done'/);
});

test('vercel config uses current GET path schedules instead of legacy cron jobs', () => {
  const config = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8'));
  assert.equal(config.crons, undefined, 'legacy crons must be removed to avoid duplicate runs');
  assert.equal(config.schedules['daily-report'].path, '/api/cron/daily-report');
  assert.equal(config.schedules['daily-report'].requestMethod, 'GET');
  assert.equal(config.schedules['drain-sheet-queue'].path, '/api/cron/drain-sheet-queue');
  assert.equal(config.schedules['drain-sheet-queue'].schedule, '* * * * *');
  assert.equal(config.schedules['drain-sheet-queue'].requestMethod, 'GET');
  assert.equal(config.schedules['ops-issues-sync'].path, '/api/cron/ops-issues-sync');
  assert.equal(config.schedules['ops-issues-sync'].schedule, '*/5 * * * *');
  assert.equal(config.schedules['ops-issues-sync'].requestMethod, 'GET');
});

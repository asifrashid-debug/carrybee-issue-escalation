import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);

test('cron routes bypass session middleware before the Supabase auth client is created', () => {
  const src = readFileSync(new URL('middleware.js', root), 'utf8');
  const middleware = src.slice(src.indexOf('export async function middleware'));
  // passThrough() forwards the request with the client-supplied session header stripped (lib/sessionHeader.mjs).
  const cronGuard = middleware.indexOf("if (pathname.startsWith('/api/cron/')) return passThrough();");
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

test('scheduled division response mirrors persist a heartbeat and allow all divisions to finish', () => {
  const src = readFileSync(new URL('app/api/cron/division-response-times/route.js', root), 'utf8');
  assert.match(src, /maxDuration = 300/);
  assert.match(src, /x-vercel-cron-schedule/);
  assert.match(src, /cron:division-response-times:last/);
  assert.match(src, /status: authorized \? 'started' : 'unauthorized'/);
  assert.match(src, /status: ok \? 'done' : 'error'/);
  assert.match(src, /results,/);
});

test('vercel config registers the division response mirror through supported top-level crons', () => {
  const config = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8'));
  assert.ok(Array.isArray(config.crons), 'Vercel cron definitions must use the top-level crons array');
  assert.deepEqual(
    config.crons.find((cron) => cron.path === '/api/cron/division-response-times'),
    { path: '/api/cron/division-response-times', schedule: '*/15 * * * *' },
  );
  assert.equal(config.schedules['daily-report'].path, '/api/cron/daily-report');
  assert.equal(config.schedules['daily-report'].requestMethod, 'GET');
  assert.equal(config.schedules['drain-sheet-queue'].path, '/api/cron/drain-sheet-queue');
  assert.equal(config.schedules['drain-sheet-queue'].schedule, '* * * * *');
  assert.equal(config.schedules['drain-sheet-queue'].requestMethod, 'GET');
  assert.equal(config.schedules['ops-issues-sync'].path, '/api/cron/ops-issues-sync');
  assert.equal(config.schedules['ops-issues-sync'].schedule, '*/5 * * * *');
  assert.equal(config.schedules['ops-issues-sync'].requestMethod, 'GET');
});

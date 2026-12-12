import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeSessionRow, decodeSessionRow, SESSION_HEADER } from '../lib/sessionHeader.mjs';

const row = { email: 'Asif.Rashid@carrybee.com', role: 'cm_lead', teams: ['CM'], zone: null, region: null, display_name: 'আসিফ Rashid', is_active: true };

test('a users_roles row survives the middleware -> route hand-off (incl. Bangla names)', () => {
  const back = decodeSessionRow(encodeSessionRow(row));
  assert.deepEqual(back, { email: 'asif.rashid@carrybee.com', role: 'cm_lead', teams: ['CM'], zone: null, region: null, display_name: 'আসিফ Rashid', is_active: true });
});

test('encoded value is header-safe (base64url, no padding)', () => {
  assert.match(encodeSessionRow(row), /^[A-Za-z0-9_-]+$/);
});

test('no header for a missing, inactive or role-less row', () => {
  assert.equal(encodeSessionRow(null), null);
  assert.equal(encodeSessionRow({ ...row, is_active: false }), null);
  assert.equal(encodeSessionRow({ ...row, role: null }), null);
  assert.equal(encodeSessionRow({ ...row, email: '' }), null);
});

test('garbage or incomplete headers decode to null (routes fall back to the full check)', () => {
  assert.equal(decodeSessionRow(null), null);
  assert.equal(decodeSessionRow(''), null);
  assert.equal(decodeSessionRow('not-base64-json!!'), null);
  const noRole = btoa(JSON.stringify({ email: 'x@carrybee.com' }));
  assert.equal(decodeSessionRow(noRole), null);
});

test('teams always comes back as an array', () => {
  const back = decodeSessionRow(encodeSessionRow({ ...row, teams: null }));
  assert.deepEqual(back.teams, []);
});

test('middleware strips a client-supplied session header on every path, including the early returns', () => {
  const src = readFileSync(new URL('../middleware.js', import.meta.url), 'utf8');
  assert.equal(SESSION_HEADER, 'x-cb-session');
  assert.match(src, /h\.delete\(SESSION_HEADER\)/);
  // The cron and static early returns must not pass the raw request headers through.
  assert.doesNotMatch(src, /return NextResponse\.next\(\);/);
  assert.doesNotMatch(src, /return res;/);
});

// Tests for the CRM read API rules (lib/crmApi.mjs), the route's auth/shape, and the
// middleware public path. Reference: docs/CRM-API.md
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CRM_FIELDS, CRM_LIMITS, parseCrmQuery, encodeCursor, decodeCursor, keysetOrFilter, shapeIssue, crmFieldList, crmBearerToken, crmApiKeyOk } from '../lib/crmApi.mjs';

const q = (s) => parseCrmQuery(new URLSearchParams(s));

// --- Field contract --------------------------------------------------------

test('CRM_FIELDS is a frozen curated set with no internal plumbing columns', () => {
  const fields = Object.keys(CRM_FIELDS);
  assert.equal(fields.length, 33);
  for (const internal of ['sheet_row_number', 'sheet_spreadsheet_id', 'route_hub', 'route_ir', 'route_central_sort', 'route_tnl', 'row_version', 'last_synced_at', 'validation', 'duplicate_of', 'cm_owner_email', 'mail_subject', 'drive_link', 'attachment_name', 'ir_sheet_row', 'central_sort_sheet_row', 'tnl_sheet_row', 'is_archived']) {
    assert.equal(fields.includes(internal), false, internal);
  }
  for (const must of ['issue_id', 'consignment_id', 'issue_status', 'issue_category', 'issue_sub_category', 'concern_hub', 'zone', 'submitted_at', 'updated_at', 'times_issue_escalated']) {
    assert.equal(fields.includes(must), true, must);
  }
  assert.equal(Object.isFrozen(CRM_FIELDS), true);
});

test('crmFieldList builds the Supabase select list from CRM_FIELDS', () => {
  assert.equal(crmFieldList(), Object.keys(CRM_FIELDS).join(','));
});

// --- Query parsing ---------------------------------------------------------

test('empty query: paged list with defaults', () => {
  const r = q('');
  assert.equal(r.ok, true);
  assert.deepEqual(r.query, { mode: 'list', since: null, cursor: null, limit: 100, include_archived: false });
});

test('single lookups: by issue_id, by consignment_id, but not both', () => {
  assert.deepEqual(q('issue_id=F1116BWQ5VR').query, { mode: 'single', field: 'issue_id', value: 'F1116BWQ5VR', include_archived: false });
  assert.deepEqual(q('consignment_id=CB-2026110845').query, { mode: 'single', field: 'consignment_id', value: 'CB-2026110845', include_archived: false });
  const both = q('issue_id=F1116BWQ5VR&consignment_id=CB-2026110845');
  assert.equal(both.ok, false);
  assert.equal(both.errors[0].field, 'issue_id');
});

test('IDs: 4 to 80 letters, digits or dashes', () => {
  assert.equal(q('issue_id=abc').ok, false);
  assert.equal(q('issue_id=F123').ok, true);
  assert.equal(q(`issue_id=${'F'.repeat(81)}`).ok, false);
  assert.equal(q('issue_id=F1116%20BWQ').ok, false); // space
});

test('updated_since: ISO datetimes are accepted and normalized; junk is rejected', () => {
  const z = q('updated_since=2026-12-01T00:00:00Z');
  assert.equal(z.ok, true);
  assert.equal(z.query.since, '2026-12-01T00:00:00.000Z');

  const off = q('updated_since=2026-12-01T06:00:00%2B06:00');
  assert.equal(off.ok, true);
  assert.equal(off.query.since, '2026-12-01T00:00:00.000Z');

  // A raw "+" arrives as a space (URL form-encoding) and is repaired, not rejected.
  const rawPlus = q('updated_since=2026-12-01T06:00:00+06:00');
  assert.equal(rawPlus.ok, true);
  assert.equal(rawPlus.query.since, '2026-12-01T00:00:00.000Z');

  const space = q('updated_since=2026-12-01 00:00');
  assert.equal(space.ok, true);
  assert.equal(space.query.since, '2026-12-01T00:00:00.000Z'); // no marker = UTC, always

  assert.equal(q('updated_since=not-a-date').ok, false);
  assert.equal(q('updated_since=2026-13-40T00:00:00Z').ok, false);
});

test('limit: clamped to the maximum, whole numbers only', () => {
  assert.equal(q('limit=5').query.limit, 5);
  assert.equal(q('limit=250').query.limit, CRM_LIMITS.maxLimit);
  assert.equal(q('limit=0').ok, false);
  assert.equal(q('limit=-1').ok, false);
  assert.equal(q('limit=abc').ok, false);
});

test('include_archived: true/false with 1/0 shorthands', () => {
  assert.equal(q('include_archived=true').query.include_archived, true);
  assert.equal(q('include_archived=1').query.include_archived, true);
  assert.equal(q('include_archived=false').query.include_archived, false);
  assert.equal(q('include_archived=maybe').ok, false);
});

test('unknown and repeated parameters are rejected', () => {
  const unknown = q('archive=true');
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors[0].message, /Unknown parameter "archive"/);
  assert.equal(q('limit=5&limit=10').ok, false);
});

// --- Cursor ----------------------------------------------------------------

test('cursor round-trips through encode/decode and feeds the keyset filter', () => {
  const c = encodeCursor('2026-12-08T12:45:30.123Z', 'F1116BWQ5VR');
  const decoded = decodeCursor(c);
  assert.deepEqual(decoded, { updated_at: '2026-12-08T12:45:30.123Z', issue_id: 'F1116BWQ5VR' });
  assert.match(keysetOrFilter(decoded), /^or=\(updated_at\.gt\.2026-12-08T12:45:30\.123Z,and\(updated_at\.eq\.2026-12-08T12:45:30\.123Z,issue_id\.gt\.F1116BWQ5VR\)\)$/);
  const withCursor = q(`cursor=${c}`);
  assert.equal(withCursor.ok, true);
  assert.deepEqual(withCursor.query.cursor, decoded);
});

test('a bad cursor is rejected, not crashed on', () => {
  assert.equal(decodeCursor('!!!not-base64!!!'), null);
  assert.equal(decodeCursor(encodeCursor('oops', 'F123')), null); // bad timestamp
  assert.equal(decodeCursor(encodeCursor('2026-12-08T12:45:30.123Z', 'x')), null); // too-short id
  assert.equal(q('cursor=broken').ok, false);
});

// --- Shaping ---------------------------------------------------------------

test('shapeIssue picks only CRM fields, in order, defaulting to null', () => {
  const row = { issue_id: 'F1', zone: 'ISD', route_hub: true, sheet_row_number: 12, issue_status: 'Open' };
  const shaped = shapeIssue(row);
  assert.deepEqual(Object.keys(shaped), Object.keys(CRM_FIELDS));
  assert.equal(shaped.issue_id, 'F1');
  assert.equal(Object.hasOwn(shaped, 'route_hub'), false); // internal column not present at all
  assert.equal(Object.hasOwn(shaped, 'sheet_row_number'), false);
  assert.equal(shaped.consignment_id, null); // absent column becomes null
});

// --- Auth ------------------------------------------------------------------

test('bearer parsing and constant-time key check (unset key accepts nothing)', () => {
  assert.equal(crmBearerToken('Bearer abc123'), 'abc123');
  assert.equal(crmBearerToken('bearer  abc123'), 'abc123');
  assert.equal(crmBearerToken('Basic abc123'), '');
  assert.equal(crmBearerToken(null), '');
  assert.equal(crmApiKeyOk('k', 'k'), true);
  assert.equal(crmApiKeyOk('k', 'other'), false);
  assert.equal(crmApiKeyOk('k', ''), false);
  assert.equal(crmApiKeyOk('', 'k'), false);
  assert.equal(crmApiKeyOk('k', undefined), false);
});

// --- Route and middleware wiring -------------------------------------------

test('the route is GET-only, key-checked, and documents the reference', () => {
  const src = readFileSync(new URL('../app/api/crm/issues/route.js', import.meta.url), 'utf8');
  assert.match(src, /export async function GET/);
  assert.doesNotMatch(src, /export async function (POST|PUT|PATCH|DELETE)/);
  assert.match(src, /crmApiKeyOk\(crmBearerToken/);
  assert.match(src, /CRM_API_KEY/);
  assert.match(src, /docs\/CRM-API\.md/);
});

test('middleware exposes /api/crm/ as an API-key-checked public prefix', () => {
  const src = readFileSync(new URL('../middleware.js', import.meta.url), 'utf8');
  assert.match(src, /'\/api\/crm\/'/);
  assert.match(src, /the MX CRM API and the CRM read API/);
});

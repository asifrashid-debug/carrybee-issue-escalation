import test from 'node:test';
import assert from 'node:assert/strict';
import { loadKamIndex, resetKamIndexCache, KAM_INDEX_MAX_AGE_MS } from '../lib/kamIndexCache.mjs';
import { lookupKam } from '../lib/opsIssues.mjs';

// Fake Supabase client: only the business_upload_log "latest row" query is used.
function fakeSb(state) {
  return {
    from(table) {
      assert.equal(table, 'business_upload_log');
      const q = { select: () => q, order: () => q, limit: async () => (state.error ? { data: null, error: { message: 'down' } } : { data: state.latest ? [state.latest] : [], error: null }) };
      return q;
    },
  };
}

const MASTERS = [{ business_name: 'Oilco Bangladesh', kam_name: 'Ankon Das', is_active: true }];

test('second run with no new upload reuses the index (no business_master read)', async () => {
  resetKamIndexCache();
  const state = { latest: { id: 2, status: 'done', finished_at: '2026-12-01T00:00:00Z' } };
  let reads = 0;
  const read = async () => { reads++; return MASTERS; };
  const a = await loadKamIndex(fakeSb(state), read, 1000);
  const b = await loadKamIndex(fakeSb(state), read, 1000 + 5 * 60 * 1000);
  assert.equal(reads, 1);
  assert.equal(a.cached, false);
  assert.equal(b.cached, true);
  assert.equal(lookupKam(b.index, 'Oilco Bangladesh').kam, 'Ankon Das');
  assert.equal(b.masterRows, 1);
});

test('a new or finished upload rebuilds the index', async () => {
  resetKamIndexCache();
  const state = { latest: { id: 2, status: 'running', finished_at: null } };
  let reads = 0;
  const read = async () => { reads++; return MASTERS; };
  await loadKamIndex(fakeSb(state), read, 0);
  state.latest = { id: 2, status: 'done', finished_at: '2026-12-09T10:00:00Z' };
  await loadKamIndex(fakeSb(state), read, 1);
  state.latest = { id: 3, status: 'done', finished_at: '2026-12-09T11:00:00Z' };
  await loadKamIndex(fakeSb(state), read, 2);
  assert.equal(reads, 3);
});

test('the index is rebuilt after an hour even without uploads', async () => {
  resetKamIndexCache();
  const state = { latest: null };
  let reads = 0;
  const read = async () => { reads++; return MASTERS; };
  await loadKamIndex(fakeSb(state), read, 0);
  await loadKamIndex(fakeSb(state), read, KAM_INDEX_MAX_AGE_MS - 1);
  await loadKamIndex(fakeSb(state), read, KAM_INDEX_MAX_AGE_MS);
  assert.equal(reads, 2);
});

test('an unreadable upload log never serves the cached index', async () => {
  resetKamIndexCache();
  const state = { latest: { id: 1, status: 'done', finished_at: 'x' } };
  let reads = 0;
  const read = async () => { reads++; return MASTERS; };
  await loadKamIndex(fakeSb(state), read, 0);
  state.error = true;
  const r = await loadKamIndex(fakeSb(state), read, 1);
  assert.equal(reads, 2);
  assert.equal(r.cached, false);
});

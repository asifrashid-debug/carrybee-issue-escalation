// Tests for the extension's mode-aware merge (carrybee-hive-extension/mode-merge.js).
// The file is a plain script that also exports via module.exports, so it is required as CJS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../carrybee-hive-extension/mode-merge.js');

test('normalizeMode accepts only lmh and fmh', () => {
  assert.equal(M.normalizeMode('lmh'), 'lmh');
  assert.equal(M.normalizeMode('fmh'), 'fmh');
  assert.equal(M.normalizeMode('hub'), null);
  assert.equal(M.normalizeMode('LMH'), null);
  assert.equal(M.normalizeMode(undefined), null);
});

test('buildInfo leads with the mode hub: LMH first for lmh, pickup first for fmh', () => {
  const dom = { ok: true, merchant: 'Acme', hub: 'Mirpur LMH', pickupHub: 'Gulshan' };
  const api = { ok: true, pickupHub: 'Gulshan', deliveryHub: 'CTG Hub', currentHub: 'Mirpur', orderStatus: 'Delivered', statusUpdatedAt: '2026-12-05 10:00' };

  const lmh = M.buildInfo('lmh', dom, api);
  assert.deepEqual(Object.keys(lmh), ['last_mile_hub', 'pickup_hub', 'current_hub', 'delivery_hub', 'order_status', 'status_updated_at']);
  assert.equal(lmh.last_mile_hub, 'Mirpur LMH');

  const fmh = M.buildInfo('fmh', dom, api);
  assert.deepEqual(Object.keys(fmh), ['pickup_hub', 'last_mile_hub', 'current_hub', 'delivery_hub', 'order_status', 'status_updated_at']);
  assert.equal(fmh.pickup_hub, 'Gulshan');
});

test('buildInfo keeps the half that worked and drops empty values', () => {
  assert.deepEqual(M.buildInfo('fmh', { ok: false, error: 'timeout' }, { ok: true, pickupHub: 'Gulshan' }), { pickup_hub: 'Gulshan' });
  assert.deepEqual(M.buildInfo('lmh', { ok: true, hub: 'Mirpur LMH' }, { ok: false, error: 'http-500' }), { last_mile_hub: 'Mirpur LMH' });
  assert.deepEqual(M.buildInfo('lmh', null, null), {});
});

test('resolveHub: FMH takes the row pickup line, else the order record pickup; LMH only the LMH line', () => {
  const dom = { ok: true, merchant: 'Acme', hub: 'Mirpur LMH', pickupHub: 'Gulshan' };
  const api = { ok: true, pickupHub: 'Badda' };
  assert.equal(M.resolveHub('fmh', dom, api), 'Gulshan');
  assert.equal(M.resolveHub('fmh', { ok: true, hub: 'Mirpur LMH', pickupHub: '' }, api), 'Badda');
  assert.equal(M.resolveHub('fmh', { ok: true, hub: 'Mirpur LMH' }, null), '');
  assert.equal(M.resolveHub('lmh', dom, api), 'Mirpur LMH');
  assert.equal(M.resolveHub('lmh', null, api), '');
  assert.equal(M.resolveHub('lmh', { ok: false, error: 'not-found' }, { ok: true, pickupHub: 'Badda' }), '');
});

test('mergeModeResult combines both sources into the reply the form shows', () => {
  const dom = { ok: true, merchant: 'Acme', hub: 'Mirpur LMH', pickupHub: 'Gulshan' };
  const api = { ok: true, pickupHub: 'Gulshan', orderStatus: 'In transit' };
  const r = M.mergeModeResult('fmh', dom, api);
  assert.deepEqual(r, { ok: true, merchant: 'Acme', hub: 'Gulshan', info: { pickup_hub: 'Gulshan', last_mile_hub: 'Mirpur LMH', order_status: 'In transit' } });
});

test('mergeModeResult: order found but no hub for the mode yet info exists -> ok with empty hub', () => {
  const dom = { ok: true, merchant: '', hub: '', pickupHub: '' };
  const api = { ok: true, pickupHub: '', orderStatus: 'Delivered' };
  const r = M.mergeModeResult('fmh', dom, api);
  assert.equal(r.ok, true);
  assert.equal(r.hub, '');
  assert.deepEqual(r.info, { order_status: 'Delivered' });
});

test('mergeModeResult: nothing usable at all is a not-found, not an empty success', () => {
  const dom = { ok: true, merchant: '', hub: '', pickupHub: '' };
  const r = M.mergeModeResult('lmh', dom, { ok: false, error: 'http-500' });
  assert.deepEqual(r, { ok: false, error: 'not-found' });
});

test('mergeModeResult: login wins over other errors', () => {
  assert.equal(M.mergeModeResult('lmh', { ok: false, error: 'timeout' }, { ok: false, error: 'login' }).error, 'login');
  assert.equal(M.mergeModeResult('lmh', { ok: false, error: 'login' }, { ok: false, error: 'http-404' }).error, 'login');
});

test('mergeModeResult: with both failed, the row search error is the one shown', () => {
  assert.equal(M.mergeModeResult('fmh', { ok: false, error: 'row-not-found' }, { ok: false, error: 'http-500' }).error, 'row-not-found');
  assert.equal(M.mergeModeResult('fmh', null, { ok: false, error: 'http-500' }).error, 'timeout');
  assert.equal(M.mergeModeResult('fmh', null, null).error, 'timeout');
});

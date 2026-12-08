// Tests for the extension's Hive row parser (carrybee-hive-extension/hive-parse.js), including the
// v1.6.0 pickup-hub line. The file attaches to `window` when `self` is absent, so a stub is set
// before it is required; parseHiveRow then runs against a tiny fake DOM (grid of divs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

globalThis.window = globalThis;
const require = createRequire(import.meta.url);
require('../carrybee-hive-extension/hive-parse.js'); // attaches CBHiveParse to `window` (stubbed to globalThis)
const P = globalThis.CBHiveParse;

// A minimal DOM element: text lines, children, parent, and a box for the column matching.
// textContent/innerText aggregate the subtree, like a real element.
function el(opts = {}) {
  const own = opts.text != null ? opts.text : (opts.lines || []).join('\n');
  const node = {
    children: opts.children || [],
    parentElement: opts.parent || null,
    getBoundingClientRect: () => opts.rect || { left: 0, width: 100, right: 100, top: 0, bottom: 20 }
  };
  Object.defineProperty(node, 'textContent', {
    get() {
      const parts = [];
      if (own) parts.push(own);
      node.children.forEach((c) => { const t = c.textContent; if (t) parts.push(t); });
      return parts.join('\n');
    }
  });
  Object.defineProperty(node, 'innerText', { get() { return node.textContent; } });
  (opts.children || []).forEach((c) => { c.parentElement = node; });
  return node;
}

// Layout: two headings, a row with a business cell (holds the ID) and a hub cell.
function fakeDoc({ bizLines, hubLines, extraRowLines }) {
  const bizHead = el({ text: 'Business Info', rect: { left: 0, width: 100, right: 100 } });
  const hubHead = el({ text: 'Hub Info', rect: { left: 200, width: 100, right: 300 } });
  const bizCell = el({ lines: bizLines, rect: { left: 0, width: 200, right: 200 } });
  const hubCell = el({ lines: hubLines, rect: { left: 200, width: 200, right: 400 } });
  const row = el({ children: [bizCell, hubCell] });
  const body = el({ children: [bizHead, hubHead, row] });
  const all = [bizHead, hubHead, bizCell, hubCell, row, body];
  return {
    body,
    querySelectorAll: () => all
  };
}

test('fmh lookup reads the pickup hub from Pickup / FMH / First Mile line spellings', () => {
  for (const line of ['Pickup: Gulshan', 'Pickup Hub: Gulshan', 'FMH: Gulshan', 'First Mile: Gulshan', 'First  Mile: Gulshan']) {
    const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH: Mirpur', line] });
    const r = P.parseHiveRow(doc, 'CB-12345678', 'fmh');
    assert.equal(r.ok, true, line);
    assert.equal(r.pickupHub, 'Gulshan', line);
  }
  // Not a pickup line: lowercase "pickup" is still matched, but "Pickup status:" is not a hub line? —
  // it is: any line starting with Pickup/FMH/First Mile is read. An LMH line never is.
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH: Mirpur', 'Pickupman: x'] });
  assert.equal(P.parseHiveRow(doc, 'CB-12345678', 'fmh').pickupHub, '');
});

test('plain lookup: merchant from Business Info first line, hub from the LMH line', () => {
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH: Mirpur'] });
  assert.deepEqual(P.parseHiveRow(doc, 'CB-12345678', null), { ok: true, merchant: 'Acme Corp', hub: 'Mirpur', pickupHub: '' });
});

test('lmh lookup needs the LMH line; an empty one is a fields-missing', () => {
  const good = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH: Mirpur LMH', 'Pickup: Gulshan'] });
  const r = P.parseHiveRow(good, 'CB-12345678', 'lmh');
  assert.deepEqual(r, { ok: true, merchant: 'Acme Corp', hub: 'Mirpur LMH', pickupHub: 'Gulshan' });

  const bad = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH:', 'Pickup: Gulshan'] });
  const r2 = P.parseHiveRow(bad, 'CB-12345678', 'lmh');
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'fields-missing');
});

test('fmh lookup tolerates a missing LMH line and reports the pickup hub', () => {
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH:', 'Pickup: Badda'] });
  const r = P.parseHiveRow(doc, 'CB-12345678', 'fmh');
  assert.deepEqual(r, { ok: true, merchant: 'Acme Corp', hub: '', pickupHub: 'Badda' });

  const noPickup = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['LMH: Mirpur'] });
  const r2 = P.parseHiveRow(noPickup, 'CB-12345678', 'fmh');
  assert.equal(r2.ok, true);
  assert.equal(r2.hub, 'Mirpur');
  assert.equal(r2.pickupHub, ''); // the caller falls back to the order record's pickup hub
});

test('fmh: a pickup line in another cell of the same row is still found', () => {
  // The pickup line sits in the business cell; the hub cell only has the LMH line.
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678', 'First Mile: Uttara'], hubLines: ['LMH: Mirpur'] });
  const r = P.parseHiveRow(doc, 'CB-12345678', 'fmh');
  assert.equal(r.ok, true);
  assert.equal(r.hub, 'Mirpur');
  assert.equal(r.pickupHub, 'Uttara');
});

test('fmh with none of merchant / LMH / pickup is still a fields-missing', () => {
  // Row cells: an empty business cell, a cell holding just the ID, and an empty LMH line.
  const bizHead = el({ text: 'Business Info', rect: { left: 0, width: 100, right: 100 } });
  const hubHead = el({ text: 'Hub Info', rect: { left: 200, width: 100, right: 300 } });
  const bizCell = el({ lines: [''], rect: { left: 0, width: 200, right: 200 } });
  const idCell = el({ text: 'CB-12345678', rect: { left: 0, width: 200, right: 200 } });
  const hubCell = el({ lines: ['LMH:'], rect: { left: 200, width: 200, right: 400 } });
  const row = el({ children: [bizCell, idCell, hubCell] });
  const body = el({ children: [bizHead, hubHead, row] });
  const doc = { body, querySelectorAll: () => [bizHead, hubHead, bizCell, idCell, hubCell, row, body] };
  const r = P.parseHiveRow(doc, 'CB-12345678', 'fmh');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'fields-missing');
});

test('ID matching stays whole-ID, case-insensitive and dash-insensitive', () => {
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'cb-12345678'], hubLines: ['LMH: Mirpur'] });
  assert.equal(P.parseHiveRow(doc, 'CB12345678', null).ok, true);
  const other = fakeDoc({ bizLines: ['Acme Corp', 'CB-123456780'], hubLines: ['LMH: Mirpur'] });
  assert.equal(P.parseHiveRow(other, 'CB-12345678', null).error, 'not-found');
});

test('a row without an LMH line anywhere is row-not-found, as before', () => {
  const doc = fakeDoc({ bizLines: ['Acme Corp', 'CB-12345678'], hubLines: ['Pickup: Gulshan'] });
  assert.equal(P.parseHiveRow(doc, 'CB-12345678', 'fmh').error, 'row-not-found');
});

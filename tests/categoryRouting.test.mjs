import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROUTING_SHEETS, lockedBox, routesForCategory, zoneSlaDays, NO_ROUTES } from '../lib/categoryRouting.mjs';

test('the four destination sheets lock their own box', () => {
  assert.equal(lockedBox('HUB'), 'hub');
  assert.equal(lockedBox('IR'), 'ir');
  assert.equal(lockedBox('Central Sort'), 'central_sort');
  assert.equal(lockedBox('TNL'), 'tnl');
});

test('Tech, Accounts and KAM are not locked (the responder ticks)', () => {
  assert.equal(lockedBox('Tech'), null);
  assert.equal(lockedBox('Accounts'), null);
  assert.equal(lockedBox('KAM'), null);
  assert.equal(lockedBox(null), null);
  assert.equal(lockedBox('constructor'), null);
});

test('a locked sub category ignores what the responder ticked', () => {
  const r = routesForCategory('IR', { hub: true, central_sort: true, tnl: true });
  assert.deepEqual(r.routes, { hub: false, ir: true, central_sort: false, tnl: false });
  assert.equal(r.locked, 'ir');
});

test('a free sub category keeps the responder ticks, several allowed', () => {
  const r = routesForCategory('Tech', { hub: true, tnl: true });
  assert.deepEqual(r.routes, { hub: true, ir: false, central_sort: false, tnl: true });
  assert.equal(r.locked, null);
});

test('a free sub category with no ticks gives no routes (caller must reject)', () => {
  assert.deepEqual(routesForCategory('KAM', {}).routes, NO_ROUTES);
});

test('zone SLA days come from the zone column; blank means null', () => {
  const row = { sla_isd: 2, sla_osd: 3, sla_ctg: null };
  assert.equal(zoneSlaDays(row, 'ISD'), 2);
  assert.equal(zoneSlaDays(row, 'OSD'), 3);
  assert.equal(zoneSlaDays(row, 'CTG'), null);
  assert.equal(zoneSlaDays(row, 'XYZ'), null);
  assert.equal(zoneSlaDays(null, 'ISD'), null);
});

test('routing values are the seven agreed names', () => {
  assert.deepEqual(ROUTING_SHEETS, ['HUB', 'IR', 'Central Sort', 'TNL', 'Tech', 'Accounts', 'KAM']);
});

// The Category List file and the SQL load must agree.
const csv = readFileSync(new URL('../data/category_list_2026-11-28.csv', import.meta.url), 'utf8').replace(/^\uFEFF/, '');
const csvRows = csv.split(/\r?\n/).slice(1).filter((l) => l.trim());
const sql = readFileSync(new URL('../supabase/data/029_category_list_load.sql', import.meta.url), 'utf8');
const mig = readFileSync(new URL('../supabase/migrations/029_category_routing.sql', import.meta.url), 'utf8');

test('the CSV has 142 rows, and every row uses an allowed routing and priority', () => {
  assert.equal(csvRows.length, 142);
  for (const l of csvRows) {
    const f = l.split(',');
    assert.equal(f.length, 7, l);
    assert.ok(ROUTING_SHEETS.includes(f[3].trim()), `routing: ${l}`);
    assert.ok(['Critical', 'Urgent', 'Regular'].includes(f[2].trim()), `priority: ${l}`);
  }
});

test('the migration adds routing_sheet with the seven allowed values', () => {
  assert.ok(mig.includes('ADD COLUMN IF NOT EXISTS routing_sheet TEXT'));
  for (const v of ROUTING_SHEETS) assert.ok(mig.includes(`'${v}'`), v);
});

test('the SQL load has 142 value rows and only touches requester rows', () => {
  const valueRows = sql.split('\n').filter((l) => /^\s+\('/.test(l));
  assert.equal(valueRows.length, 142);
  assert.ok(sql.includes("where c.side = 'requester'"));
  assert.ok(sql.includes("'requester', true"));
  assert.ok(!/delete\s+from/i.test(sql), 'the load never deletes rows');
});

// The form must clear the boxes for a free sub category whatever was ticked before.
// The MX form opens with HUB already ticked, so a guard that only fires when moving
// away from a locked sub category would leave HUB ticked on a Tech / Accounts / KAM issue.
const formSrc = readFileSync(new URL('../components/EscalationForm.js', import.meta.url), 'utf8');
const chooseSub = formSrc.slice(formSrc.indexOf('function chooseSubCategory'), formSrc.indexOf('function chooseCategory'));

test('a free sub category always clears the boxes for the responder', () => {
  assert.match(chooseSub, /if \(key\) setRoutes\(\{ \.\.\.NO_ROUTES, \[key\]: true \}\)/);
  assert.match(chooseSub, /\n\s*else setRoutes\(NO_ROUTES\);/);
  assert.doesNotMatch(chooseSub, /else if \(lock\)/, 'the clear must not depend on the previous sub category');
});

test('changing the category clears a locked box so no stale tick survives', () => {
  const chooseCat = formSrc.slice(formSrc.indexOf('function chooseCategory'), formSrc.indexOf('// Short note'));
  assert.match(chooseCat, /if \(lock\) setRoutes\(NO_ROUTES\)/);
});

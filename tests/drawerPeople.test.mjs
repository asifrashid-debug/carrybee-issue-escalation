import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawerPeople, raisedByMeta } from '../lib/drawerPeople.mjs';

const roles = (list) => list.map((p) => `${p.role}: ${p.name}`);

test('MX issue for a KAM merchant names the assigned KAM, like the CM owner', () => {
  const e = { channel: 'MX', email: 'mx.member@example.com', kam_name: 'Kam One', cm_assigned: false };
  assert.deepEqual(roles(drawerPeople(e)), [
    'Assigned to: KAM',
    'Raised by (MX form): mx.member@example.com',
    'Assigned KAM: Kam One',
  ]);
  assert.equal(drawerPeople(e).at(-1).tone, 'blue'); // same marker as the CM owner
  assert.equal(raisedByMeta(e), 'MX · mx.member@example.com · assigned to KAM Kam One');
});

test('MX issue for a CM merchant keeps the CM owner pattern', () => {
  const e = { channel: 'MX', email: 'mx.member@example.com', kam_name: 'CM', cm_assigned: true, cm_owner_name: 'Cm Person' };
  assert.deepEqual(roles(drawerPeople(e)), [
    'Assigned to: CM',
    'Raised by (MX form): mx.member@example.com',
    'CM owner: Cm Person',
  ]);
  assert.equal(raisedByMeta(e), 'MX · mx.member@example.com · assigned to CM');
  // not picked yet
  assert.equal(drawerPeople({ ...e, cm_owner_name: null }).at(-1).name, 'CM queue');
});

test('MX issue with no KAM on record says so instead of showing a blank', () => {
  const e = { channel: 'MX', email: 'mx.member@example.com', kam_name: null, cm_assigned: false };
  assert.equal(drawerPeople(e).at(-1).name, 'No KAM found');
  assert.equal(raisedByMeta(e), 'MX · mx.member@example.com · no KAM found');
});

test('KAM form issue shows the KAM as the raiser', () => {
  const e = { channel: 'KAM', email: 'kam.one@example.com', kam_name: 'Kam One' };
  assert.deepEqual(roles(drawerPeople(e)), ['Raised by: Kam One']);
  assert.equal(raisedByMeta(e), 'KAM · Kam One');
  assert.deepEqual(drawerPeople(null), []);
});

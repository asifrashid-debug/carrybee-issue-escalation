import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildKamIndex, lookupKam, looseName, splitMerchantId, checkOpsHeader, planOpsRow, parseOpsRow, OPS_DIVISION_HEADERS, OPS_HEADERS } from '../lib/opsIssues.mjs';

// Shapes taken from the 13 Dec 2026 blank-KAM rows on the ISD, CTG and division sheets.
const master = [
  { business_id: '36615', business_name: 'Bright Future/ poron', kam_name: 'Raian Islam Rudra', is_active: true },
  { business_id: '15094', business_name: 'DARAZ-BANGLADESH', kam_name: 'Nuruzzaman Nahid', is_active: true },
  { business_id: '314', business_name: 'Tanha’s Collection', kam_name: 'Akash Saha', is_active: true },
  { business_id: '22135', business_name: 'Shokher Bazar', kam_name: 'Akash Saha', is_active: true },
  { business_id: '37381', business_name: 'Shokher Bazar', kam_name: 'Rizvi Ahmed Chowdhury', is_active: true },
  { business_id: '43892', business_name: 'Luxe Choco BD', kam_name: 'Akash Saha', is_active: true },
  { business_id: '50001', business_name: 'A.B Shop', kam_name: 'One', is_active: true },
  { business_id: '50002', business_name: 'AB Shop', kam_name: 'Two', is_active: true },
  { business_id: '50003', business_name: 'রূপকথা', kam_name: 'Bangla KAM', is_active: true },
  { business_id: '50004', business_name: 'Old Shop', kam_name: 'Gone', is_active: false },
];
const index = buildKamIndex(master);

test('exact names still match first, with no fallback tag', () => {
  assert.deepEqual(lookupKam(index, ' luxe  choco bd '), { kam: 'Akash Saha', status: 'matched' });
});

test('punctuation, hyphens, apostrophes and spacing are ignored when the exact name is missing', () => {
  assert.deepEqual(lookupKam(index, 'Bright Future/Poron'), { kam: 'Raian Islam Rudra', status: 'matched', via: 'loose' });
  assert.deepEqual(lookupKam(index, 'Daraz Bangladesh'), { kam: 'Nuruzzaman Nahid', status: 'matched', via: 'loose' });
  assert.deepEqual(lookupKam(index, 'Tanhas Collection'), { kam: 'Akash Saha', status: 'matched', via: 'loose' });
});

test('an exact name tie stays ambiguous; a loose-key tie between two merchants is ambiguous too', () => {
  assert.equal(lookupKam(index, 'Shokher Bazar').status, 'ambiguous');
  assert.equal(lookupKam(index, 'A.B Shop').kam, 'One');          // exact wins
  assert.equal(lookupKam(index, 'A-B Shop').status, 'ambiguous'); // loose key hits both A.B Shop and AB Shop
});

test('Bangla names keep their vowel signs in the loose key', () => {
  assert.equal(looseName('রূপকথা'), 'রূপকথা');
  assert.notEqual(looseName('রূপকথা'), looseName('রপকথ'));
  assert.equal(lookupKam(index, 'রূপকথা ').kam, 'Bangla KAM');
});

test('a Business ID in the Merchant Name cell resolves the KAM, which also settles same-name merchants', () => {
  assert.deepEqual(lookupKam(index, '37381'), { kam: 'Rizvi Ahmed Chowdhury', status: 'matched', via: 'id' });
  assert.deepEqual(lookupKam(index, 'Shokher Bazar (22135)'), { kam: 'Akash Saha', status: 'matched', via: 'id' });
  assert.deepEqual(lookupKam(index, '37381 - Shokher Bazar'), { kam: 'Rizvi Ahmed Chowdhury', status: 'matched', via: 'id' });
  assert.deepEqual(lookupKam(index, 'Shokher Bazar [ID 37381]'), { kam: 'Rizvi Ahmed Chowdhury', status: 'matched', via: 'id' });
});

test('an ID whose merchant does not fit the typed name is ignored, and the name decides', () => {
  assert.equal(lookupKam(index, 'Luxe Choco BD (22135)').kam, 'Akash Saha');
  assert.equal(lookupKam(index, 'Luxe Choco BD (22135)').via, undefined);
  assert.equal(lookupKam(index, 'Daraz Fashion (36615)').status, 'not_found');
});

test('inactive merchants, phone numbers and consignment IDs do not match', () => {
  assert.equal(lookupKam(index, 'Old Shop').status, 'not_found');
  assert.equal(lookupKam(index, '50004').status, 'not_found');
  assert.equal(lookupKam(index, '8809647092726').status, 'not_found');
  assert.equal(lookupKam(index, 'F1122D5LT2B').status, 'not_found');
});

test('splitMerchantId reads the supported ID forms and leaves plain names alone', () => {
  assert.deepEqual(splitMerchantId('43892'), { id: '43892', name: '' });
  assert.deepEqual(splitMerchantId('Luxe Choco BD (43892)'), { id: '43892', name: 'Luxe Choco BD' });
  assert.deepEqual(splitMerchantId('43892 | Luxe Choco BD'), { id: '43892', name: 'Luxe Choco BD' });
  assert.deepEqual(splitMerchantId('5 Minutes Shop'), { id: '', name: '5 Minutes Shop' });
  assert.deepEqual(splitMerchantId('Shop (24)'), { id: '', name: 'Shop (24)' });
});

test('planOpsRow writes the KAM found through the looser match', () => {
  const p = planOpsRow(parseOpsRow(['CB-1', '', 'F1', 'Bright Future/Poron']), index);
  assert.equal(p.actions.kam_name, 'Raian Islam Rudra');
  assert.equal(p.kamStatus, 'matched');
});

test('checkOpsHeader: case and spacing differences pass', () => {
  const head = OPS_HEADERS.map((h) => ` ${h.toUpperCase()}  `);
  assert.deepEqual(checkOpsHeader(head, OPS_HEADERS), { ok: true, repairs: [], problems: [] });
});

test('checkOpsHeader: a blank header cell is repaired, not fatal (Sylhet H1 on 13 Dec 2026)', () => {
  const head = [...OPS_DIVISION_HEADERS];
  head[7] = '';
  assert.deepEqual(checkOpsHeader(head, OPS_DIVISION_HEADERS), { ok: true, repairs: [{ cell: 'H1', value: 'HUB Name' }], problems: [] });
  const short = OPS_DIVISION_HEADERS.slice(0, 12); // M1 missing entirely
  assert.deepEqual(checkOpsHeader(short, OPS_DIVISION_HEADERS).repairs, [{ cell: 'M1', value: 'Team Lead Feedback' }]);
});

test('checkOpsHeader: renamed or moved columns stop the source and say which cell', () => {
  const head = [...OPS_HEADERS];
  head[7] = 'Hub';
  head[8] = 'HUB Name';
  const r = checkOpsHeader(head, OPS_HEADERS);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['H1 is "Hub" (expected "HUB Name")', 'I1 is "HUB Name" (expected "KAM Name")']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS_TIMESTAMP_FORMAT, opsRaiseTimeBackfill, opsTimestampFormatRequests } from '../lib/opsTimestamp.mjs';

const NOW = '2026-12-02T08:00:00Z';

test('a blank division raise time is backfilled from the existing DB timestamp', () => {
  assert.equal(opsRaiseTimeBackfill({
    sheetRaiseTime: '', consignmentId: 'C1', merchantName: '',
    dbRaisedAt: '2026-12-01T04:40:00Z', newRaisedAt: null, now: NOW,
  }), '01-Dec-2026 10:40 AM');
});

test('a new row uses the lifecycle timestamp created for this sync', () => {
  assert.equal(opsRaiseTimeBackfill({
    sheetRaiseTime: '', consignmentId: '', merchantName: 'Shop',
    dbRaisedAt: null, newRaisedAt: NOW, now: NOW,
  }), '02-Dec-2026 02:00 PM');
});

test('an existing sheet raise time is never replaced', () => {
  assert.equal(opsRaiseTimeBackfill({
    sheetRaiseTime: '01-Dec-2026 09:00 AM', consignmentId: 'C1', merchantName: '',
    dbRaisedAt: NOW, newRaisedAt: null, now: NOW,
  }), '');
});

test('a row with neither consignment nor merchant is not stamped', () => {
  assert.equal(opsRaiseTimeBackfill({
    sheetRaiseTime: '', consignmentId: '', merchantName: '',
    dbRaisedAt: NOW, newRaisedAt: NOW, now: NOW,
  }), '');
});

test('timestamp formatting covers B and Q:R with a date-time pattern', () => {
  const requests = opsTimestampFormatRequests(123, 5000);
  assert.equal(OPS_TIMESTAMP_FORMAT, 'dd-mmm-yyyy hh:mm am/pm');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].repeatCell.range, {
    sheetId: 123, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 1, endColumnIndex: 2,
  });
  assert.deepEqual(requests[1].repeatCell.range, {
    sheetId: 123, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 16, endColumnIndex: 18,
  });
  assert.equal(requests[0].repeatCell.cell.userEnteredFormat.numberFormat.type, 'DATE_TIME');
});

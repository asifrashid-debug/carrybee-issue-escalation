// Ops Issues timestamp helpers shared by the division sync and its tests.
import { fmtDhaka } from './divisionRows.mjs';

export const OPS_TIMESTAMP_FORMAT = 'dd-mmm-yyyy hh:mm am/pm';

// A blank B cell on a division Ops row is backfilled from the DB lifecycle time.
// New rows use the lifecycle time created for this sync; existing rows keep their
// original raised_at. Rows without a consignment or merchant are not issues yet.
export function opsRaiseTimeBackfill({ sheetRaiseTime, consignmentId, merchantName, dbRaisedAt, newRaisedAt, now }) {
  if (sheetRaiseTime || (!consignmentId && !merchantName)) return '';
  return fmtDhaka(dbRaisedAt || newRaisedAt || now);
}

// Sheets API repeatCell request for B (Issue Raise Time). Division N:P are
// static DB-calculated text and Q:R helpers are no longer used.
export function opsTimestampFormatRequests(sheetId, rowCount) {
  const endRowIndex = Math.max(2, rowCount || 2);
  return [{
    repeatCell: {
      range: { sheetId, startRowIndex: 1, endRowIndex, startColumnIndex: 1, endColumnIndex: 2 },
      cell: { userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: OPS_TIMESTAMP_FORMAT } } },
      fields: 'userEnteredFormat.numberFormat',
    },
  }];
}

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

// Sheets API repeatCell requests for B (Issue Raise Time) and Q:R (helpers).
export function opsTimestampFormatRequests(sheetId, rowCount) {
  const endRowIndex = Math.max(2, rowCount || 2);
  return [
    { startColumnIndex: 1, endColumnIndex: 2 },
    { startColumnIndex: 16, endColumnIndex: 18 },
  ].map(({ startColumnIndex, endColumnIndex }) => ({
    repeatCell: {
      range: { sheetId, startRowIndex: 1, endRowIndex, startColumnIndex, endColumnIndex },
      cell: { userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: OPS_TIMESTAMP_FORMAT } } },
      fields: 'userEnteredFormat.numberFormat',
    },
  }));
}

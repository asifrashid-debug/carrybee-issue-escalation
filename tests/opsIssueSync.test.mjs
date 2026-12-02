import test from 'node:test';
import assert from 'node:assert/strict';
import { syncZone } from '../lib/opsIssueSync.js';
import { OPS_DIVISION_HEADERS, buildKamIndex } from '../lib/opsIssues.mjs';

const HEADERS = [
  ...OPS_DIVISION_HEADERS,
  'Response Within', 'Issue Pick SLA', 'Issue Resolution SLA',
  'Pick Done At (helper)', 'Resolved At (helper)',
];

function fakeDb(record) {
  const upserts = [];
  const sb = {
    from(table) {
      assert.equal(table, 'ops_issues');
      return {
        select() {
          return { in: async () => ({ data: record ? [record] : [], error: null }) };
        },
        async upsert(rows) {
          upserts.push(...rows);
          return { error: null };
        },
      };
    },
  };
  return { sb, upserts };
}

function fakeSheets(row) {
  const valueWrites = [];
  const formatWrites = [];
  const sheets = {
    spreadsheets: {
      values: {
        get: async () => ({ data: { values: [HEADERS, row] } }),
        batchUpdate: async ({ requestBody }) => {
          valueWrites.push(requestBody);
          return { data: {} };
        },
      },
      get: async () => ({ data: { sheets: [{ properties: { title: 'Ops Issues', sheetId: 7, gridProperties: { rowCount: 5000 } } }] } }),
      batchUpdate: async ({ requestBody }) => {
        formatWrites.push(requestBody);
        return { data: {} };
      },
    },
  };
  return { sheets, valueWrites, formatWrites };
}

test('division sync replaces N:P formulas with DB-calculated values and never writes Q:R', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  process.env.SHEET_OSD = 'osd-id';
  const record = {
    issue_id: 'CB-02-12-TEST',
    raised_at: '2026-11-30T12:10:00Z',
    picked_at: '2026-11-30T12:16:00Z',
    closed_at: '2026-11-30T12:31:00Z',
    issue_status: 'Resolved',
    validation: 'Valid',
    kam_feedback: 'Please QC request korben',
    team_lead_feedback: null,
    sheet_spreadsheet_id: 'sylhet-id',
    sheet_row_number: 2,
  };
  const row = [
    'CB-02-12-TEST', '30-Nov-2026 06:10 PM', 'C1', 'Shop', 'Return Issue', 'Fake Customer',
    'hub note', 'Sylhet-Sadar', 'KAM', 'Resolved', 'Valid', 'Please QC request korben', '',
    '=B2', '=B2', '=B2', '', '',
  ];
  const { sb, upserts } = fakeDb(record);
  const { sheets, valueWrites, formatWrites } = fakeSheets(row);

  const report = await syncZone('DIVISION_SYLHET', { sb, sheets, index: buildKamIndex([]), users: [] });

  assert.equal(report.slaWriteBacks, 1);
  const writes = valueWrites.flatMap((w) => w.data);
  const slaWrite = writes.find((w) => w.range === "'Ops Issues'!N2:P2");
  assert.deepEqual(slaWrite.values, [['Responded', 'Within SLA', 'Within SLA']]);
  assert.equal(valueWrites.every((w) => w.valueInputOption === 'RAW'), true);
  assert.equal(writes.some((w) => /Q\d+:R\d+/.test(w.range)), false);
  assert.equal(upserts[0].response_within, 'Responded');
  assert.equal(upserts[0].issue_pick_sla, 'Within SLA');
  assert.equal(upserts[0].issue_resolution_sla, 'Within SLA');
  assert.equal(upserts[0].team_lead_feedback, null);
  assert.equal(formatWrites.length, 1);
  assert.deepEqual(formatWrites[0].requests[0].repeatCell.range, {
    sheetId: 7, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 1, endColumnIndex: 2,
  });
});

test('division sync leaves already-correct static N:P values alone', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  process.env.SHEET_OSD = 'osd-id';
  const record = {
    issue_id: 'CB-02-12-TEST', raised_at: '2026-11-30T12:10:00Z', picked_at: '2026-11-30T12:16:00Z',
    closed_at: '2026-11-30T12:31:00Z', issue_status: 'Resolved', validation: 'Valid',
    kam_feedback: 'Please QC request korben', team_lead_feedback: null,
    sheet_spreadsheet_id: 'sylhet-id', sheet_row_number: 2,
  };
  const row = [
    'CB-02-12-TEST', '30-Nov-2026 06:10 PM', 'C1', 'Shop', 'Return Issue', 'Fake Customer',
    'hub note', 'Sylhet-Sadar', 'KAM', 'Resolved', 'Valid', 'Please QC request korben', '',
    'Responded', 'Within SLA', 'Within SLA', '', '',
  ];
  const { sb } = fakeDb(record);
  const { sheets, valueWrites } = fakeSheets(row);

  const report = await syncZone('DIVISION_SYLHET', { sb, sheets, index: buildKamIndex([]), users: [] });

  assert.equal(report.slaWriteBacks, 0);
  assert.equal(valueWrites.length, 0);
});

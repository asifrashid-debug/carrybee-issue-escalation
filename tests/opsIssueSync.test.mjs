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

function fakeSheets(row, headers = HEADERS) {
  const valueWrites = [];
  const formatWrites = [];
  const sheets = {
    spreadsheets: {
      values: {
        get: async () => ({ data: { values: [headers, row] } }),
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

test('division sync stores calculated N:P in the DB without backfilling historical sheet formulas', async () => {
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

  assert.equal(report.slaWriteBacks, 0);
  const writes = valueWrites.flatMap((w) => w.data);
  assert.equal(writes.some((w) => w.range === "'Ops Issues'!N2:P2"), false);
  assert.equal(valueWrites.every((w) => w.valueInputOption === 'RAW'), true);
  assert.equal(writes.some((w) => /Q\d+:R\d+/.test(w.range)), false);
  assert.equal(upserts[0].response_within, 'Responded');
  assert.equal(upserts[0].issue_pick_sla, 'Within SLA');
  assert.equal(upserts[0].issue_resolution_sla, 'Within SLA');
  assert.equal(upserts[0].team_lead_feedback, null);
  assert.equal(upserts[0].sla_projection_enabled_at, undefined);
  assert.equal(formatWrites.length, 1);
  assert.deepEqual(formatWrites[0].requests[0].repeatCell.range, {
    sheetId: 7, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: 1, endColumnIndex: 2,
  });
});

test('division sync refreshes N:P only after the forward-projection marker is enabled', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  process.env.SHEET_OSD = 'osd-id';
  const record = {
    issue_id: 'CB-02-12-TEST', raised_at: '2026-11-30T12:10:00Z', picked_at: '2026-11-30T12:16:00Z',
    closed_at: '2026-11-30T12:31:00Z', issue_status: 'Resolved', validation: 'Valid',
    kam_feedback: 'Please QC request korben', team_lead_feedback: null,
    sheet_spreadsheet_id: 'sylhet-id', sheet_row_number: 2,
    sla_projection_enabled_at: '2026-12-02T10:00:00Z',
  };
  const row = [
    'CB-02-12-TEST', '30-Nov-2026 06:10 PM', 'C1', 'Shop', 'Return Issue', 'Fake Customer',
    'hub note', 'Sylhet-Sadar', 'KAM', 'Resolved', 'Valid', 'Please QC request korben', '',
    '=B2', '=B2', '=B2', '', '',
  ];
  const { sb } = fakeDb(record);
  const { sheets, valueWrites } = fakeSheets(row);

  const report = await syncZone('DIVISION_SYLHET', { sb, sheets, index: buildKamIndex([]), users: [] });

  assert.equal(report.slaWriteBacks, 1);
  const writes = valueWrites.flatMap((w) => w.data);
  const slaWrite = writes.find((w) => w.range === "'Ops Issues'!N2:P2");
  assert.deepEqual(slaWrite.values, [['Responded', 'Within SLA', 'Within SLA']]);
  assert.equal(writes.some((w) => /Q\d+:R\d+/.test(w.range)), false);
});

test('a post-deploy Team Lead Feedback change opts a historical row into static N:P projection', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  process.env.SHEET_OSD = 'osd-id';
  const record = {
    issue_id: 'CB-02-12-TEST', raised_at: '2026-11-30T12:10:00Z', picked_at: '2026-11-30T12:16:00Z',
    closed_at: '2026-11-30T12:31:00Z', issue_status: 'Resolved', validation: 'Valid',
    kam_feedback: 'Please QC request korben', team_lead_feedback: null,
    sheet_spreadsheet_id: 'sylhet-id', sheet_row_number: 2, sla_projection_enabled_at: null,
  };
  const row = [
    'CB-02-12-TEST', '30-Nov-2026 06:10 PM', 'C1', 'Shop', 'Return Issue', 'Fake Customer',
    'hub note', 'Sylhet-Sadar', 'KAM', 'Resolved', 'Valid', 'Please QC request korben', 'QC complete',
    '=B2', '=B2', '=B2', '', '',
  ];
  const { sb, upserts } = fakeDb(record);
  const { sheets, valueWrites } = fakeSheets(row);

  const report = await syncZone('DIVISION_SYLHET', { sb, sheets, index: buildKamIndex([]), users: [] });

  assert.equal(report.slaWriteBacks, 1);
  assert.equal(upserts[0].team_lead_feedback, 'QC complete');
  assert.equal(typeof upserts[0].sla_projection_enabled_at, 'string');
  const writes = valueWrites.flatMap((w) => w.data);
  assert.deepEqual(writes.find((w) => w.range === "'Ops Issues'!N2:P2").values, [['Responded', 'Within SLA', 'Within SLA']]);
});

test('a blank header cell no longer skips the sheet: it is written back and the row still syncs (Sylhet H1, 13 Dec 2026)', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  process.env.SHEET_OSD = 'osd-id';
  const headers = [...HEADERS];
  headers[7] = '';
  const row = [
    'CB-13-12-TEST', '13-Dec-2026 03:00 PM', 'F1', 'Bright Future/Poron', 'Return Issue', 'Product Issue',
    '', 'Sylhet-Beanibazar', '', 'Raised', '', '', '',
  ];
  const { sb, upserts } = fakeDb(null);
  const { sheets, valueWrites } = fakeSheets(row, headers);
  const index = buildKamIndex([{ business_id: '36615', business_name: 'Bright Future/ poron', kam_name: 'Raian Islam Rudra', is_active: true }]);

  const report = await syncZone('DIVISION_SYLHET', { sb, sheets, index, users: [] });

  assert.deepEqual(report.headerRepaired, ['H1']);
  assert.equal(report.kamFilled, 1);
  const writes = valueWrites.flatMap((w) => w.data);
  assert.deepEqual(writes.find((w) => w.range === "'Ops Issues'!H1").values, [['HUB Name']]);
  assert.deepEqual(writes.find((w) => w.range === "'Ops Issues'!I2").values, [['Raian Islam Rudra']]);
  assert.equal(upserts[0].kam_name, 'Raian Islam Rudra');
});

test('a renamed header still stops the sheet, and the error names the cell', async () => {
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const headers = [...HEADERS];
  headers[8] = 'KAM';
  const { sb } = fakeDb(null);
  const { sheets, valueWrites } = fakeSheets(['CB-1', '', 'F1', 'Shop'], headers);
  await assert.rejects(
    syncZone('DIVISION_SYLHET', { sb, sheets, index: buildKamIndex([]), users: [] }),
    /I1 is "KAM" \(expected "KAM Name"\)/,
  );
  assert.equal(valueWrites.length, 0);
});

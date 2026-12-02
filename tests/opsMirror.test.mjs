import test from 'node:test';
import assert from 'node:assert/strict';
import { mirrorOpsRecordsToOsd } from '../lib/opsMirror.mjs';
import { OPS_HEADERS } from '../lib/opsIssues.mjs';

function fakeSheets({ rows = [], rowCount = 5000 } = {}) {
  const state = rows.map((r) => [...r]);
  const writes = [];
  return {
    state,
    writes,
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { title: 'Ops Issues', sheetId: 1, gridProperties: { rowCount } } }] } }),
      values: {
        get: async ({ range }) => {
          if (range === "'Ops Issues'!A:A") return { data: { values: state.map((r) => [r[0]]) } };
          return { data: { values: state } };
        },
        batchUpdate: async ({ requestBody }) => {
          writes.push(...requestBody.data);
          for (const item of requestBody.data) {
            const m = /!([A-Z]+)(\d+):([A-Z]+)\d+/.exec(item.range);
            if (!m) continue;
            const row = Number(m[2]);
            const startCol = m[1].charCodeAt(0) - 65;
            while (state.length < row) state.push([]);
            const next = [...state[row - 1]];
            item.values[0].forEach((v, i) => { next[startCol + i] = v; });
            state[row - 1] = next;
          }
          return { data: {} };
        },
      },
    },
  };
}

const baseRecord = {
  issue_id: 'CB-02-12-AAAA',
  raised_at: '2026-12-02T08:00:00Z',
  consignment_id: 'C1',
  merchant_name: 'Shop',
  issue_category: 'Return Issue',
  issue_sub_category: 'Fake Customer',
  hub_feedback: 'please check',
  hub_name: 'Sylhet-Sadar',
  kam_name: 'KAM One',
  issue_status: 'Raised',
  validation: '',
  kam_feedback: '',
  sheet_spreadsheet_id: 'sylhet-id',
  sheet_row_number: 2,
};

test('OSD mirror appends missing division issues and updates existing rows without replacing raise time', async () => {
  process.env.SHEET_OSD = 'osd-id';
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const existing = [...OPS_HEADERS];
  existing[0] = baseRecord.issue_id;
  existing[1] = '02-Dec-2026 2:00 PM';
  existing[3] = 'Old merchant';
  const sheets = fakeSheets({ rows: [OPS_HEADERS, existing] });
  const second = { ...baseRecord, issue_id: 'CB-02-12-BBBB', sheet_row_number: 3 };
  const report = await mirrorOpsRecordsToOsd({ sheets, records: [baseRecord, second], osdHubNames: ['Sylhet-Sadar'] });
  assert.equal(report.appended, 1);
  assert.equal(report.updated, 1);
  assert.equal(report.written, 2);
  assert.equal(sheets.state[1][1], '02-Dec-2026 2:00 PM');
  assert.equal(sheets.state[1][3], 'Shop');
  assert.equal(sheets.state[2][0], 'CB-02-12-BBBB');
  assert.equal(sheets.state[2][8], 'KAM One');
});

test('OSD mirror dry run plans writes without changing the sheet', async () => {
  process.env.SHEET_OSD = 'osd-id';
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const sheets = fakeSheets({ rows: [OPS_HEADERS] });
  const report = await mirrorOpsRecordsToOsd({ sheets, records: [baseRecord], dryRun: true, osdHubNames: ['Sylhet-Sadar'] });
  assert.equal(report.wouldWrite, 1);
  assert.equal(report.written, 0);
  assert.equal(sheets.writes.length, 0);
  assert.equal(sheets.state.length, 1);
});

test('OSD mirror preserves existing Team Lead feedback and fills N:P formulas on new rows', async (t) => {
  process.env.SHEET_OSD = 'osd-id';
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const existing = new Array(OPS_HEADERS.length).fill('');
  existing[0] = baseRecord.issue_id;
  existing[1] = '02-Dec-2026 2:00 PM';
  existing[12] = 'Team lead response';
  existing[13] = '=B2';
  existing[14] = '=B2';
  existing[15] = '=B2';
  const sheets = fakeSheets({ rows: [OPS_HEADERS, existing] });
  const second = { ...baseRecord, issue_id: 'CB-02-12-BBBB', sheet_row_number: 3 };
  const report = await mirrorOpsRecordsToOsd({ sheets, records: [baseRecord, second], osdHubNames: ['Sylhet-Sadar'] });
  assert.equal(report.appended, 1);
  assert.equal(sheets.state[1][12], 'Team lead response');
  assert.equal(sheets.state[2][13], '=B3');
  assert.equal(sheets.state[2][15], '=B3');
  assert.deepEqual(sheets.writes.filter((w) => w.range.includes(':L')).map((w) => w.values[0][0]), [baseRecord.issue_id, 'CB-02-12-BBBB']);
  assert.equal(sheets.writes.find((w) => w.range === "'Ops Issues'!N3:P3").values[0][0], '=B3');
});

test('OSD mirror writes lifecycle helper timestamps for server-appended rows', async () => {
  process.env.SHEET_OSD = 'osd-id';
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const sheets = fakeSheets({ rows: [OPS_HEADERS] });
  const closed = {
    ...baseRecord, issue_status: 'Not Resolved',
    picked_at: '2026-12-02T08:05:00Z', closed_at: '2026-12-02T08:30:00Z',
  };
  await mirrorOpsRecordsToOsd({ sheets, records: [closed], osdHubNames: ['Sylhet-Sadar'] });
  assert.equal(sheets.state[1][16], '02-Dec-2026 02:05 PM');
  assert.equal(sheets.state[1][17], '02-Dec-2026 02:30 PM');
  assert.deepEqual(sheets.writes.find((w) => w.range === "'Ops Issues'!Q2:R2").values, [['02-Dec-2026 02:05 PM', '02-Dec-2026 02:30 PM']]);
});

test('OSD mirror ignores issues that belong to neither a division sheet nor an OSD hub', async () => {
  process.env.SHEET_OSD = 'osd-id';
  process.env.SHEET_OSD_SYLHET = 'sylhet-id';
  const sheets = fakeSheets({ rows: [OPS_HEADERS] });
  const foreign = { ...baseRecord, sheet_spreadsheet_id: 'isd-id', hub_name: 'ISD Hub' };
  const report = await mirrorOpsRecordsToOsd({ sheets, records: [foreign], osdHubNames: ['Sylhet-Sadar'] });
  assert.equal(report.records, 0);
  assert.equal(sheets.writes.length, 0);
});

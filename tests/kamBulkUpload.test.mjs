import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  KAM_BULK_HEADERS, KAM_BULK_BATCH, KAM_BULK_MAX_ROWS, canBulkUpload, isYes,
  parseCsv, sampleCsv, referenceCsv, readUpload, checkRow, resultCsv,
} from '../lib/kamBulkUpload.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const HUBS = [
  { hub_name: 'Uttara', zone: 'ISD', division: 'Dhaka', is_active: true },
  { hub_name: 'CTG-GEC', zone: 'CTG', division: 'Chattogram', is_active: true },
];
const CATS = [
  { side: 'requester', is_active: true, category: 'Delivery', sub_category: 'Not delivered', routing_sheet: 'HUB' },
  { side: 'requester', is_active: true, category: 'Tech', sub_category: 'App issue', routing_sheet: 'Tech' },
  { side: 'requester', is_active: true, category: 'Pickup Request', sub_category: 'Pickup delayed', routing_sheet: 'FMH' },
  { side: 'responder', is_active: true, category: 'Hub only', sub_category: 'Not for KAM', routing_sheet: 'HUB' },
];
const LISTS = { hubs: HUBS, categories: CATS };
const DETAILS = 'Customer says the parcel was not delivered yet.';
const line = (cells) => cells.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',');
const file = (...rows) => [KAM_BULK_HEADERS.join(','), ...rows.map(line)].join('\r\n');
const row = (o = {}) => {
  const r = { 'Consignment ID': 'CB123', 'Concern Hub': 'Uttara', 'Issue Category': 'Delivery', 'Issue Sub Category': 'Not delivered', 'Issue Details': DETAILS, ...o };
  return KAM_BULK_HEADERS.map((h) => r[h] ?? '');
};

test('only team leads, CM leads and admin get the bulk upload; limits are set', () => {
  assert.equal(canBulkUpload('team_lead'), true);
  assert.equal(canBulkUpload('cm_lead'), true);
  assert.equal(canBulkUpload('admin'), true);
  for (const r of ['requester', 'cm_member', 'mx', undefined]) assert.equal(canBulkUpload(r), false, String(r));
  assert.equal(KAM_BULK_BATCH, 25);
  assert.equal(KAM_BULK_MAX_ROWS, 500);
});

test('the sample CSV has the header row and valid examples from the live lists', () => {
  const csv = sampleCsv(LISTS);
  assert.ok(csv.startsWith('﻿'), 'BOM so Excel opens it as UTF-8');
  const t = parseCsv(csv);
  assert.deepEqual(t[0], KAM_BULK_HEADERS);
  assert.equal(t.length, 3);
  const parsed = readUpload(csv);
  assert.equal(parsed.rows.length, 2);
  for (const r of parsed.rows) assert.deepEqual(checkRow(r.body, LISTS), [], `sample row ${r.line} is valid`);
  assert.equal(parsed.rows[1].body.route_hub, true, 'the choose-your-route example says Yes to HUB');
});

test('the reference list has every active hub and requester category with its routing', () => {
  const csv = referenceCsv(LISTS);
  assert.match(csv, /Uttara,ISD,Dhaka/);
  assert.match(csv, /Delivery,Not delivered,Set by sub category: HUB,Ignored/);
  assert.match(csv, /Tech,App issue,You choose/);
  assert.match(csv, /Pickup Request,Pickup delayed,Set by sub category: HUB,Used/);
  assert.doesNotMatch(csv, /Not for KAM/);
});

test('reading the file: headers in any case/order, quoted cells, Yes/No routes, row numbers', () => {
  const headers = [...KAM_BULK_HEADERS].reverse().map((h) => h.toUpperCase());
  const cells = row({ 'Issue Category': 'Tech', 'Issue Sub Category': 'App issue', 'Issue Details': 'Long text, with a comma\nand a new line.', 'Send to HUB': 'yes', 'Send to IR': 'No', 'Mail Subject': 'Check' }).reverse();
  const r = readUpload(`${headers.join(',')}\n${line(cells)}\n\n`);
  assert.equal(r.rows.length, 1);
  const b = r.rows[0].body;
  assert.equal(r.rows[0].line, 2);
  assert.equal(b.channel, 'KAM');
  assert.equal(b.issue_details, 'Long text, with a comma\nand a new line.');
  assert.equal(b.route_hub, true);
  assert.equal(b.route_ir, false);
  assert.equal(b.mail_subject, 'Check');
  assert.equal(b.merchant_name, undefined, 'merchant only kept for Pickup Request');
  assert.equal(isYes('Y'), true);
  assert.equal(isYes('no'), false);
});

test('file-level problems are explained', () => {
  assert.match(readUpload('').error, /empty/);
  assert.match(readUpload('Consignment ID,Concern Hub\nA,B').error, /Missing columns: Issue Category, Issue Sub Category, Issue Details/);
  assert.match(readUpload(KAM_BULK_HEADERS.join(',')).error, /no issues/);
  const many = file(...Array.from({ length: 501 }, () => row()));
  assert.match(readUpload(many).error, /up to 500/);
});

test('row checks use the form rules and fix up letter case', () => {
  const ok = readUpload(file(row({ 'Concern Hub': ' uttara ', 'Issue Category': 'delivery', 'Issue Sub Category': 'NOT DELIVERED', 'Consignment ID': 'cb123' }))).rows[0].body;
  assert.deepEqual(checkRow(ok, LISTS), []);
  assert.equal(ok.concern_hub, 'Uttara');
  assert.equal(ok.issue_category, 'Delivery');
  assert.equal(ok.consignment_id, 'CB123');

  const errs = (o) => checkRow(readUpload(file(row(o))).rows[0].body, LISTS).join(' | ');
  assert.match(errs({ 'Concern Hub': 'Nowhere' }), /not in Hub Master/);
  assert.match(errs({ 'Issue Sub Category': 'Wrong' }), /not a category pair/);
  assert.match(errs({ 'Issue Category': 'Hub only', 'Issue Sub Category': 'Not for KAM' }), /not a category pair/);
  assert.match(errs({ 'Consignment ID': '' }), /Consignment ID is required/);
  assert.match(errs({ 'Consignment ID': 'CB 12/3' }), /letters, numbers/);
  assert.match(errs({ 'Issue Details': 'too short' }), /at least 20 characters/);
  assert.match(errs({ 'Issue Category': 'Tech', 'Issue Sub Category': 'App issue' }), /put Yes in at least one Send to column/);
  assert.equal(errs({ 'Issue Category': 'Tech', 'Issue Sub Category': 'App issue', 'Send to IR': 'Yes' }), '');
  assert.equal(errs({ 'Issue Category': 'Pickup Request', 'Issue Sub Category': 'Pickup delayed', 'Consignment ID': '', Merchant: 'Luxe Choco BD' }), '');
  assert.match(errs({ 'Consignment ID': 'Uttara' }), /hub name/i);
});

test('the results file lists each row with its Issue ID or reason', () => {
  const csv = resultCsv([
    { line: 2, issue_id: 'CB-1', zone: 'ISD', body: { consignment_id: 'CB123', concern_hub: 'Uttara', issue_category: 'Delivery', issue_sub_category: 'Not delivered' } },
    { line: 3, error: 'Concern Hub must be selected from Hub Master (no free text).', body: { consignment_id: 'CB9' } },
  ]);
  assert.match(csv, /2,Raised,CB-1,ISD,CB123,Uttara,Delivery,Not delivered,/);
  assert.match(csv, /3,Not raised,,,CB9,,,,Concern Hub must be selected/);
});

test('the bulk route is team-lead only and raises each row with the form\'s own function', () => {
  const route = read('app/api/escalations/bulk-upload/route.js');
  assert.match(route, /canBulkUpload\(session\.role\)/);
  assert.match(route, /Only team leads and CM leads can bulk upload KAM issues/);
  assert.match(route, /rows\.length > KAM_BULK_BATCH/);
  assert.match(route, /channel: 'KAM'/);
  assert.match(route, /createEscalation\(sb, session, body, cache\)/);

  const single = read('app/api/escalations/route.js');
  assert.match(single, /createEscalation\(sb, session, body\)/);
  const create = read('lib/escalationCreate.js');
  for (const rule of ['kamParcelError(', 'consignmentHubError(body.consignment_id, body.concern_hub)', "eq('side', 'requester')", 'routesForCategory(', 'priorityForIssueType(', "rpc('next_issue_id')", 'enqueueHubWrite(', "session.email, 'form')"]) {
    assert.ok(create.includes(rule), rule);
  }
});

test('the KAM form shows the switch only to team leads and CM leads, and the panel offers the sample', () => {
  const form = read('components/EscalationForm.js');
  assert.match(form, /const bulkOn = isKam && canBulkUpload\(me\?\.role\)/);
  assert.match(form, /\{bulkOn && \(/);
  assert.match(form, /<KamBulkUpload masters=\{masters\}/);
  const panel = read('components/KamBulkUpload.js');
  assert.match(panel, /sampleCsv\(lists\)/);
  assert.match(panel, /referenceCsv\(lists\)/);
  assert.match(panel, /fetch\('\/api\/escalations\/bulk-upload'/);
  assert.match(panel, /i \+= KAM_BULK_BATCH/);
  assert.match(panel, /resultCsv\(results\)/);
});

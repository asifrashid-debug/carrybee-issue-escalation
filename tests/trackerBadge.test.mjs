import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAllPages } from '../lib/pagination.mjs';
import {
  capSeenMap, hasLayerResponse, layerFingerprint, viewerKamNames, isNamedToViewer, trackerItems,
  trackerNamePattern, trackerBadgeFilter, exactUnseenTrackerCount, unseenTrackerItems, unseenTrackerCount,
  trackerSeenKey, parseSeenMap, withSeen,
} from '../lib/trackerBadge.mjs';

const mxRaiser = { email: 'mx.one@carrybee.com', role: 'mx', display_name: 'MX One', kam_aliases: [] };
const cm = { email: 'cm.one@carrybee.com', role: 'cm_member', display_name: 'CM One', kam_aliases: [] };
const kam = { email: 'kam.one@carrybee.com', role: 'requester', display_name: 'Nadia Noor', kam_aliases: ['NN'] };
const lead = { email: 'lead@carrybee.com', role: 'team_lead', display_name: 'Team Lead', kam_aliases: [] };

const esc = (over = {}) => ({
  issue_id: 'CB-1', email: 'other@carrybee.com', channel: 'MX', kam_name: 'Someone Else',
  cm_owner_email: null, layer1_response: null, layer2_response: null, layer3_response: null, ...over,
});

test('a layer response is any non-blank Layer 1, 2 or 3 response', () => {
  assert.equal(hasLayerResponse(esc()), false);
  assert.equal(hasLayerResponse(esc({ layer1_response: '   ' })), false);
  assert.equal(hasLayerResponse(esc({ layer1_response: 'checked' })), true);
  assert.equal(hasLayerResponse(esc({ layer3_response: 'final check' })), true);
});

test('fingerprint changes when a layer response changes, and not when it is the same', () => {
  const a = layerFingerprint(esc({ layer1_response: 'checked' }));
  assert.equal(a, layerFingerprint(esc({ layer1_response: ' checked ' })));
  assert.notEqual(a, layerFingerprint(esc({ layer1_response: 'checked', layer2_response: 'escalated' })));
});

test('viewer KAM names come from display name and aliases, not the CM placeholder', () => {
  assert.deepEqual(viewerKamNames(kam), ['nadia noor', 'nn']);
  assert.deepEqual(viewerKamNames({ display_name: 'CM', kam_aliases: [] }), []);
});

test('the MX raiser is named on their own MX issue', () => {
  assert.equal(isNamedToViewer(esc({ email: 'MX.One@carrybee.com' }), mxRaiser), true);
});

test('the CM owner is named; another CM is not', () => {
  const e = esc({ cm_owner_email: 'cm.one@carrybee.com' });
  assert.equal(isNamedToViewer(e, cm), true);
  assert.equal(isNamedToViewer(e, { ...cm, email: 'cm.two@carrybee.com' }), false);
});

test('a KAM is named by the KAM name on an MX issue, case and spacing ignored', () => {
  assert.equal(isNamedToViewer(esc({ kam_name: '  nadia   NOOR ' }), kam), true);
  assert.equal(isNamedToViewer(esc({ kam_name: 'NN' }), kam), true);
  assert.equal(isNamedToViewer(esc({ kam_name: 'Someone Else' }), kam), false);
});

test('a KAM name on a non-MX issue does not name the viewer', () => {
  assert.equal(isNamedToViewer(esc({ channel: 'KAM', kam_name: 'NN' }), kam), false);
});

test('a team lead is a KAM too: named by their own KAM name, not by a teammate\'s', () => {
  assert.equal(isNamedToViewer(esc({ kam_name: 'Team Lead' }), lead), true);
  assert.equal(isNamedToViewer(esc({ kam_name: 'Someone Else' }), lead), false);
});

test('only named issues with a layer response become badge items', () => {
  const escs = [
    esc({ issue_id: 'CB-2', email: mxRaiser.email, layer1_response: 'ok' }),
    esc({ issue_id: 'CB-3', email: mxRaiser.email }),
    esc({ issue_id: 'CB-4', email: 'x@carrybee.com', layer2_response: 'ok' }),
    esc({ issue_id: 'CB-5', channel: 'KAM', email: mxRaiser.email, layer1_response: 'ok' }),
  ];
  assert.deepEqual(trackerItems(escs, mxRaiser).map((i) => i.issue_id), ['CB-2']);
});

test('seen per issue: opening clears it, a new layer response brings it back', () => {
  const first = trackerItems([esc({ issue_id: 'CB-7', email: mxRaiser.email, layer1_response: 'a' })], mxRaiser);
  assert.equal(unseenTrackerItems(first, {}).length, 1);

  const seen = withSeen({}, 'CB-7', first[0].fingerprint);
  assert.equal(unseenTrackerItems(first, seen).length, 0);
  assert.equal(unseenTrackerCount(1, first, seen), 0);
  assert.equal(unseenTrackerCount(3, first, seen), 2);

  const later = trackerItems([esc({ issue_id: 'CB-7', email: mxRaiser.email, layer1_response: 'a', layer2_response: 'b' })], mxRaiser);
  assert.equal(unseenTrackerItems(later, seen).length, 1);
  assert.equal(unseenTrackerCount(3, later, seen), 3);
});

test('seen state for one issue does not clear another', () => {
  const items = trackerItems([
    esc({ issue_id: 'CB-8', email: mxRaiser.email, layer1_response: 'a' }),
    esc({ issue_id: 'CB-9', email: mxRaiser.email, layer1_response: 'b' }),
  ], mxRaiser);
  const seen = withSeen({}, 'CB-8', items[0].fingerprint);
  assert.deepEqual(unseenTrackerItems(items, seen).map((i) => i.issue_id), ['CB-9']);
});

test('seen key is per viewer; parseSeenMap ignores bad values', () => {
  assert.equal(trackerSeenKey('MX.One@Carrybee.com'), 'cb-tracker-seen:mx.one@carrybee.com');
  assert.deepEqual(parseSeenMap('{"CB-1":"ab","CB-2":5}'), { 'CB-1': 'ab' });
  assert.deepEqual(parseSeenMap('[1,2]'), {});
  assert.deepEqual(parseSeenMap('nope'), {});
  assert.deepEqual(parseSeenMap(null), {});
});

function dbCandidate(row, viewer) {
  const onTrackerRoute = row.route_hub || row.route_ir || row.route_central_sort || row.route_tnl;
  const named = String(row.email || '').toLowerCase() === viewer.email.toLowerCase()
    || String(row.cm_owner_email || '').toLowerCase() === viewer.email.toLowerCase()
    || viewerKamNames(viewer).some((name) => {
      const pattern = trackerNamePattern(name).slice(1, -1)
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replaceAll('*', '.*');
      return new RegExp(`^${pattern}$`, 'i').test(String(row.kam_name || ''));
    });
  const hasNonWhitespaceLayer = ['layer1_response', 'layer2_response', 'layer3_response']
    .some((key) => row[key] != null && !/^[\s]*$/.test(String(row[key])));
  return row.channel === 'MX' && row.is_archived === false && onTrackerRoute && named && hasNonWhitespaceLayer;
}

test('count path matches legacy fetchAll + trackerItems for names, blank layers, aliases, and changed seen fingerprints', async () => {
  const viewer = { email: 'viewer@carrybee.com', role: 'requester', display_name: '  Nadia   Noor ', kam_aliases: ['NN'] };
  const fixture = [
    esc({ issue_id: 'CB-BLANK', email: viewer.email, layer1_response: '   ', route_hub: true, is_archived: false }),
    esc({ issue_id: 'CB-MULTI', kam_name: 'Nadia        Noor', layer2_response: '  Replied  ', route_hub: true, is_archived: false }),
    esc({ issue_id: 'CB-PARTIAL', kam_name: 'Nadia Noor Rahman', layer1_response: 'Partially matched', route_hub: true, is_archived: false }),
    esc({ issue_id: 'CB-ALIAS', kam_name: 'NN', layer3_response: 'Resolved', route_ir: true, is_archived: false }),
    esc({ issue_id: 'CB-SEEN-CHANGED', email: viewer.email, layer1_response: 'old', layer2_response: 'new', route_hub: true, is_archived: false }),
    esc({ issue_id: 'CB-SEEN-SAME', email: viewer.email, layer1_response: 'same', route_tnl: true, is_archived: false }),
  ];
  const oldSeenFingerprint = layerFingerprint(esc({ layer1_response: 'old' }));
  const unchangedFingerprint = layerFingerprint(fixture[5]);
  const seen = {
    'CB-SEEN-CHANGED': oldSeenFingerprint,
    'CB-SEEN-SAME': unchangedFingerprint,
  };

  // Legacy behavior fetched every DB page before applying trackerItems and per-browser seen state.
  const legacyRows = await readAllPages(async (from, to) => ({ data: fixture.slice(from, to + 1), error: null }), { pageSize: 2 });
  const legacyCount = unseenTrackerItems(trackerItems(legacyRows.rows, viewer), seen).length;

  // The <=500 replacement path fetches narrow candidate rows and applies the exact JS rule.
  const dbRows = fixture.filter((row) => dbCandidate(row, viewer));
  const countPathCount = exactUnseenTrackerCount(dbRows, viewer, seen);

  assert.deepEqual(trackerItems(legacyRows.rows, viewer).map((item) => item.issue_id), [
    'CB-ALIAS', 'CB-MULTI', 'CB-SEEN-CHANGED', 'CB-SEEN-SAME',
  ]);
  assert.equal(dbRows.some((row) => row.issue_id === 'CB-PARTIAL'), true, 'wildcard DB predicate is a superset');
  assert.equal(legacyCount, 3);
  assert.equal(countPathCount, legacyCount);
});

test('seen map is capped at the newest 200 IDs and reopening an old item refreshes its recency', () => {
  const many = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`CB-${i}`, String(i)]));
  const capped = capSeenMap(many);
  assert.equal(Object.keys(capped).length, 200);
  assert.equal(Object.hasOwn(capped, 'CB-0'), false);
  assert.equal(Object.hasOwn(capped, 'CB-204'), true);
  const refreshed = withSeen(capped, 'CB-10', 'updated');
  assert.equal(Object.keys(refreshed).length, 200);
  assert.equal(Object.keys(refreshed).at(-1), 'CB-10');
  assert.equal(refreshed['CB-10'], 'updated');
  const nextIssue = withSeen(capped, 'CB-new', 'fresh');
  assert.equal(Object.keys(nextIssue).length, 200);
  assert.equal(Object.hasOwn(nextIssue, 'CB-5'), false);
  assert.equal(Object.hasOwn(nextIssue, 'CB-new'), true);
  assert.equal(Object.keys(parseSeenMap(JSON.stringify(many))).length, 200);
});

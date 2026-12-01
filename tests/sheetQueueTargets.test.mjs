import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueueIrWrite, enqueueRouteWrite, enqueueHubWrite } from '../lib/sheetQueue.mjs';

// Minimal fake: records the sync_log insert.
function fakeSb() {
  const inserts = [];
  return {
    inserts,
    from() { return { insert: (row) => { inserts.push(row); return Promise.resolve({ error: null }); } }; },
  };
}

test('each target gets its own payload.target and sheet id', async () => {
  const sb = fakeSb();
  const esc = { issue_id: 'CB-9', zone: 'OSD' };
  assert.deepEqual(await enqueueHubWrite(sb, esc, 'HUB'), { queued: true });
  assert.deepEqual(await enqueueIrWrite(sb, esc, 'IR'), { queued: true });
  assert.deepEqual(await enqueueRouteWrite(sb, esc, 'central_sort', 'CS'), { queued: true });
  assert.deepEqual(await enqueueRouteWrite(sb, esc, 'tnl', 'TNL'), { queued: true });
  assert.deepEqual(sb.inserts.map((r) => [r.payload.target, r.spreadsheet_id, r.status]), [
    ['hub', 'HUB', 'queued'], ['ir', 'IR', 'queued'], ['central_sort', 'CS', 'queued'], ['tnl', 'TNL', 'queued'],
  ]);
});

test('a target with no sheet id is recorded as failed, not queued', async () => {
  const sb = fakeSb();
  const r = await enqueueIrWrite(sb, { issue_id: 'CB-9', zone: 'OSD' }, undefined);
  assert.equal(r.queued, false);
  assert.match(r.error, /No sheet for ir/);
  assert.equal(sb.inserts[0].status, 'failed');
});

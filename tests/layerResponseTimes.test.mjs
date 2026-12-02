import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LAYER_RESPONSE_TIME_FIELDS, layerTimeFieldForResponse } from '../lib/layerResponseTimes.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('layer response fields map to AK:AM in order', () => {
  assert.deepEqual(LAYER_RESPONSE_TIME_FIELDS.map(({ response, time, col, idx }) => [response, time, col, idx]), [
    ['layer1_response', 'layer1_response_time', 'AK', 36],
    ['layer2_response', 'layer2_response_time', 'AL', 37],
    ['layer3_response', 'layer3_response_time', 'AM', 38],
  ]);
  assert.equal(layerTimeFieldForResponse('layer2_response'), 'layer2_response_time');
  assert.equal(layerTimeFieldForResponse('remarks'), null);
});

test('migration adds operational timestamp columns and an insert/update trigger', () => {
  const sql = read('supabase/migrations/035_layer_response_times.sql');
  for (const field of ['layer1_response_time', 'layer2_response_time', 'layer3_response_time']) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${field} timestamptz`));
  }
  assert.match(sql, /BEFORE INSERT OR UPDATE ON public\.escalations/);
  assert.match(sql, /COALESCE\(OLD\.layer1_response_time, NOW\(\)\)/);
  assert.match(sql, /COALESCE\(OLD\.layer2_response_time, NOW\(\)\)/);
  assert.match(sql, /COALESCE\(OLD\.layer3_response_time, NOW\(\)\)/);
  assert.match(sql, /ORDER BY a\.created_at ASC LIMIT 1/);
});

test('OSD sheet webhook refreshes the timestamp cell after a layer response edit', () => {
  const route = read('app/api/webhook/sheet/route.js');
  assert.match(route, /data\.zone === 'OSD' && LAYER_FIELDS\.includes\(field\) \? \[`\$\{field\}_time`\] : \[\]/);
  assert.match(route, /pushFields\(data, refreshFields, route, \{ timeoutMs: BACKGROUND_API_TIMEOUT_MS \}\)/);
});

test('division webhook sends changed responses to OSD before writing DB timestamps back to the division', () => {
  const route = read('app/api/webhook/division-sheet/route.js');
  assert.match(route, /pushFields\(res\.updated, osdFields, null, \{ timeoutMs: BACKGROUND_API_TIMEOUT_MS \}\)/);
  assert.match(route, /applyWrites\(sheetRow,/);
  assert.ok(route.indexOf('pushFields(res.updated') < route.indexOf('applyWrites(sheetRow'));
});

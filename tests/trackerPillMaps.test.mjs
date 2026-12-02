import test from 'node:test';
import assert from 'node:assert/strict';
import { PRI_NAME, PRI_CLASS, SLA_PILL, STAT_PILL } from '../lib/trackerPillMaps.mjs';

test('priority, SLA, and status pill maps stay aligned with the demo and tracker UI', () => {
  assert.deepEqual(PRI_NAME, { P1: 'Urgent', P2: 'Critical', P3: 'Regular', P4: 'Regular' });
  assert.deepEqual(PRI_CLASS, { P1: 'p-urg', P2: 'p-crit', P3: 'p-reg', P4: 'p-res' });
  assert.deepEqual(SLA_PILL, { ok: ['OK', 'p-ok'], risk: ['AT RISK', 'p-risk'], br: ['BREACHED', 'p-br'] });
  assert.deepEqual(STAT_PILL, { Open: 'p-open', Reopened: 'p-re', Resolved: 'p-res', Closed: 'p-res' });
});

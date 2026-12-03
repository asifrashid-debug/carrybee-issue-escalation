import test from 'node:test';
import assert from 'node:assert/strict';
import { PRI_NAME, PRI_CLASS, SLA_PILL, STAT_PILL } from '../lib/trackerPillMaps.mjs';

test('priority, SLA, and status pill maps stay aligned with the demo and tracker UI', () => {
  assert.deepEqual(PRI_NAME, { P1: 'Critical', P2: 'Urgent', P3: 'Regular', P4: 'Regular' });
  assert.deepEqual(PRI_CLASS, { P1: 'p-crit', P2: 'p-urg', P3: 'p-reg', P4: 'p-reg' });
  assert.deepEqual(SLA_PILL, { ok: ['OK', 'p-ok'], risk: ['AT RISK', 'p-risk'], br: ['BREACHED', 'p-br'] });
  assert.deepEqual(STAT_PILL, { Open: 'p-open', Reopened: 'p-re', Resolved: 'p-res', Closed: 'p-res' });
});

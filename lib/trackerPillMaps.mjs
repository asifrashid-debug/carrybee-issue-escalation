// Shared status/priority maps for the issue tracker, drawer, and demo components.
export const PRI_NAME = { P1: 'Urgent', P2: 'Critical', P3: 'Regular', P4: 'Regular' };
export const PRI_CLASS = { P1: 'p-urg', P2: 'p-crit', P3: 'p-reg', P4: 'p-res' };
export const SLA_PILL = { ok: ['OK', 'p-ok'], risk: ['AT RISK', 'p-risk'], br: ['BREACHED', 'p-br'] };
export const STAT_PILL = { Open: 'p-open', Reopened: 'p-re', Resolved: 'p-res', Closed: 'p-res' };

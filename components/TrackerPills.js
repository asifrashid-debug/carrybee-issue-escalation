// Small, chart-free status and priority pills shared by the issue drawer.
// Kept separate from demo.js so loading/opening the drawer does not pull in chart renderers.
const PRI_NAME = { P1: 'Critical', P2: 'Urgent', P3: 'Regular', P4: 'Regular' };
const PRI_CLASS = { P1: 'p-crit', P2: 'p-urg', P3: 'p-reg', P4: 'p-reg' };
const SLA_PILL = { ok: ['OK', 'p-ok'], risk: ['AT RISK', 'p-risk'], br: ['BREACHED', 'p-br'] };
const STAT_PILL = { Open: 'p-open', Reopened: 'p-re', Resolved: 'p-res', Closed: 'p-res' };

export function PriPill({ p }) {
  if (!p) return <span className="pillc p-reg">—</span>;
  return <span className={`pillc ${PRI_CLASS[p] || 'p-reg'}`}>{p} · {PRI_NAME[p] || ''}</span>;
}

export function SlaPill({ state }) {
  const [label, cls] = SLA_PILL[state] || SLA_PILL.ok;
  return <span className={`pillc ${cls}`}>{label}</span>;
}

export function StatusPill({ s }) {
  return <span className={`pillc ${STAT_PILL[s] || 'p-reg'}`}>{s || '—'}</span>;
}

export function Zc({ z }) {
  return <span className="zc">{z || '—'}</span>;
}

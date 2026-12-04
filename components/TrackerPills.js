// Small, chart-free status and priority pills shared by the issue drawer.
// Kept separate from demo.js so loading/opening the drawer does not pull in chart renderers.
import { PRI_NAME, PRI_CLASS, SLA_PILL, STAT_PILL } from '../lib/trackerPillMaps.mjs';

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

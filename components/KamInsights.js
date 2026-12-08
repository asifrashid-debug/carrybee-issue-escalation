'use client';

import { useEffect, useState } from 'react';
import { Panel, CountBar } from './analytics/AnalyticsKit';
import { fmtN, fmtPct } from './cw/format';

const NOT_SET = 'Not set';

// Response time against target. The bar is time used as a share of the target, capped at 100%.
function Meter({ label, value, unit, target, sub }) {
  const known = value != null;
  const over = known && value > target;
  const width = known ? Math.min(100, Math.max(3, (value / target) * 100)) : 0;
  return (
    <div className={`rt-meter${over ? ' over' : ''}`}>
      <div className="rt-top">
        <span>{label}</span>
        <b>{known ? `${value} ${unit}` : '—'}<small> / {target} {unit} target</small></b>
      </div>
      <div className="rt-bar" aria-hidden="true"><i style={{ width: `${width}%` }} /></div>
      {sub && <small className="rt-sub">{sub}</small>}
    </div>
  );
}

// "50 picked · 33.3% on time · 10 overdue now". On time counts overdue ones as missed (met ÷ met + late + overdue).
const outcome = (rule, verb) => {
  if (!rule) return '';
  const done = (rule.met || 0) + (rule.late || 0);
  const parts = [`${fmtN(done)} ${verb}`];
  if (rule.decided) parts.push(`${fmtPct(rule.onTimePct)} on time`);
  if (rule.overdue) parts.push(`${fmtN(rule.overdue)} overdue now`);
  return parts.join(' · ');
};

// Two side panels for the OPS-KAM page: how fast KAMs respond, and what Ops raises most.
// Last 30 days for the selected source tab, with the same visibility as the list.
export default function KamInsights({ source }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch(`/api/kam/analytics?source=${encodeURIComponent(source)}&range=30d`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (live) setData(d); })
      .catch(() => { if (live) { setData(null); setFailed(true); } });
    return () => { live = false; };
  }, [source]);

  // A role without OPS-KAM Analytics, or a failed load, shows nothing rather than an error over the list.
  if (failed || !data) return null;

  const cats = (data.categories || []).filter((c) => c.label !== NOT_SET).slice(0, 5);
  const top = cats[0]?.total || 0;
  const subs = (data.sub_categories || []).filter((c) => c.label !== NOT_SET).slice(0, 6);
  const pick = data.rules?.pick;
  const close = data.rules?.resolve;

  return (
    <div className="kam-insights">
      <Panel title="KAM response time" subtitle={`Median, last 30 days · ${fmtN(data.total)} issues`} icon="pick" tone="green">
        <Meter label="Time to pick" value={data.median_pick_minutes} unit="min" target={data.pick_window_min} sub={outcome(pick, 'picked')} />
        <Meter label="Time to close" value={data.median_close_hours} unit="h" target={data.resolve_window_h} sub={outcome(close, 'closed')} />
      </Panel>
      <Panel title="What Ops raises" subtitle="Top categories, last 30 days" icon="category" tone="violet">
        {cats.length === 0 ? <div className="empty">No issues in this period</div> : (
          <ul className="raise-list">
            {cats.map((c) => (
              <li key={c.label}>
                <span className="raise-lab" title={c.label}>{c.label}</span>
                <CountBar value={c.total} total={top} color="#8B5CF6" />
                <b>{fmtN(c.total)}</b>
              </li>
            ))}
          </ul>
        )}
        {subs.length > 0 && (
          <div className="raise-subs" aria-label="Top sub-categories">
            {subs.map((s) => <span key={s.label} className="raise-chip">{s.label} <b>{fmtN(s.total)}</b></span>)}
          </div>
        )}
      </Panel>
    </div>
  );
}

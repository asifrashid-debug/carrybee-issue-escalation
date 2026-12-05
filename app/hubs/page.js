'use client';

import DateRangeFilter from '../../components/cw/DateRangeFilter';
import { useDateRange } from '../../components/cw/useDateRange';
import { rangeLabel } from '../../lib/dateRange';
import { useMemo, useState } from 'react';
import { useAnalytics } from '../../components/useAnalytics';
import { bars, hbars } from '../../components/cw/chartlib';
import Fit from '../../components/cw/Fit';
import { fmtN, fmtH } from '../../components/cw/format';
import { formatDhaka } from '../../lib/time';
import { AnalyticsKpis, Panel, Rate } from '../../components/analytics/AnalyticsKit';

const Html = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;
const ZONES = ['ISD', 'OSD', 'CTG'];
const weighted = (rows, key) => {
  const decided = rows.reduce((n, h) => n + (h.rules?.[key]?.decided || 0), 0);
  const met = rows.reduce((n, h) => n + (h.rules?.[key]?.met || 0), 0);
  return { decided, met, pct: decided ? Math.round((met / decided) * 1000) / 10 : null };
};

export default function HubPerformance() {
  const { data, error, loading, reload } = useAnalytics();
  const { range } = useDateRange();
  const [zone, setZone] = useState('All Zones');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState({ key: 'breaches', desc: true });

  const hubs = useMemo(() => data?.hubs || [], [data]);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = hubs.filter((h) => (zone === 'All Zones' || h.zone === zone) && (!term || h.hub.toLowerCase().includes(term)));
    const dir = sort.desc ? -1 : 1;
    return [...list].sort((a, b) => {
      const x = a[sort.key], y = b[sort.key];
      if (x == null && y == null) return a.hub.localeCompare(b.hub);
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || a.hub.localeCompare(b.hub);
    });
  }, [hubs, zone, q, sort]);

  if (!data) {
    return <div><div className="ph"><div><div className="kicker">{`HUB performance · ${rangeLabel(range)}`}</div><h1>Hub performance</h1><p className="sub">Rule-based hub scorecards</p></div><DateRangeFilter /></div>{error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}</div>;
  }

  const comment = weighted(hubs, 'firstComment');
  const clean = hubs.filter((h) => h.breaches === 0).length;
  const totalBreaches = hubs.reduce((a, h) => a + h.breaches, 0);
  const openTotal = hubs.reduce((a, h) => a + h.open, 0);
  const topHubs = hubs.filter((h) => (h.rules?.firstComment?.decided || 0) >= 3).sort((a, b) => b.rules.firstComment.onTimePct - a.rules.firstComment.onTimePct || b.total - a.total || a.hub.localeCompare(b.hub)).slice(0, 5);
  const attention = [...hubs].filter((h) => h.breaches > 0).sort((a, b) => b.breaches - a.breaches || (a.rules?.firstComment?.onTimePct ?? 101) - (b.rules?.firstComment?.onTimePct ?? 101) || a.hub.localeCompare(b.hub));
  const hubsByVol = [...hubs].sort((a, b) => b.total - a.total || a.hub.localeCompare(b.hub));
  const hubsMed = hubsByVol.filter((h) => h.medianResponseHours != null).slice(0, 6);
  const hubsVol = hubsByVol.slice(0, 8);
  const th = (key, label) => <th className="sort" style={{ cursor: 'pointer' }} onClick={() => setSort((s) => s.key === key ? { key, desc: !s.desc } : { key, desc: true })} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>{label}{sort.key === key ? (sort.desc ? ' ↓' : ' ↑') : ''}</th>;

  return (
    <div>
      <div className="ph">
        <div><div className="kicker">{`HUB performance · ${rangeLabel(range)}`}</div><h1>Hub performance</h1><p className="sub">{`${fmtN(data.hubCount.withIssues)} hubs with issues, of ${fmtN(data.hubCount.active)} active · same visibility as the Tracker`}</p></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="seg" role="group" aria-label="Zone">{['All Zones', ...ZONES].map((z) => <button key={z} type="button" className={zone === z ? 'on' : ''} aria-pressed={zone === z} onClick={() => setZone(z)}>{z}</button>)}</div>
          <DateRangeFilter />
          <button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Refresh hub performance">{loading ? 'Refreshing…' : 'Refresh'}</button>
          <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generatedAt)}</span>
        </div>
      </div>
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}

      <AnalyticsKpis items={[
        { label: 'Hubs with issues', value: fmtN(hubs.length), sub: `of ${fmtN(data.hubCount.active)} active hubs`, icon: 'hub' },
        { label: 'First-comment on-time', value: comment.pct == null ? '—' : `${comment.pct}%`, sub: `${fmtN(comment.met)} met / ${fmtN(comment.decided)} decided · weighted across hubs`, icon: 'sla' },
        { label: 'Hubs with current breaches', value: fmtN(hubs.length - clean), sub: `${fmtN(totalBreaches)} overdue issues across hubs`, icon: 'breach', good: false },
        { label: 'Open backlog', value: fmtN(openTotal), sub: 'Open hub escalations', icon: 'pick' },
      ]} />

      <div className="grid g2 mt">
        <Panel title="Median first comment by hub" subtitle="Top 6 hubs by volume · target 2 hours">
          {hubsMed.length === 0 ? <div className="empty">No first comments yet</div> : <Fit render={(w) => bars({ w, h: 210, items: hubsMed.map((h) => ({ label: h.hub, value: h.medianResponseHours, color: h.medianResponseHours <= 2 ? '#0A7A56' : '#FF5470' })) })} />}
        </Panel>
        <Panel title="Volume by hub" subtitle="Issues raised · top 8 hubs">
          {hubsVol.length === 0 ? <div className="empty">No hub issues yet</div> : <Html html={hbars(hubsVol.map((h) => ({ label: h.hub, value: h.total })), '#111216')} />}
        </Panel>
      </div>

      <Panel className="mt" title="Hub scorecard" subtitle="Click a column to sort · rates show met / decided" bodyClassName="an-table-wrap">
        <div className="search" style={{ flex: '0 1 260px', minWidth: 0, height: 36, marginBottom: 10 }}><input placeholder="Find hub…" aria-label="Find hub" value={q} onChange={(e) => setQ(e.target.value)} style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }} /></div>
        <table>
          <thead><tr><th>Hub</th><th>Zone</th>{th('total', 'Issues')}{th('open', 'Open')}{th('resolved', 'Completed')}{th('breaches', 'Current breaches')}<th>First comment ≤ 2h</th><th>Resolution</th><th>Feedback</th><th>Median comment</th><th>P1 open</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={11}><div className="empty">No hubs match this filter.</div></td></tr>}
            {rows.map((h) => <tr key={h.hub}><td><b>{h.hub}</b><div className="muted small">{h.division || '—'} · {h.regionalLead || '—'}</div></td><td>{h.zone || '—'}</td><td className="mono">{fmtN(h.total)}</td><td className="mono">{fmtN(h.open)}</td><td className="mono">{fmtN(h.resolved)}</td><td className={h.breaches ? 'bad' : 'muted'}>{fmtN(h.breaches)}</td><td><Rate rule={h.rules.firstComment} /></td><td><Rate rule={h.rules.resolution} /></td><td><Rate rule={h.rules.feedback} /></td><td className="mono">{fmtH(h.medianResponseHours)}</td><td className={h.p1Open ? 'bad' : 'muted'}>{fmtN(h.p1Open)}</td></tr>)}
          </tbody>
        </table>
        <p className="note">No composite grade is used. Each rule keeps its own target and denominator; a hub with no decided rows shows “—” rather than a misleading score.</p>
      </Panel>

      <div className="grid g3 mt">
        {ZONES.map((z) => {
          const zh = hubs.filter((h) => h.zone === z);
          const zc = weighted(zh, 'firstComment');
          return <div key={z} className="card"><div className="card-h"><div><h2>{z} Zone</h2><small>{zh.length} hubs with issues</small></div></div><div style={{ fontSize: 26, fontWeight: 700 }}>{zc.pct == null ? '—' : `${zc.pct}%`}</div><div className="muted small">First comment · {fmtN(zc.met)}/{fmtN(zc.decided)} decided</div><div className="an-inline-metrics" style={{ marginTop: 10 }}><span className="pill p-res">{fmtN(zh.reduce((n, h) => n + h.open, 0))} open</span><span className="pill p-breach">{fmtN(zh.reduce((n, h) => n + h.breaches, 0))} current breaches</span></div></div>;
        })}
      </div>

      <div className="grid g2 mt">
        <Panel title="Top performing hubs" subtitle="Highest first-comment rate · minimum 3 decided issues">
          {topHubs.length === 0 ? <div className="empty">No hub has at least 3 decided first-comment rows.</div> : topHubs.map((h, i) => <div key={h.hub} className="step" style={{ alignItems: 'center' }}><span className="pill p-ok">#{i + 1}</span><div style={{ flex: 1, minWidth: 0 }}><b>{h.hub}</b><div className="muted small">{h.zone || '—'} · {fmtN(h.total)} issues · median {fmtH(h.medianResponseHours)}</div></div><Rate rule={h.rules.firstComment} /></div>)}
        </Panel>
        <Panel title="Attention required" subtitle="Hubs with current rule breaches">
          {attention.length === 0 ? <div className="muted"><b>All clear.</b> No hub has a current breach.</div> : attention.map((h) => <div key={h.hub} className="step" style={{ alignItems: 'center' }}><span className="flag" aria-hidden="true" /><div style={{ flex: 1, minWidth: 0 }}><b>{h.hub}</b><div className="muted small">{fmtN(h.breaches)} current breaches · {fmtN(h.open)} open</div></div><Rate rule={h.rules.firstComment} /></div>)}
        </Panel>
      </div>
    </div>
  );
}

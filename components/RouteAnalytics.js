'use client';

import DateRangeFilter from './cw/DateRangeFilter';
import { fmtN, fmtPct } from './cw/format';
import { useRangeAnalytics } from './cw/useRangeAnalytics';
import { rangeLabel, rangePhrase } from '../lib/dateRange';
import { formatDhaka } from '../lib/time';
import { AnalyticsKpis, Panel, Rate, RuleScorecard, RuleBreakdown, TrendPanel, DistributionPanel, AttentionPanel, SimpleTable } from './analytics/AnalyticsKit';

const OPS_COLOR = { New: '#A3A1A8', Pending: '#A3A1A8', Picked: '#FFCC00', 'In Progress': '#FFB020', 'In progress': '#FFB020', 'On Hold': '#9B9B9B', Resolved: '#00C98D', Completed: '#00C98D', Unresolved: '#FF5470', 'Not set': '#CFCBBE' };
const VALIDATION_PALETTE = ['#37A9FF', '#A78BFA', '#00C98D', '#FFCC00', '#FF5470', '#FF8A3D', '#CFCBBE'];

export default function RouteAnalytics({ route, label }) {
  const { data, error, loading, range, reload } = useRangeAnalytics('/api/route-analytics', `route=${encodeURIComponent(route)}`);
  const toolbar = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
      <div><div className="kicker">{`${label} analytics · ${rangeLabel(range)}`}</div><h2 style={{ margin: 0 }}>{label} issues</h2></div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><DateRangeFilter /><button type="button" className="btn" onClick={reload} disabled={loading} aria-label={`Refresh ${label} analytics`}>{loading ? 'Refreshing…' : 'Refresh'}</button>{data && <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generated_at)}</span>}</div>
    </div>
  );

  if (!data) return <section aria-label={`${label} analytics`} className="trk-page">{toolbar}{error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}</section>;

  const labels = data.trend.labels.map((l) => l.split('-').reverse().join(' '));
  const valNotSet = data.validation.find((s) => s.label === 'Not set')?.value || 0;
  const valColor = (s, i) => s.label === 'Not set' ? OPS_COLOR['Not set'] : VALIDATION_PALETTE[i % VALIDATION_PALETTE.length];
  const valColors = Object.fromEntries(data.validation.map((s, i) => [s.label, valColor(s, i)]));
  const onSheetPct = data.total ? Math.round(((data.total - data.not_on_sheet) / data.total) * 1000) / 10 : null;

  return (
    <section aria-label={`${label} analytics`} className="trk-page">
      {toolbar}
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}
      <div style={{ opacity: loading ? 0.6 : 1 }}>
        <AnalyticsKpis items={[
          { label: `${label} issues`, value: fmtN(data.total), sub: `${fmtN(data.open)} open · ${fmtN(data.closed)} completed`, icon: 'truck' },
          { label: 'Open backlog', value: fmtN(data.open), sub: `${fmtN(data.rules.resolution.pending)} still inside the resolution target`, icon: 'escalation' },
          { label: 'Current SLA overdue', value: fmtN(data.rules.resolution.overdue), sub: 'Open past the category resolution target', icon: 'breach', good: false },
          { label: `Not on the ${label} sheet`, value: fmtN(data.not_on_sheet), sub: `${fmtPct(onSheetPct)} sheet-row coverage`, icon: 'sync' },
        ]} />

        <div className="mt"><RuleScorecard rules={data.rules} ruleKeys={['firstComment', 'businessPick', 'resolution', 'feedback', 'cmPick']} title={`${label} rule performance`} subtitle="The same Tracker rules as the main Reporting Analytics, applied only to issues routed to this team." /></div>

        <div className="mt"><TrendPanel title={`${label} raised and completed per day`} subtitle={`Events by Dhaka day · ${rangePhrase(range)}`} labels={labels} series={[
          { label: 'Raised', data: data.trend.values, color: '#2F6FDB', fillOpacity: 0.12 },
          { label: 'Completed', data: data.trend.resolved, color: '#00C98D', fillOpacity: 0.12 },
        ]} /></div>

        <div className="grid g2 mt"><RuleBreakdown rule={data.rules.resolution} title="Resolution target" subtitle="Category SLA days from raised; 3 days when unset" /><Panel title="Response-sheet coverage" subtitle={`Issues with a ${label} sheet row`}><div style={{ fontSize: 34, fontWeight: 750 }}>{fmtPct(onSheetPct)}</div><div className="muted small">{fmtN(data.total - data.not_on_sheet)} of {fmtN(data.total)} issues</div><div style={{ height: 8, borderRadius: 99, background: 'var(--track)', overflow: 'hidden', marginTop: 12 }}><i style={{ display: 'block', height: '100%', width: `${onSheetPct ?? 0}%`, background: '#37A9FF' }} /></div><p className="note">Not on the sheet yet: {fmtN(data.not_on_sheet)}. This is sync coverage, not an SLA breach.</p></Panel></div>

        <div className="grid g2 mt"><DistributionPanel title="Ops status" subtitle={`Synced from the Ops ${label} tracker`} rows={data.ops_status} total={data.total} colors={OPS_COLOR} /><DistributionPanel title="Validation" subtitle={`${fmtN(valNotSet)} not set`} rows={data.validation} total={data.total} colors={valColors} /></div>

        <div className="mt"><SimpleTable title="By zone" subtitle="Issue volume and Tracker-rule outcomes" columns={[
          { key: 'label', label: 'Zone', render: (z) => <b>{z.label}</b> }, { key: 'total', label: 'Issues', render: (z) => fmtN(z.total) }, { key: 'open', label: 'Open', render: (z) => fmtN(z.open) }, { key: 'closed', label: 'Completed', render: (z) => fmtN(z.closed) }, { key: 'breaches', label: 'Current breaches', render: (z) => <span className={z.breaches ? 'bad' : ''}>{fmtN(z.breaches)}</span> }, { key: 'comment', label: 'First comment', render: (z) => <Rate rule={z.rules.firstComment} /> }, { key: 'resolution', label: 'Resolution', render: (z) => <Rate rule={z.rules.resolution} /> }, { key: 'feedback', label: 'Feedback', render: (z) => <Rate rule={z.rules.feedback} /> },
        ]} rows={data.zones} /></div>

        <div className="grid g2 mt"><SimpleTable title="Top HUBs" subtitle="Top 10 by issue volume" columns={[
          { key: 'label', label: 'HUB', render: (h) => <b>{h.label}</b> }, { key: 'total', label: 'Issues', render: (h) => fmtN(h.total) }, { key: 'open', label: 'Open', render: (h) => fmtN(h.open) }, { key: 'breaches', label: 'Current breaches', render: (h) => fmtN(h.breaches) }, { key: 'resolution', label: 'Resolution', render: (h) => <Rate rule={h.rules.resolution} /> },
        ]} rows={data.hubs} /><SimpleTable title="Categories" subtitle="Top 8 by issue volume" columns={[
          { key: 'label', label: 'Category', render: (c) => <b>{c.label}</b> }, { key: 'total', label: 'Issues', render: (c) => fmtN(c.total) }, { key: 'open', label: 'Open', render: (c) => fmtN(c.open) }, { key: 'breaches', label: 'Current breaches', render: (c) => fmtN(c.breaches) }, { key: 'resolution', label: 'Resolution', render: (c) => <Rate rule={c.rules.resolution} /> },
        ]} rows={data.categories} /></div>

        <div className="mt"><AttentionPanel rows={data.attention.map((a) => ({ ...a, kind: a.reasons.join(' · '), nextAction: `Open the ${label} issue and take the due action` }))} total={data.attention.length} title={`${label} issues needing attention`} /></div>
        <p className="note">Resolution on-time uses the actual completion stamp where available. Closed rows without a usable completion time are reported as unknown and excluded from the rate.</p>
      </div>
    </section>
  );
}

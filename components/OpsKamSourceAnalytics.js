'use client';

import { useState } from 'react';
import DateRangeFilter from './cw/DateRangeFilter';
import { fmtN, fmtPct } from './cw/format';
import { useRangeAnalytics } from './cw/useRangeAnalytics';
import { rangeLabel, rangePhrase } from '../lib/dateRange';
import { formatDhaka } from '../lib/time';
import { OPS_SOURCE_TABS } from '../lib/opsIssues.mjs';
import { AnalyticsKpis, Panel, Rate, RuleScorecard, RuleBreakdown, TrendPanel, DistributionPanel, AttentionPanel, SimpleTable } from './analytics/AnalyticsKit';

const STATUS_COLOR = { Raised: '#FF5470', Picked: '#FFCC00', 'In Progress': '#FFB020', Resolved: '#00C98D', 'Not Resolved': '#9B9B9B', 'Not set': '#CFCBBE' };
const VALIDATION_PALETTE = ['#37A9FF', '#A78BFA', '#00C98D', '#FFCC00', '#FF5470', '#CFCBBE'];

export default function OpsKamSourceAnalytics() {
  const sources = OPS_SOURCE_TABS;
  const [source, setSource] = useState('all');
  const current = sources.find((s) => s.key === source);
  return (
    <div id="kam-analytics" className="trk-page">
      <div className="an-source-tabs" role="tablist" aria-label="Analytics source">
        {sources.map((s) => <button key={s.key} type="button" role="tab" aria-selected={source === s.key} className={`chip${source === s.key ? ' on' : ''}`} onClick={() => setSource(s.key)}>{s.label}</button>)}
      </div>
      <OpsKamSourceSection key={source} source={source} label={current.label.replace(' Issues', '')} />
    </div>
  );
}

function OpsKamSourceSection({ source, label }) {
  const { data, error, loading, range, reload } = useRangeAnalytics('/api/kam/analytics', `source=${encodeURIComponent(source)}`);
  const toolbar = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
      <div><div className="kicker">{`OPS-KAM ${label} analytics · ${rangeLabel(range)}`}</div><h2 style={{ margin: 0 }}>{label} issues</h2></div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><DateRangeFilter /><button type="button" className="btn" onClick={reload} disabled={loading} aria-label={`Refresh ${label} analytics`}>{loading ? 'Refreshing…' : 'Refresh'}</button>{data && <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generated_at)}</span>}</div>
    </div>
  );

  if (!data) return <section aria-label={`${label} analytics`}>{toolbar}{error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}</section>;

  const labels = data.trend.labels.map((l) => l.split('-').reverse().join(' '));
  const valColors = Object.fromEntries(data.validation.map((s, i) => [s.label, s.label === 'Not set' ? STATUS_COLOR['Not set'] : VALIDATION_PALETTE[i % VALIDATION_PALETTE.length]]));
  const feedbackPct = data.feedback_coverage_pct;
  return (
    <section aria-label={`${label} analytics`}>
      {toolbar}
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}
      <div style={{ opacity: loading ? 0.6 : 1 }}>
        <AnalyticsKpis items={[
          { label: `${label} issues`, value: fmtN(data.total), sub: `${fmtN(data.open)} open · ${fmtN(data.closed)} closed`, icon: 'truck' },
          { label: 'Raised, not picked', value: fmtN(data.status.find((s) => s.label === 'Raised')?.value || 0), sub: 'Validation and feedback are locked until Pick', icon: 'escalation' },
          { label: 'Current target overdue', value: fmtN(data.late), sub: `${fmtN(data.rules.pick.overdue)} pick · ${fmtN(data.rules.resolve.overdue)} close`, icon: 'breach', good: false },
          { label: 'Feedback coverage', value: fmtPct(feedbackPct), sub: `${fmtN(data.feedback_added)} of ${fmtN(data.feedback_eligible)} picked or later`, icon: 'feedback' },
        ]} />

        <div className="an-note mt"><b>Pick-first rule.</b> Raised issues are not counted as missing validation or feedback. Coverage uses only issues that have been picked or moved further. Pick and close rates use the same due-state rule as the OPS-KAM list.</div>

        <div className="mt"><RuleScorecard rules={data.rules} ruleKeys={['pick', 'resolve']} title="OPS-KAM SLA performance" subtitle={`Pick within ${data.pick_window_min} minutes; close within ${data.resolve_window_h} hours, both from raise.`} /></div>

        <div className="mt"><TrendPanel title="Raised and closed per day" subtitle={`Events by Dhaka day · ${rangePhrase(range)}`} labels={labels} series={[
          { label: 'Raised', data: data.trend.values, color: '#2F6FDB', fillOpacity: 0.12 },
          { label: 'Closed', data: data.trend.closed, color: '#00C98D', fillOpacity: 0.12 },
        ]} /></div>

        <div className="grid g2 mt"><RuleBreakdown rule={data.rules.pick} title="Pick SLA" subtitle={`Within ${data.pick_window_min} minutes of raise`} /><RuleBreakdown rule={data.rules.resolve} title="Close SLA" subtitle={`Within ${data.resolve_window_h} hours of raise`} /></div>

        <div className="grid g2 mt"><DistributionPanel title="Lifecycle status" subtitle="Ops-KAM issue status" rows={data.status} total={data.total} colors={STATUS_COLOR} /><DistributionPanel title="Validation" subtitle="Set by the named KAM after Pick" rows={data.validation} total={data.total} colors={valColors} /></div>

        <div className="grid g3 mt">
          <Panel title="Feedback coverage" subtitle="Picked or later issues only"><div style={{ fontSize: 32, fontWeight: 750 }}>{fmtPct(feedbackPct)}</div><div className="muted small">{fmtN(data.feedback_added)} added / {fmtN(data.feedback_eligible)} eligible</div><div className="an-inline-metrics" style={{ marginTop: 10 }}><span className="pill p-breach">{fmtN(data.feedback_missing_eligible)} missing</span><span className="pill p-res">{fmtN(data.total - data.feedback_eligible)} locked at Raised</span></div></Panel>
          <Panel title="Validation coverage" subtitle="Picked or later issues only"><div style={{ fontSize: 32, fontWeight: 750 }}>{fmtPct(data.validation_coverage_pct)}</div><div className="muted small">{fmtN(data.validation_eligible - data.validation_missing_eligible)} validated / {fmtN(data.validation_eligible)} eligible</div><div className="an-inline-metrics" style={{ marginTop: 10 }}><span className="pill p-wait">{fmtN(data.validation_missing_eligible)} missing</span></div></Panel>
          <Panel title="Median completed time" subtitle="Completed actions only"><div className="an-stat-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}><div className="an-stat"><span>Pick</span><b>{data.median_pick_minutes == null ? '—' : `${data.median_pick_minutes}m`}</b></div><div className="an-stat"><span>Close</span><b>{data.median_close_hours == null ? '—' : `${data.median_close_hours}h`}</b></div></div></Panel>
        </div>

        {source === 'all' && <div className="mt"><SimpleTable title="Source comparison" subtitle="Same rules across HUB, IR, Sort and TNL" columns={[
          { key: 'label', label: 'Source', render: (s) => <b>{s.label}</b> }, { key: 'total', label: 'Issues', render: (s) => fmtN(s.total) }, { key: 'open', label: 'Open', render: (s) => fmtN(s.open) }, { key: 'late', label: 'Overdue now', render: (s) => fmtN(s.late) }, { key: 'pick', label: 'Pick', render: (s) => <Rate rule={s.rules.pick} /> }, { key: 'resolve', label: 'Close', render: (s) => <Rate rule={s.rules.resolve} /> }, { key: 'feedback', label: 'Feedback added', render: (s) => `${fmtN(s.feedback_added)}/${fmtN(s.feedback_eligible)}` },
        ]} rows={data.source_groups} /></div>}

        <div className="mt"><SimpleTable title="By zone" subtitle="Volume, current overdue and SLA outcomes" columns={[
          { key: 'label', label: 'Zone', render: (z) => <b>{z.label}</b> }, { key: 'total', label: 'Issues', render: (z) => fmtN(z.total) }, { key: 'open', label: 'Open', render: (z) => fmtN(z.open) }, { key: 'late', label: 'Overdue now', render: (z) => <span className={z.late ? 'bad' : ''}>{fmtN(z.late)}</span> }, { key: 'pick', label: 'Pick', render: (z) => <Rate rule={z.rules.pick} /> }, { key: 'resolve', label: 'Close', render: (z) => <Rate rule={z.rules.resolve} /> }, { key: 'feedback', label: 'Feedback', render: (z) => `${fmtN(z.feedback_added)}/${fmtN(z.feedback_eligible)}` },
        ]} rows={data.zones} /></div>

        <div className="grid g2 mt"><SimpleTable title="Top HUBs" subtitle="Top 10 by issue volume" columns={[
          { key: 'label', label: 'HUB', render: (h) => <b>{h.label}</b> }, { key: 'total', label: 'Issues', render: (h) => fmtN(h.total) }, { key: 'open', label: 'Open', render: (h) => fmtN(h.open) }, { key: 'late', label: 'Overdue', render: (h) => fmtN(h.late) }, { key: 'pick', label: 'Pick', render: (h) => <Rate rule={h.rules.pick} /> }, { key: 'resolve', label: 'Close', render: (h) => <Rate rule={h.rules.resolve} /> },
        ]} rows={data.hubs} /><SimpleTable title="Categories" subtitle="Top 8 by issue volume" columns={[
          { key: 'label', label: 'Category', render: (c) => <b>{c.label}</b> }, { key: 'total', label: 'Issues', render: (c) => fmtN(c.total) }, { key: 'open', label: 'Open', render: (c) => fmtN(c.open) }, { key: 'late', label: 'Overdue', render: (c) => fmtN(c.late) }, { key: 'resolve', label: 'Close', render: (c) => <Rate rule={c.rules.resolve} /> },
        ]} rows={data.categories} /></div>

        <div className="mt"><SimpleTable title="By KAM" subtitle="Only KAM names visible to you" columns={[
          { key: 'label', label: 'KAM', render: (k) => <b>{k.label}</b> }, { key: 'total', label: 'Issues', render: (k) => fmtN(k.total) }, { key: 'open', label: 'Open', render: (k) => fmtN(k.open) }, { key: 'late', label: 'Overdue now', render: (k) => fmtN(k.late) }, { key: 'pick', label: 'Pick', render: (k) => <Rate rule={k.rules.pick} /> }, { key: 'resolve', label: 'Close', render: (k) => <Rate rule={k.rules.resolve} /> }, { key: 'feedback', label: 'Feedback coverage', render: (k) => <>{fmtPct(k.feedback_coverage_pct)} <span className="an-fraction">{fmtN(k.feedback_added)}/{fmtN(k.feedback_eligible)}</span></> },
        ]} rows={data.kams} /></div>

        <div className="mt"><AttentionPanel rows={data.attention.map((a) => ({ ...a, concern_hub: a.hub_name, kind: a.reasons.join(' · '), nextAction: 'Open the OPS-KAM issue and take the due lifecycle action' }))} total={data.attention.length} title="OPS-KAM issues needing attention" issueHref="/kam" /></div>
        {data.dataQuality?.missing_deadlines > 0 && <p className="note">{fmtN(data.dataQuality.missing_deadlines)} issues are missing a pick or close deadline and are excluded from the affected rate.</p>}
        <p className="note">Closed issues without a close timestamp are unknown, not “on time”. Raised issues remain lifecycle-manageable and can be picked even though Validation and KAM Feedback are locked.</p>
      </div>
    </section>
  );
}

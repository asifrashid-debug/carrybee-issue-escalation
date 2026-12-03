'use client';

import DateRangeFilter from './cw/DateRangeFilter';
import { hbars } from './cw/chartlib';
import { fmtN, fmtH } from './cw/format';
import { useRangeAnalytics } from './cw/useRangeAnalytics';
import { rangeLabel, rangePhrase } from '../lib/dateRange';
import { formatDhaka } from '../lib/time';
import { AnalyticsKpis, Panel, Rate, RuleScorecard, RuleBreakdown, TrendPanel, DistributionPanel, AttentionPanel, SimpleTable } from './analytics/AnalyticsKit';

const Html = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;
const STATUS_COLOR = { Open: '#A3A1A8', Picked: '#FFCC00', 'In Progress': '#FFB020', Resolved: '#00C98D' };
const KAM_COLOR = { Open: '#A3A1A8', 'Waiting for IR': '#37A9FF', 'Resolved by KAM': '#00C98D', 'Not set': '#CFCBBE' };

export default function IrAnalytics() {
  const { data, error, loading, range, reload } = useRangeAnalytics('/api/ir/analytics');
  const toolbar = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
      <div><div className="kicker">{`IR analytics · ${rangeLabel(range)}`}</div><h2 style={{ margin: 0 }}>IR issues</h2></div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><DateRangeFilter /><button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Refresh IR analytics">{loading ? 'Refreshing…' : 'Refresh'}</button>{data && <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generated_at)}</span>}</div>
    </div>
  );

  if (!data) return <section aria-label="IR analytics" className="trk-page">{toolbar}{error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}</section>;

  const labels = data.trend.labels.map((l) => l.split('-').reverse().join(' '));
  const statusVal = (label) => data.ir_status.find((s) => s.label === label)?.value || 0;
  return (
    <section aria-label="IR analytics" className="trk-page">
      {toolbar}
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}
      <div style={{ opacity: loading ? 0.6 : 1 }}>
        <AnalyticsKpis items={[
          { label: 'IR issues', value: fmtN(data.total), sub: `${fmtN(data.open)} open · ${fmtN(data.resolved)} resolved`, icon: 'ir' },
          { label: 'Open backlog', value: fmtN(data.open), sub: `${fmtN(statusVal('Open'))} not picked · ${fmtN(statusVal('Picked'))} picked`, icon: 'escalation' },
          { label: 'Current SLA overdue', value: fmtN(data.current_late), sub: 'Pick or resolve target is past due now', icon: 'breach', good: false },
          { label: 'Pick on-time', value: data.rules.pick.onTimePct == null ? '—' : `${data.rules.pick.onTimePct}%`, sub: `${data.rules.pick.onTimeFraction} decided · target ${data.pick_target_hours}h`, icon: 'sla' },
        ]} />

        <div className="mt"><RuleScorecard rules={data.rules} ruleKeys={['pick', 'resolve']} title="IR SLA performance" subtitle="Pick target comes from the IR rule; resolve uses the issue&apos;s category days and has no guessed default." /></div>

        <div className="mt"><TrendPanel title="IR raised and resolved per day" subtitle={`Events by Dhaka day · ${rangePhrase(range)}`} labels={labels} series={[
          { label: 'Raised', data: data.trend.values, color: '#2F6FDB', fillOpacity: 0.12 },
          { label: 'Resolved', data: data.trend.resolved, color: '#00C98D', fillOpacity: 0.12 },
        ]} /></div>

        <div className="grid g2 mt"><RuleBreakdown rule={data.rules.pick} title="IR pick SLA" subtitle={`Target ${data.pick_target_hours} hours from raised`} /><RuleBreakdown rule={data.rules.resolve} title="IR resolve SLA" subtitle="Category SLA days from raised" /></div>

        <div className="grid g2 mt"><DistributionPanel title="IR status" subtitle={`${fmtN(data.total)} issues`} rows={data.ir_status} total={data.total} colors={STATUS_COLOR} /><DistributionPanel title="KAM status" subtitle="Set by the KAM, their team lead or an admin" rows={data.kam_status} total={data.total} colors={KAM_COLOR} /></div>

        <div className="mt"><SimpleTable title="By IR team member" subtitle="Assigned workload and rule outcomes" columns={[
          { key: 'name', label: 'Member', render: (m) => <b>{m.name}</b> },
          { key: 'assigned', label: 'Assigned', render: (m) => fmtN(m.assigned) },
          { key: 'open', label: 'Open', render: (m) => fmtN(m.open) },
          { key: 'resolved', label: 'Resolved', render: (m) => fmtN(m.resolved) },
          { key: 'pick', label: 'Pick on-time', render: (m) => <Rate rule={m.rules.pick} /> },
          { key: 'resolve', label: 'Resolve on-time', render: (m) => <Rate rule={m.rules.resolve} /> },
          { key: 'late', label: 'Overdue now', render: (m) => <span className={m.currentLate ? 'bad' : ''}>{fmtN(m.currentLate)}</span> },
        ]} rows={data.members} emptyText="No members assigned yet" /></div>

        <div className="grid g2 mt">
          <SimpleTable title="By zone" subtitle="IR workload and SLA outcomes" columns={[
            { key: 'label', label: 'Zone', render: (z) => <b>{z.label}</b> }, { key: 'total', label: 'Issues', render: (z) => fmtN(z.total) }, { key: 'open', label: 'Open', render: (z) => fmtN(z.open) }, { key: 'pick', label: 'Pick', render: (z) => <Rate rule={z.rules.pick} /> }, { key: 'resolve', label: 'Resolve', render: (z) => <Rate rule={z.rules.resolve} /> }, { key: 'late', label: 'Overdue now', render: (z) => fmtN(z.late) },
          ]} rows={data.zones} />
          <SimpleTable title="Top HUBs" subtitle="Top 10 by IR issue volume" columns={[
            { key: 'label', label: 'HUB', render: (h) => <b>{h.label}</b> }, { key: 'total', label: 'Issues', render: (h) => fmtN(h.total) }, { key: 'pick', label: 'Pick', render: (h) => <Rate rule={h.rules.pick} /> }, { key: 'resolve', label: 'Resolve', render: (h) => <Rate rule={h.rules.resolve} /> }, { key: 'late', label: 'Overdue now', render: (h) => fmtN(h.late) },
          ]} rows={data.hubs} />
        </div>

        <div className="grid g2 mt">
          <Panel title="Categories" subtitle="Share of IR issues">{data.categories.length === 0 ? <div className="empty">No categories yet</div> : <Html html={hbars(data.categories.map((c) => ({ label: c.label, value: c.value, color: '#2F6FDB' })), '#2F6FDB')} />}</Panel>
          <Panel title="Timing summary" subtitle="Completed actions only"><div className="an-stat-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}><div className="an-stat"><span>Median pick</span><b>{fmtH(data.median_pick_hours)}</b></div><div className="an-stat"><span>Median resolve</span><b>{fmtH(data.median_resolve_hours)}</b></div><div className="an-stat"><span>Average pick</span><b>{fmtH(data.avg_pick_hours)}</b></div><div className="an-stat"><span>Average resolve</span><b>{fmtH(data.avg_resolve_hours)}</b></div></div></Panel>
        </div>

        <div className="mt"><AttentionPanel rows={data.attention.map((a) => ({ ...a, kind: a.reasons.join(' · '), nextAction: 'Open the IR issue and update the due SLA action' }))} total={data.current_late} title="IR issues needing attention" /></div>
        <p className="note">“Picked skipped” means the IR status moved on without a Picked stamp. It is reported as not applicable for pick compliance, matching the IR sheet&apos;s Pending SLA rather than being counted as a miss.</p>
      </div>
    </section>
  );
}

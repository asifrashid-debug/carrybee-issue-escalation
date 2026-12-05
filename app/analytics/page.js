'use client';

import DateRangeFilter from '../../components/cw/DateRangeFilter';
import { useDateRange } from '../../components/cw/useDateRange';
import { rangeLabel, rangePhrase } from '../../lib/dateRange';
import { useAnalytics } from '../../components/useAnalytics';
import { bars, hbars, donut } from '../../components/cw/chartlib';
import Fit from '../../components/cw/Fit';
import { fmtN, fmtH, fmtPct } from '../../components/cw/format';
import { formatDhaka } from '../../lib/time';
import DivisionHeatMap from '../../components/DivisionHeatMap';
import {
  AnalyticsKpis, Panel, Rate, RuleScorecard, TrendPanel, DistributionPanel,
  AttentionPanel, SimpleTable,
} from '../../components/analytics/AnalyticsKit';

const Html = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;
const ZONE_COLOR = { ISD: '#FFCC00', OSD: '#37A9FF', CTG: '#A78BFA' };
const STATUS_COLOR = { New: '#A3A1A8', Pending: '#A3A1A8', Picked: '#FFCC00', 'In Progress': '#FFB020', 'In progress': '#FFB020', 'On Hold': '#9B9B9B', Resolved: '#00E5A0', Completed: '#00E5A0', Unresolved: '#FF5470', Unspecified: '#CFCBBE' };
const FB_COLOR = { Resolved: '#00C98D', 'Not Resolved': '#FF5470', 'Improper Remarks': '#FFCC00', 'No feedback yet': '#A3A9B3' };

export default function Analytics() {
  const { data, error, loading, reload } = useAnalytics();
  const { range } = useDateRange();

  if (!data) {
    return (
      <div>
        <div className="ph"><div><div className="kicker">{`Analytics · ${rangeLabel(range)}`}</div><h1>Escalation analytics</h1><p className="sub">Rule-first reporting for the issues in your Tracker scope</p></div><DateRangeFilter /></div>
        {error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}
      </div>
    );
  }

  const k = data.kpi;
  const rules = data.rules;
  const labels = data.trend.map((d) => d.date.slice(5).split('-').reverse().join(' '));
  const busiest = [...data.zones].sort((a, b) => b.total - a.total)[0];
  const stages = [
    { label: 'Submitted', value: k.total, color: '#08090B' },
    { label: 'Business picked', value: k.picked, color: '#37A9FF' },
    { label: 'First comment', value: k.responded, color: '#A78BFA' },
    { label: 'Completed', value: k.resolved, color: '#00C98D' },
    { label: 'Closed', value: k.closed, color: '#7DD3FC' },
  ];
  const fbSegs = data.feedbackOutcomes.items.map((f) => ({ label: f.label, value: f.count, color: FB_COLOR[f.label] }));

  return (
    <div>
      <div className="ph">
        <div>
          <div className="kicker">{`Analytics · ${rangeLabel(range)}`}</div>
          <h1>Escalation analytics</h1>
          <p className="sub">{`Issues raised ${rangePhrase(range)} · same visibility as the Tracker${busiest?.total ? ` · busiest zone ${busiest.zone}` : ''}`}</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <DateRangeFilter />
          <button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Refresh analytics">{loading ? 'Refreshing…' : 'Refresh'}</button>
          <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generatedAt)}</span>
        </div>
      </div>

      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}
arena/b0af6070-carrybee-issue-escalation
      <div style={{ opacity: loading ? 0.6 : 1 }}>
        <AnalyticsKpis items={[
          { label: 'Issues in cohort', value: fmtN(k.total), sub: `${rangePhrase(range)} · Asia/Dhaka`, icon: 'escalation', spark: data.trend.map((d) => d.submitted) },
          { label: 'Open backlog', value: fmtN(k.open), sub: `${fmtN(k.unpicked)} awaiting business pick · ${fmtN(k.awaitingResponse)} awaiting first comment`, icon: 'parcel' },
          { label: 'Completed', value: fmtN(k.resolved), sub: `${fmtPct(k.resolvedPct)} of the cohort · Closed, Resolved or Ops Completed`, icon: 'resolved' },
          { label: 'Current SLA overdue', value: fmtN(k.breaches), sub: `${fmtN(k.commentBreaches)} comment · ${fmtN(k.resolutionBreaches)} resolution · ${fmtN(k.feedbackBreaches)} feedback`, icon: 'breach', good: false, spark: data.breachTrend?.daily },
        ]} />

        <div className="an-note mt"><b>How to read this page.</b> The date range selects issues by raise time. On-time rates use <b>met ÷ (met + late + overdue)</b>; pending, not-applicable and unknown rows are shown separately. “Overdue now” is the current action queue, while “Late” is a completed action that missed its target.</div>

        <div className="mt"><RuleScorecard rules={rules} ruleKeys={['firstComment', 'businessPick', 'resolution', 'feedback', 'cmPick']} /></div>

        <div className="mt"><TrendPanel title="Daily flow" subtitle={`Events by Dhaka day · ${rangePhrase(range)}`} labels={labels} series={[
          { label: 'Submitted', data: data.trend.map((d) => d.submitted), color: '#08090B', fillOpacity: 0.08 },
          { label: 'Picked', data: data.trend.map((d) => d.picked), color: '#37A9FF', fillOpacity: 0.1 },
          { label: 'First comment', data: data.trend.map((d) => d.responded), color: '#A78BFA', fillOpacity: 0.1 },
          { label: 'Completed', data: data.trend.map((d) => d.resolved), color: '#00C98D', fillOpacity: 0.12 },
        ]} /></div>

        <div className="grid g2 mt">
          <Panel title="Ageing of open cases" subtitle="Whole days since submission · open issues only">
            {k.open === 0 ? <div className="empty">No open cases</div> : <Fit render={(w) => bars({ w, h: 210, items: data.ageing.map((a, i) => ({ label: a.label, value: a.count, color: ['#00C98D', '#FFCC00', '#FF5470'][i] })) })} />}
          </Panel>
          <Panel title="Feedback outcomes" subtitle={`Share of Closed issues · ${fmtN(data.feedbackOutcomes.closed)} closed`}>
            {data.feedbackOutcomes.closed === 0 ? <div className="empty">No closed cases yet</div> : (
              <div className="an-distribution">
                <Html html={donut({ segments: fbSegs, center: fmtPct(data.feedbackOutcomes.items.find((f) => f.label === 'Resolved')?.pct), sub: 'resolved', size: 156, stroke: 19 })} />
                <div className="stack" style={{ gap: 9, flex: '1 1 190px', minWidth: 0 }}>
                  {data.feedbackOutcomes.items.map((f) => <div key={f.label} className="an-legend-row"><i style={{ background: FB_COLOR[f.label] }} /><span>{f.label}</span><b>{fmtN(f.count)}</b><span className="muted">{fmtPct(f.pct)}</span></div>)}
                </div>
=======

      <Html html={kpiStrip([
        { label: 'SLA compliance', value: fmtPct(k.responseSlaPct), sub: 'First comment within 2h · target 90%', icon: 'sla' },
        { label: 'Open backlog', value: fmtN(k.open), sub: `${fmtN(k.unpicked)} unpicked · ${fmtN(k.awaitingResponse)} awaiting reply`, icon: 'escalation' },
        { label: 'SLA breached', value: fmtN(k.breaches), sub: 'No comment past 2h or resolution past category SLA', icon: 'breach', good: false, spark: data.breachTrend?.daily?.length >= 2 ? data.breachTrend.daily : undefined },
        { label: 'Older than 2 days', value: fmtN(k.olderThan2d), sub: 'Open, needs escalation review', icon: 'followup' },
      ])} />

      {data.lifecycle && (
        <div className="mt">
          <Html html={kpiStrip([
            { label: 'Response rate (2h)', value: fmtPct(data.lifecycle.responseRatePct), sub: `Median first reply ${fmtH(data.lifecycle.medianResponseHours)}`, icon: 'sla' },
            { label: 'Pick rate (4h)', value: fmtPct(data.lifecycle.pickRatePct), sub: `Median pick ${fmtH(data.lifecycle.medianPickHours)}`, icon: 'escalation' },
            { label: 'Resolution rate', value: fmtPct(data.lifecycle.resolutionRatePct), sub: `Median resolve ${fmtH(data.lifecycle.medianResolutionHours)}`, icon: 'sla' },
            { label: 'Closing rate', value: fmtPct(data.lifecycle.closingRatePct), sub: `Median close ${fmtH(data.lifecycle.medianCloseHours)} · ${fmtN(data.lifecycle.resolvedNotClosed)} awaiting close`, icon: 'followup' },
            { label: 'Re-escalated', value: fmtN(data.lifecycle.reescalatedCount), sub: `${fmtPct(data.lifecycle.reescalatedPct)} of total issues`, icon: 'breach', good: false },
          ])} />
        </div>
      )}

      {data.kams?.length > 0 && (
        <div className="card mt">
          <div className="card-h">
            <div><h2>KAM performance</h2><small>Response, resolution, closing &amp; feedback completion by KAM · {fmtN(data.kams.length)} active</small></div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>KAM</th>
                  <th style={{ textAlign: 'right' }}>Total</th>
                  <th style={{ textAlign: 'right' }}>Open</th>
                  <th style={{ textAlign: 'right' }}>Response (2h)</th>
                  <th style={{ textAlign: 'right' }}>Median reply</th>
                  <th style={{ textAlign: 'right' }}>Resolution</th>
                  <th style={{ textAlign: 'right' }}>Closing</th>
                  <th style={{ textAlign: 'right' }}>Breaches</th>
                  <th style={{ textAlign: 'right' }}>Feedback</th>
                </tr>
              </thead>
              <tbody>
                {data.kams.slice(0, 15).map((kam) => (
                  <tr key={kam.email}>
                    <td><b>{kam.name}</b>{kam.teams.length > 0 && <div className="sub" style={{ fontSize: 11 }}>{kam.teams.join(', ')}</div>}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtN(kam.total)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtN(kam.open)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtPct(kam.responseRatePct)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtH(kam.medianResponseHours)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtPct(kam.resolutionRatePct)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtPct(kam.closingRatePct)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: kam.breaches > 0 ? '#FF5470' : undefined }}>{fmtN(kam.breaches)}</td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtPct(kam.feedbackRatePct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card mt">
        <div className="card-h">
          <div><h2>Daily volume</h2><small>{`Submitted and first responses, ${rangePhrase(range)} (Dhaka)`}</small></div>
          <Html html={legend([{ c: '#08090B', l: 'Submitted' }, { c: '#0A7A56', l: 'Responded' }])} />
        </div>
        <Fit render={(w) => wave({ w, labels, every: 1, label: 'Daily volume', bg: '#FFFFFF', h: 240, series: [
          { data: data.trend.map((d) => d.submitted), color: '#08090B', fillOpacity: 0.1 },
          { data: data.trend.map((d) => d.responded), color: '#0A7A56', fillOpacity: 0.18 },
        ] })} />
      </div>

      <div className="grid g2 mt">
        <div className="card">
          <div className="card-h"><div><h2>Ageing of open cases</h2><small>Whole days since submission · open issues</small></div></div>
          {k.open === 0 ? <div className="empty">No open cases</div> : (
            <Fit render={(w) => bars({ w, h: 210, items: data.ageing.map((a, i) => ({ label: a.label, value: a.count, color: ['#00E5A0', '#FFCC00', '#FF5470'][i] || '#A3A1A8' })) })} />
          )}
        </div>
        <div className="card">
          <div className="card-h"><div><h2>Feedback outcomes</h2><small>Share of closed cases · {fmtN(data.feedbackOutcomes.closed)} closed</small></div></div>
          {data.feedbackOutcomes.closed === 0 ? <div className="empty">No closed cases yet</div> : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 22, flexWrap: 'wrap' }}>
              <Html html={donut({ segments: fbSegs, center: fmtPct(data.feedbackOutcomes.items[0]?.pct ?? 0), sub: 'resolved', size: 160, stroke: 20 })} />
              <div className="stack" style={{ gap: 12, flex: '1 1 180px', minWidth: 0 }}>
                {data.feedbackOutcomes.items.map((f, i) => (
                  <div key={f.label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <i style={{ width: 9, height: 9, borderRadius: '50%', background: FB_COLOR[i], flex: '0 0 auto' }} />
                    <span>{f.label}</span>
                    <b style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>{fmtPct(f.pct)}</b>
                  </div>
                ))}
main
              </div>
            )}
          </Panel>
        </div>

        <div className="grid g2 mt">
          <Panel title="Lifecycle coverage" subtitle="Independent stage counts for the cohort; not a strict sequential funnel">
            <Html html={hbars(stages.map((s) => ({ label: s.label, value: s.value, color: s.color })), '#111216')} />
          </Panel>
          <Panel title="Categories" subtitle="Share of all issues in the cohort">
            {data.categories.length === 0 ? <div className="empty">No categories yet</div> : (
              <Html html={hbars(data.categories.map((c) => ({ label: c.label, value: c.count, color: '#37A9FF' })), '#37A9FF')} />
            )}
          </Panel>
        </div>

        {data.heatmap && <div className="mt"><DivisionHeatMap heatmap={data.heatmap} /></div>}

        <div className="mt"><SimpleTable
          title="Zone performance"
          subtitle="Every rate shows met / decided; current breaches are open overdue issues"
          columns={[
            { key: 'zone', label: 'Zone', render: (z) => <b><span aria-hidden="true" style={{ color: ZONE_COLOR[z.zone] }}>● </span>{z.zone}</b> },
            { key: 'total', label: 'Issues', render: (z) => fmtN(z.total) },
            { key: 'open', label: 'Open', render: (z) => fmtN(z.open) },
            { key: 'resolved', label: 'Completed', render: (z) => fmtN(z.resolved) },
            { key: 'breaches', label: 'Current breaches', render: (z) => <span className={z.breaches ? 'bad' : ''}>{fmtN(z.breaches)}</span> },
            { key: 'comment', label: 'First comment', render: (z) => <Rate rule={z.rules.firstComment} /> },
            { key: 'resolution', label: 'Resolution', render: (z) => <Rate rule={z.rules.resolution} /> },
            { key: 'feedback', label: 'Feedback', render: (z) => <Rate rule={z.rules.feedback} /> },
            { key: 'median', label: 'Median comment', render: (z) => fmtH(z.medianResponseHours) },
          ]}
          rows={data.zones}
        /></div>

        <div className="grid g2 mt">
          <DistributionPanel title="Ops status mix" subtitle="Current stored Ops status" rows={data.statuses} total={k.total} colors={STATUS_COLOR} />
          <Panel title="Channel split" subtitle="KAM vs MX issues in this cohort">
            {data.channels.length === 0 ? <div className="empty">No channels yet</div> : <Html html={hbars(data.channels.map((c) => ({ label: c.label === 'Unspecified' ? 'Unspecified channel' : `${c.label} channel`, value: c.count, color: '#37A9FF' })), '#37A9FF')} />}
          </Panel>
        </div>

        <div className="mt"><RuleScorecard rules={rules} ruleKeys={['followups.kam', 'followups.cm1', 'followups.cm2', 'followups.cm3']} title="Follow-up rules" subtitle="KAM follow-up is optional and not an SLA miss. CM follow-ups apply only to CM-assigned issues and chain after Business Pick." /></div>

        <div className="mt"><AttentionPanel rows={data.attention} total={data.attentionTotal} /></div>

        {data.dataQuality?.invalidRows > 0 && <p className="note">{fmtN(data.dataQuality.invalidRows)} rows were excluded because their raise time is invalid.</p>}
        <p className="note">Completion = issue Closed, Ops Resolved, Ops Completed, or a Completed At stamp. Business pick is automatic at raise for non-CM issues; CM-assigned issues use their recorded Business Pick time.</p>
      </div>
    </div>
  );
}

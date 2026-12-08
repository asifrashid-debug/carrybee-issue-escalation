'use client';

import { useState } from 'react';
import SendReportButton from '../../components/SendReportButton';
import DateRangeFilter from '../../components/cw/DateRangeFilter';
import { useDateRange } from '../../components/cw/useDateRange';
import { rangeLabel, rangePhrase } from '../../lib/dateRange';
import Link from 'next/link';
import { useAnalytics } from '../../components/useAnalytics';
import { hbars, donut } from '../../components/cw/chartlib';
import Fit from '../../components/cw/Fit';
import { fmtN, fmtPct, PRI_COLOR, priHTML } from '../../components/cw/format';
import { formatDhaka } from '../../lib/time';
import { teamActions, LAG_SCORE, IMPROVE_POINTS } from '../../lib/teamGuidance';
import { AnalyticsKpis, Panel, Rate, RuleScorecard, TrendPanel, AttentionPanel } from '../../components/analytics/AnalyticsKit';
import { SegmentChips, MetricCards, HubLeague, Leaderboard, SEGMENT_CHIPS } from '../../components/analytics/DashboardRevamp';
import Tile, { PageTitle } from '../../components/cw/Tile';

const Html = ({ html, className }) => <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
const SEGMENT_LABEL = Object.fromEntries(SEGMENT_CHIPS.map((s) => [s.key, s.label]));
const NOW_RULES = ['firstComment', 'businessPick', 'resolution', 'feedback', 'cmPick'];

// "Needs action now": current overdue count, split by Tracker rule. Bars are scaled to the largest rule.
// The link jumps to the Needs attention table further down this page.
function NowStrip({ rules = {}, total = 0 }) {
  const list = NOW_RULES.map((key) => rules[key]).filter((r) => r && r.total > 0);
  const max = Math.max(1, ...list.map((r) => r.overdue || 0));
  const ok = !total;
  return (
    <section className={`card now-strip${ok ? ' ok' : ''}`} aria-label="Needs action now">
      <div className="now-lead">
        <Tile icon={ok ? 'resolved' : 'sla'} tone={ok ? 'green' : 'red'} size="lg" />
        <div>
          <small>{ok ? 'All clear' : 'Needs action now'}</small>
          <b>{ok ? 'No issue is overdue' : `${fmtN(total)} issue${total === 1 ? ' is' : 's are'} overdue`}</b>
          <span>{ok ? 'Every open issue is inside its Tracker rules.' : 'An issue can be late on more than one rule'}</span>
        </div>
      </div>
      {list.length > 0 && (
        <div className="now-rules">
          {list.map((r) => (
            <div key={r.key || r.label} className="now-rule">
              <span title={r.label}>{r.label}</span>
              <b>{fmtN(r.overdue || 0)}</b>
              <div className="now-bar"><i style={{ width: `${Math.round(((r.overdue || 0) / max) * 100)}%` }} /></div>
            </div>
          ))}
        </div>
      )}
      {!ok && <a className="now-go" href="#attention">See overdue issues ↓</a>}
    </section>
  );
}

export default function Dashboard() {
  // Segment switcher: one param in front of every aggregate (KAM/MX by channel, CM by cm_assigned).
  const [segment, setSegment] = useState('all');
  const { data, error, loading, reload } = useAnalytics(null, segment);
  const { range } = useDateRange();

  if (!data) {
    return (
      <div id="dash">
        <div className="ph"><PageTitle icon="zone" tone="blue" kicker={`Dashboard · ${rangeLabel(range)}`} title="Operations overview" sub="KAM, MX and CM view · scoped to your access" /><DateRangeFilter /></div>
        {error ? <div className="card" role="alert"><b>Could not load data.</b> {error}</div> : <div className="card">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}
      </div>
    );
  }

  const k = data.kpi;
  const guide = teamActions(data.teams || []);
  const { actions, standing } = guide;
  const labels = data.trend.map((d) => d.date.slice(5).split('-').reverse().join(' '));
  const priSegs = data.priorities.map((p) => ({ label: p.label, value: p.open, color: PRI_COLOR[p.label] || '#A3A9B3' }));
  const healthRules = [data.rules.firstComment, data.rules.businessPick, data.rules.resolution, data.rules.feedback, data.rules.cmPick].filter((r) => r.total > 0);
  const segmentLabel = SEGMENT_LABEL[segment] || 'All';

  return (
    <div id="dash">
      <div className="ph">
        <PageTitle icon="zone" tone="blue" kicker={`Dashboard · ${rangeLabel(range)}`} title="Operations overview" sub={`${segmentLabel} view · ${rangePhrase(range)} · ${fmtN(data.meta.rows)} issues in your scope`} />
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <DateRangeFilter />
          <button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Refresh dashboard">{loading ? 'Refreshing…' : 'Refresh'}</button>
          <SendReportButton />
          <span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generatedAt)}</span>
        </div>
      </div>
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}

      <div style={{ opacity: loading ? 0.6 : 1 }}>
        <SegmentChips value={segment} onChange={setSegment} />

        <NowStrip rules={data.rules} total={k.breaches} />

        <AnalyticsKpis items={[
          { label: 'Issues in cohort', value: fmtN(k.total), sub: `${rangePhrase(range)} · Asia/Dhaka`, icon: 'escalation', spark: data.trend.map((d) => d.submitted) },
          { label: 'Open backlog', value: fmtN(k.open), sub: `${fmtN(k.unpicked)} awaiting pick · ${fmtN(k.awaitingResponse)} awaiting first comment`, icon: 'parcel' },
          { label: 'Current SLA overdue', value: fmtN(k.breaches), sub: `${fmtN(k.commentBreaches)} comment · ${fmtN(k.resolutionBreaches)} resolution · ${fmtN(k.feedbackBreaches)} feedback`, icon: 'breach', good: false, spark: data.breachTrend?.daily },
          { label: 'Completed', value: fmtN(k.resolved), sub: `${fmtPct(k.resolvedPct)} of the cohort`, icon: 'resolved' },
        ]} />

        <MetricCards data={data} />

        <HubLeague league={data.hubLeague} />

        <Leaderboard data={data} segment={segment} />

        <div className="mt"><RuleScorecard rules={data.rules} ruleKeys={['firstComment', 'businessPick', 'resolution', 'feedback', 'cmPick']} title="SLA health" /></div>

        <div className="mt"><TrendPanel title="Escalation flow" subtitle={`Submitted, picked, first comment and completed · ${rangePhrase(range)}`} labels={labels} series={[
          { label: 'Submitted', data: data.trend.map((d) => d.submitted), color: '#08090B', fillOpacity: 0.08 },
          { label: 'Picked', data: data.trend.map((d) => d.picked), color: '#37A9FF', fillOpacity: 0.1 },
          { label: 'First comment', data: data.trend.map((d) => d.responded), color: '#A78BFA', fillOpacity: 0.1 },
          { label: 'Completed', data: data.trend.map((d) => d.resolved), color: '#00C98D', fillOpacity: 0.12 },
        ]} /></div>

        <div className="grid g2 mt">
          <Panel title="Priority mix" subtitle="Open issues" icon="priority" tone="violet">
            <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
              <Html html={donut({ segments: priSegs, center: fmtN(k.open), sub: 'open', size: 140, stroke: 18 })} />
              <div className="stack" style={{ gap: 10, flex: '1 1 180px', minWidth: 0 }}>{data.priorities.map((p) => <div key={p.label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}><i style={{ width: 9, height: 9, borderRadius: '50%', background: PRI_COLOR[p.label] }} /><span>{p.label}</span><b style={{ marginLeft: 'auto' }}>{fmtN(p.total)}</b><span className="muted small">{fmtN(p.open)} open</span></div>)}</div>
            </div>
          </Panel>
          <Panel title="Top categories" subtitle="Highest volume drivers" icon="category" tone="amber">
            {data.categories.length === 0 ? <div className="muted">No categories yet</div> : <Html html={hbars(data.categories.map((c) => ({ label: c.label, value: c.count })), '#111216')} />}
          </Panel>
        </div>

        <Panel className="mt" icon="resolved" tone="green" title="Operational health" subtitle="Met / decided for each rule; no pending rows are scored">
          {healthRules.length === 0 ? <div className="empty">No issues in this period</div> : <div className="stack" style={{ gap: 14 }}>{healthRules.map((rule) => <div key={rule.key}><div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}><b>{rule.label}</b><Rate rule={rule} /></div><div style={{ height: 7, borderRadius: 99, background: 'var(--track)', overflow: 'hidden', marginTop: 6 }}><i style={{ display: 'block', height: '100%', width: `${rule.onTimePct ?? 0}%`, background: rule.overdue ? '#FF5470' : '#00C98D' }} /></div><div className="muted small" style={{ marginTop: 4 }}>{rule.target} · {fmtN(rule.overdue)} overdue now</div></div>)}</div>}
          <div className="grid g2" style={{ marginTop: 14, gap: 10 }}><div className="card" style={{ padding: 12 }}><div className="muted small">P1 open (Critical)</div><div style={{ font: '700 26px var(--font)' }}>{fmtN(k.p1Open)}</div></div><div className="card" style={{ padding: 12 }}><div className="muted small">P2 open (Urgent)</div><div style={{ font: '700 26px var(--font)' }}>{fmtN(k.p2Open)}</div></div></div>
        </Panel>

        <div className="mt"><AttentionPanel id="attention" rows={data.attention} total={data.attentionTotal} /></div>

        <Panel className="mt" icon="followup" tone="slate" title="What to do next" subtitle="Rule-based guidance for lagging and improving teams">
          <div className="grid g2" style={{ gap: 12 }}>
            <div><h3 className="bad">Lagging (guidance score below {LAG_SCORE})</h3>{standing.lagging.length === 0 ? <div className="muted small">No team is below {LAG_SCORE}.</div> : standing.lagging.map((r) => <div key={r.team} className="step"><div><b>{r.team} · score {r.score}</b><div className="small muted">Lead: {r.lead || '—'}. {r.reasons.join(' · ') || 'Below target.'}</div></div></div>)}</div>
            <div><h3 className="good">Improving (up {IMPROVE_POINTS}+ points week over week)</h3>{standing.improving.length === 0 ? <div className="muted small">No team has gained {IMPROVE_POINTS}+ points yet. Each week needs at least 3 issues to compare.</div> : standing.improving.map((r) => <div key={r.team} className="step"><div><b>{r.team} · {r.from} → {r.to} (+{r.delta})</b><div className="small muted">Lead: {r.lead || '—'}.</div></div></div>)}</div>
          </div>
          {actions.length === 0 ? <div className="muted" style={{ marginTop: 12 }}>Nothing needs action right now.</div> : <div style={{ marginTop: 12 }}>{actions.map((a, i) => <div key={i} className="step"><span className="pill p-reg">{i + 1}</span><div><b>{a.title}</b><div className="small muted">Owner: {a.owner}. Target: {a.target}</div><div className="small muted">How: {a.how}</div></div></div>)}</div>}
        </Panel>

        <Panel className="mt" icon="escalation" tone="blue" title="Latest escalations" subtitle="Last 10 submitted · Dhaka time" bodyClassName="an-table-wrap">
          {data.recent.length === 0 ? <div className="empty">No escalations yet.</div> : <table><thead><tr><th>Issue ID</th><th>Submitted</th><th>Zone</th><th>Hub</th><th>Category</th><th>Priority</th><th>Channel</th><th>Issue status</th><th>Ops status</th></tr></thead><tbody>{data.recent.map((r) => <tr key={r.issue_id}><td><Link href={`/?open=${encodeURIComponent(r.issue_id)}`} className="mono">{r.issue_id}</Link></td><td className="mono">{formatDhaka(r.submitted_at)}</td><td>{r.zone || '—'}</td><td>{r.concern_hub || '—'}</td><td>{r.issue_category || '—'}</td><td><Html html={priHTML(r.priority_scale)} /></td><td>{r.channel || '—'}</td><td>{r.issue_status || '—'}</td><td>{r.ops_status || r.ops_issue_status || '—'}{r.completed ? ' · completed' : ''}</td></tr>)}</tbody></table>}
        </Panel>
        <p className="note">Current SLA overdue includes first comment, business pick, resolution, KAM feedback, CM pick and due follow-ups. Historical late completions are shown in the rule scorecard, not in the current action count. Hub league needs {data.hubLeague?.minVolume ?? 5}+ issues with a response in the range.</p>
      </div>
    </div>
  );
}

'use client';

import DateRangeFilter from '../../components/cw/DateRangeFilter';
import { useDateRange } from '../../components/cw/useDateRange';
import { rangeLabel, rangePhrase } from '../../lib/dateRange';
import { useAnalytics } from '../../components/useAnalytics';
import { hbars } from '../../components/cw/chartlib';
import Fit from '../../components/cw/Fit';
import { fmtN, fmtH } from '../../components/cw/format';
import { formatDhaka } from '../../lib/time';
import { AnalyticsKpis, Panel, Rate, TrendPanel } from '../../components/analytics/AnalyticsKit';

const Html = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;
const PALETTE = ['#FFCC00', '#37A9FF', '#A78BFA', '#00E5A0', '#FF9F1C', '#FF5470', '#7DD3FC'];

export default function TeamPerformance() {
  const { data, error, loading, reload } = useAnalytics('teams');
  const { range } = useDateRange();

  if (!data) {
    return <div><div className="ph"><div><div className="kicker">{`Team performance · ${rangeLabel(range)}`}</div><h1>Team performance</h1><p className="sub">Team and member rule scorecards</p></div><DateRangeFilter /></div>{error ? <div className="box box-bad" role="alert"><b>Could not load data.</b> {error}</div> : <div className="empty">{loading ? 'Loading live data…' : 'Waiting for data'}</div>}</div>;
  }

  const teams = data.teams;
  const colorOf = (i) => PALETTE[i % PALETTE.length];
  const members = teams.reduce((a, t) => a + t.members, 0);
  const top = teams.reduce((best, t) => (!best || t.issues > best.issues ? t : best), null);
  const perMember = teams.filter((t) => t.issuesPerMember != null);
  const avgPerMember = perMember.length ? Math.round((perMember.reduce((a, t) => a + t.issuesPerMember, 0) / perMember.length) * 10) / 10 : null;
  const k = data.kpi;
  const teamsByIssues = [...teams].sort((a, b) => b.issues - a.issues || a.team.localeCompare(b.team));
  const weeks = data.weeks || [];
  const labels = data.trend.map((d) => d.date.slice(5).split('-').reverse().join(' '));
  const heat = (v) => ({ background: v ? `rgba(255,204,0,${Math.min(0.15 + v * 0.12, 0.85)})` : '#F1F0EB', color: v ? '#08090B' : '#6B6F78', borderRadius: 8, padding: '6px 0', textAlign: 'center', fontWeight: 600, fontVariantNumeric: 'tabular-nums' });

  return (
    <div>
      <div className="ph">
        <div><div className="kicker">{`Team performance · ${rangeLabel(range)}`}</div><h1>Team performance</h1><p className="sub">Issues raised by each team&apos;s members · same scope and rules as the Tracker</p></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><DateRangeFilter /><button type="button" className="btn" onClick={reload} disabled={loading} aria-label="Refresh team performance">{loading ? 'Refreshing…' : 'Refresh'}</button><span className="chip"><span className="live" aria-hidden="true" />Live · synced {formatDhaka(data.generatedAt)}</span></div>
      </div>
      {error && <div className="card" role="alert" style={{ marginBottom: 12 }}>Could not refresh: {error}</div>}

      <AnalyticsKpis items={[
        { label: 'Active teams', value: fmtN(teams.length), sub: `${fmtN(members)} team memberships`, icon: 'team' },
        { label: 'Issues in cohort', value: fmtN(k.total), sub: `${fmtN(k.open)} open · ${fmtN(k.resolved)} completed`, icon: 'escalation', spark: data.trend.map((d) => d.submitted) },
        { label: 'Current SLA overdue', value: fmtN(k.breaches), sub: `${fmtN(k.commentBreaches)} comment · ${fmtN(k.resolutionBreaches)} resolution · ${fmtN(k.feedbackBreaches)} feedback`, icon: 'breach', good: false },
        { label: 'Issues per member', value: avgPerMember ?? '—', sub: top ? `Largest cohort: ${top.team} (${fmtN(top.issues)})` : 'Average across teams', icon: 'team' },
      ]} />

      <div className="mt"><TrendPanel title="Responses and completions per day" subtitle={`Events by Dhaka day · ${rangePhrase(range)}`} labels={labels} series={[
        { label: 'Submitted', data: data.trend.map((d) => d.submitted), color: '#08090B', fillOpacity: 0.06 },
        { label: 'First comment', data: data.trend.map((d) => d.responded), color: '#00C98D', fillOpacity: 0.12 },
        { label: 'Completed', data: data.trend.map((d) => d.resolved), color: '#37A9FF', fillOpacity: 0.1 },
      ]} /></div>

      {teams.length > 0 && <div className="grid g2 mt"><Panel title="Issues raised by team" subtitle="All issues raised by each team&apos;s members"><Html html={hbars(teamsByIssues.map((t) => ({ label: t.team, value: t.issues })), '#111216')} /></Panel><Panel title="Current breaches by team" subtitle="Open issues past any Tracker rule"><Html html={hbars(teamsByIssues.map((t) => ({ label: t.team, value: t.breaches || 0, color: '#FF5470' })), '#FF5470')} /></Panel></div>}

      {teams.length > 0 && <div className="grid g3 mt">{teams.map((t, i) => {
        const c = colorOf(i);
        const ruleRows = [t.rules.firstComment, t.rules.businessPick, t.rules.resolution, t.rules.feedback, t.rules.cmPick].filter((r) => r.total > 0);
        return <div key={t.team} className="card"><div className="card-h" style={{ marginBottom: 6 }}><div><b style={{ fontSize: 15 }}><span style={{ color: c }}>●</span> {t.team}</b><div className="muted small">{fmtN(t.members)} member{t.members === 1 ? '' : 's'} · lead {t.lead || '—'}</div></div></div><div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 6 }}>{[['Total', t.issues], ['Open', t.open], ['Completed', t.resolved], ['P1 open', t.p1Open]].map(([l, v]) => <div key={l} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 7, fontSize: 10, color: 'var(--mut)', fontWeight: 700, letterSpacing: '.06em' }}>{l.toUpperCase()}<div style={{ fontSize: 17, color: 'var(--text)', letterSpacing: 0 }}>{fmtN(v)}</div></div>)}</div><div className="stack" style={{ gap: 9, marginTop: 13 }}>{ruleRows.map((rule) => <div key={rule.key}><div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span className="small">{rule.label}</span><Rate rule={rule} /></div><div style={{ height: 5, borderRadius: 99, background: 'var(--track)', overflow: 'hidden', marginTop: 4 }}><i style={{ display: 'block', height: '100%', width: `${rule.onTimePct ?? 0}%`, background: rule.overdue ? '#FF5470' : c }} /></div></div>)}</div><div className="an-inline-metrics" style={{ marginTop: 12 }}><span className="pill p-res">{fmtN(t.issuesPerMember ?? 0)} issues/member</span><span className="pill p-breach">{fmtN(t.breaches)} current breaches</span></div></div>;
      })}</div>}

      <Panel className="mt" title="Member performance" subtitle="Individual rule results for issues raised by each member" bodyClassName="an-table-wrap">
        {teams.length === 0 ? <div className="empty">No teams yet.</div> : teams.map((t, i) => <div key={t.team} style={{ marginTop: i ? 18 : 0 }}><div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}><b><span style={{ color: colorOf(i) }}>●</span> {t.team}</b><span className="muted small">lead {t.lead || '—'} · {fmtN(t.members)} member{t.members === 1 ? '' : 's'}</span></div>{(t.people || []).length === 0 ? <div className="empty">No members in this team.</div> : <table><thead><tr><th>Member</th><th>Role</th><th>Issues</th><th>Open</th><th>Completed</th><th>First comment</th><th>Resolution</th><th>Feedback</th><th>Current breaches</th><th>P1 open</th><th>Awaiting pick</th></tr></thead><tbody>{t.people.map((p) => <tr key={p.email}><td><b>{p.name}</b><div className="muted small">{p.email}</div></td><td>{String(p.role || '').replace(/_/g, ' ')}</td><td className="mono">{fmtN(p.issues)}</td><td className="mono">{fmtN(p.open)}</td><td className="mono">{fmtN(p.resolved)}</td><td><Rate rule={p.rules.firstComment} /></td><td><Rate rule={p.rules.resolution} /></td><td><Rate rule={p.rules.feedback} /></td><td className={`mono ${p.breaches ? 'bad' : ''}`}>{fmtN(p.breaches)}</td><td className={p.p1Open ? 'bad' : 'muted'}>{fmtN(p.p1Open)}</td><td className="mono">{fmtN(p.unpicked)}</td></tr>)}</tbody></table>}</div>)}
      </Panel>

      <Panel className="mt" title="Weekly submission matrix" subtitle="Team × ISO week volume (Dhaka time)" bodyClassName="an-table-wrap">
        <table><thead><tr><th>Team</th>{weeks.map((w) => <th key={w} style={{ textAlign: 'center' }}>{w}</th>)}</tr></thead><tbody>{teams.map((t) => <tr key={t.team}><td><b>{t.team}</b></td>{(t.weekly || weeks.map(() => 0)).map((v, i) => <td key={i}><div style={heat(v)}>{v || '—'}</div></td>)}</tr>)}{teams.length === 0 && <tr><td colSpan={weeks.length + 1}><div className="empty">No teams yet.</div></td></tr>}</tbody></table>
        {data.unmappedRaisers > 0 && <p className="note">{fmtN(data.unmappedRaisers)} issues were raised by people not mapped to a team.</p>}
      </Panel>
      <p className="note">Rates use met ÷ (met + late + overdue). A team or member with no decided rows shows “—”; pending work is not treated as compliant.</p>
    </div>
  );
}

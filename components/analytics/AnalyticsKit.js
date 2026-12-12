'use client';

import Fit from '../cw/Fit';
import Tile from '../cw/Tile';
import { wave, hbars, donut, legend, kpiStrip } from '../cw/chartlib';
import { fmtN, fmtPct } from '../cw/format';

const Html = ({ html }) => <div dangerouslySetInnerHTML={{ __html: html }} />;

export function AnalyticsKpis({ items }) {
  return <Html html={kpiStrip(items)} />;
}

// icon + tone (optional): gradient tile in the header, see components/cw/Tile.js.
export function Panel({ title, subtitle, action, children, className = '', bodyClassName = '', icon, tone, id }) {
  return (
    <section className={`card ${className}`} id={id}>
      <div className="card-h">
        <div className="ch-title">{icon && <Tile icon={icon} tone={tone} size="sm" />}<div><h2>{title}</h2>{subtitle && <small>{subtitle}</small>}</div></div>
        {action}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

export function Rate({ rule, showFraction = true }) {
  if (!rule) return <span className="muted">—</span>;
  return (
    <span className="an-rate">
      <b>{fmtPct(rule.onTimePct)}</b>
      {showFraction && <span className="an-fraction">{rule.onTimeFraction}</span>}
    </span>
  );
}

export function CountBar({ value, total, color = '#37A9FF' }) {
  const width = total ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;
  return <span className="an-countbar" aria-hidden="true"><i style={{ width: `${width}%`, background: color }} /></span>;
}

export function RuleScorecard({ rules, ruleKeys, title = 'Rule performance', subtitle = 'On-time = met ÷ (met + late + overdue). Pending and unknown are shown, not scored.', icon = 'sla', tone = 'green' }) {
  const list = ruleKeys.map((key) => key.split('.').reduce((v, k) => v?.[k], rules)).filter(Boolean);
  if (!list.length) return null;
  return (
    <Panel title={title} subtitle={subtitle} bodyClassName="an-table-wrap" icon={icon} tone={tone}>
      <table className="an-rule-table">
        <thead><tr><th>Rule</th><th>Target</th><th>Met</th><th>Late</th><th>Overdue now</th><th>Pending</th><th>Excluded / unknown</th><th>On-time</th></tr></thead>
        <tbody>
          {list.map((rule) => {
            const excluded = (rule.not_applicable || 0) + (rule.unknown || 0) + (rule.closed_without_comment || 0);
            return (
              <tr key={rule.key || rule.label}>
                <td><b>{rule.label}</b></td>
                <td className="muted">{rule.target}</td>
                <td className="mono good">{fmtN(rule.met)}</td>
                <td className="mono">{fmtN(rule.late)}</td>
                <td className={`mono ${rule.overdue ? 'bad' : ''}`}>{fmtN(rule.overdue)}</td>
                <td className="mono">{fmtN(rule.pending)}</td>
                <td className="mono muted" title={`Not applicable ${rule.not_applicable || 0}; unknown ${rule.unknown || 0}; closed without comment ${rule.closed_without_comment || 0}`}>{fmtN(excluded)}</td>
                <td><Rate rule={rule} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

export function RuleBreakdown({ rule, title, subtitle, icon = 'sla', tone = 'amber' }) {
  if (!rule) return null;
  const rows = [
    { label: 'Met', value: rule.met, color: '#00C98D' },
    { label: 'Late', value: rule.late, color: '#FF9F1C' },
    { label: 'Overdue now', value: rule.overdue, color: '#FF5470' },
    { label: 'Pending', value: rule.pending, color: '#37A9FF' },
    { label: 'Not applicable', value: rule.not_applicable, color: '#A3A9B3' },
    { label: 'Unknown', value: rule.unknown, color: '#CFCBBE' },
    { label: 'Closed without comment', value: rule.closed_without_comment, color: '#7DD3FC' },
  ].filter((r) => r.value > 0);
  return (
    <Panel title={title || rule.label} subtitle={subtitle || rule.target} icon={icon} tone={tone}>
      {rows.length ? <Html html={hbars(rows, '#111216')} /> : <div className="empty">No issues in this period</div>}
      <div className="an-rule-foot"><span>Median completed time</span><b>{rule.medianHours == null ? '—' : `${rule.medianHours}h`}</b></div>
    </Panel>
  );
}

export function TrendPanel({ title, subtitle, labels, series, height = 250, icon = 'trend', tone = 'blue' }) {
  const every = labels.length > 30 ? 7 : labels.length > 14 ? 2 : 1;
  return (
    <Panel title={title} subtitle={subtitle} icon={icon} tone={tone} action={<Html html={legend(series.map((s) => ({ c: s.color, l: s.label })))} />}>
      <Fit render={(w) => wave({ w, labels, every, label: title, bg: 'transparent', h: height, series: series.map((s) => ({ data: s.data, color: s.color, fillOpacity: s.fillOpacity ?? 0.12 })) })} />
    </Panel>
  );
}

export function DistributionPanel({ title, subtitle, rows, total, colors = {}, emptyText = 'No issues in this period', icon = 'priority', tone = 'violet' }) {
  const segments = rows.filter((r) => (r.value ?? r.count ?? 0) > 0).map((r) => ({ label: r.label, value: r.value ?? r.count, color: colors[r.label] || '#A3A9B3' }));
  return (
    <Panel title={title} subtitle={subtitle} icon={icon} tone={tone}>
      {!total ? <div className="empty">{emptyText}</div> : (
        <div className="an-distribution">
          <Html html={donut({ segments, center: fmtN(total), sub: 'issues', size: 156, stroke: 19 })} />
          <div className="stack" style={{ gap: 9, flex: '1 1 190px', minWidth: 0 }}>
            {rows.map((r) => {
              const value = r.value ?? r.count ?? 0;
              return (
                <div key={r.label} className="an-legend-row">
                  <i style={{ background: colors[r.label] || '#A3A9B3' }} />
                  <span>{r.label}</span>
                  <b>{fmtN(value)}</b>
                  <span className="muted">{fmtPct(total ? Math.round((value / total) * 1000) / 10 : null)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Panel>
  );
}

export function AttentionPanel({ rows, total, issueHref = '/', title = 'Needs attention', subtitle = 'Open issues past a Tracker rule, most urgent first', id }) {
  return (
    <Panel id={id} icon="breach" tone="red" title={title} subtitle={total ? `${fmtN(total)} issue${total === 1 ? '' : 's'} need action` : subtitle}>
      {rows.length === 0 ? <div className="empty"><b>All clear.</b> No open issue is past a Tracker rule.</div> : (
        <div className="an-table-wrap">
          <table>
            <thead><tr><th>Priority</th><th>Issue</th><th>Hub · zone</th><th>Rule</th><th>Overdue</th><th>Next action</th></tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.issue_id}>
                <td>{row.priority_scale || '—'}</td>
                <td><a className="mono" href={`${issueHref}?open=${encodeURIComponent(row.issue_id)}`}>{row.issue_id}</a><div className="muted small">{row.issue_category || 'Uncategorised'}</div></td>
                <td>{row.concern_hub || row.hub_name || '—'}<div className="muted small">{row.zone || '—'}</div></td>
                <td><span className="bad">{(row.reasons || [row.kind]).filter(Boolean).join(' · ')}</span></td>
                <td className="mono">{row.overdueH == null ? '—' : `${row.overdueH}h`}</td>
                <td>{row.nextAction || 'Open the issue and take the due action'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export function GroupRulesTable({ title, subtitle, rows, labelKey = 'label', firstLabel = 'Name', issueHref = null, icon = 'team', tone = 'blue' }) {
  return (
    <Panel title={title} subtitle={subtitle} bodyClassName="an-table-wrap" icon={icon} tone={tone}>
      {rows.length === 0 ? <div className="empty">No issues in this period</div> : (
        <table>
          <thead><tr><th>{firstLabel}</th><th>Issues</th><th>Open</th><th>Completed</th><th>Current breaches</th><th>First comment</th><th>Resolution</th><th>Feedback</th></tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row[labelKey]}>
              <td><b>{row[labelKey]}</b>{row.division && <div className="muted small">{row.division}{row.regionalLead ? ` · ${row.regionalLead}` : ''}</div>}</td>
              <td className="mono">{fmtN(row.total ?? row.issues)}</td>
              <td className="mono">{fmtN(row.open)}</td>
              <td className="mono">{fmtN(row.closed ?? row.resolved)}</td>
              <td className={`mono ${row.breaches ? 'bad' : ''}`}>{fmtN(row.breaches)}</td>
              <td><Rate rule={row.rules?.firstComment} /></td>
              <td><Rate rule={row.rules?.resolution} /></td>
              <td><Rate rule={row.rules?.feedback} /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
  );
}

export function SimpleTable({ title, subtitle, columns, rows, emptyText = 'No data in this period', icon, tone }) {
  return (
    <Panel title={title} subtitle={subtitle} bodyClassName="an-table-wrap" icon={icon} tone={tone}>
      {rows.length === 0 ? <div className="empty">{emptyText}</div> : (
        <table>
          <thead><tr>{columns.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
          <tbody>{rows.map((row, i) => <tr key={row.id || i}>{columns.map((c) => <td key={c.key}>{c.render ? c.render(row) : row[c.key]}</td>)}</tr>)}</tbody>
        </table>
      )}
    </Panel>
  );
}

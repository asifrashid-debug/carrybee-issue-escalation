// Dashboard revamp pieces: segment switcher, the six-metric card row, the hub
// league (top/bottom 10 by response) and the KAM/MX/CM leaderboard. All figures
// arrive pre-scoped from /api/analytics?segment=…, so every panel agrees.
import { Panel } from './AnalyticsKit';
import { fmtN, fmtH, fmtPct } from '../cw/format';

export const SEGMENT_CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'kam', label: 'KAM' },
  { key: 'mx', label: 'MX' },
  { key: 'cm', label: 'CM' },
];

export function SegmentChips({ value, onChange }) {
  return (
    <div className="chips mt" role="group" aria-label="Dashboard segment">
      {SEGMENT_CHIPS.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`chip ${value === s.key ? 'on' : ''}`}
          aria-pressed={value === s.key}
          onClick={() => onChange(s.key)}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}

const fmtMins = (v) => (v == null ? '—' : `${v}m`);

// Metrics #1–#4 as one row of cards. #2 only exists for the all/kam segments
// (the route skips the ops_issues read for mx/cm).
export function MetricCards({ data }) {
  const rt = data.resolutionTime || {};
  const resp = data.responseTime || {};
  const comp = data.completionTime || {};
  const ops = data.kamOps;
  return (
    <div className="grid g3 mt">
      <Panel icon="kam" tone="blue" title="Avg time for KAM to resolve" subtitle="Feedback given − submitted · this cohort">
        <div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtH(rt.avgResolveHours)}</div>
        <div className="small muted" style={{ marginTop: 4 }}>
          {fmtN(rt.count)} resolved by KAM · KAM lag after Ops {fmtH(rt.avgKamLagHours)}
        </div>
      </Panel>
      <Panel icon="shield" tone="amber" title="Ops-KAM: pick & close by KAM" subtitle="Raised → picked → closed · per-KAM table below">
        {ops ? (
          <>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              <div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtMins(ops.avgPickMins)}</div><div className="small muted">avg pick</div></div>
              <div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtH(ops.avgCloseHours)}</div><div className="small muted">avg close</div></div>
            </div>
            <div className="small muted" style={{ marginTop: 4 }}>
              {fmtN(ops.picked)} picked · {fmtN(ops.closed)} closed of {fmtN(ops.total)} in range
            </div>
          </>
        ) : (
          <div className="muted small">The Ops-KAM block is shown for the All and KAM segments.</div>
        )}
      </Panel>
      <Panel icon="hub" tone="violet" title="Avg hub response & completion" subtitle="Submitted → first comment → completed">
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          <div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtH(resp.avgResponseHours)}</div><div className="small muted">avg response</div></div>
          <div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtH(comp.avgCompletionHours)}</div><div className="small muted">avg completion</div></div>
        </div>
        <div className="small muted" style={{ marginTop: 4 }}>
          {fmtN(resp.count)} responded · {fmtN(comp.count)} completed
        </div>
      </Panel>
    </div>
  );
}

function LeagueTable({ rows, tone }) {
  return (
    <table>
      <thead><tr><th>Hub</th><th>Issues</th><th>Median response</th><th>Avg completion</th><th>Response SLA</th></tr></thead>
      <tbody>
        {rows.map((h) => (
          <tr key={h.hub}>
            <td><b>{h.hub}</b><div className="small muted">{h.zone || '—'}</div></td>
            <td className="mono">{fmtN(h.total)}</td>
            <td className={`mono ${tone === 'bad' ? 'bad' : ''}`}>{fmtH(h.medianResponseHours)}</td>
            <td className="mono">{fmtH(h.avgCompletionHours)}</td>
            <td className="mono">{fmtPct(h.responseSlaPct)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Metrics #5 and #6: qualified hubs (volume floor + at least one response)
// ranked by median first-comment response time.
export function HubLeague({ league }) {
  const empty = !league || league.qualified === 0;
  return (
    <div className="grid g2 mt">
      <Panel icon="resolved" tone="green" title="Top 10 hubs · issues vs response" subtitle={`Fastest median response · ${league?.minVolume ?? 5}+ issues required`} action={null} bodyClassName="an-table-wrap">
        {empty ? <div className="muted">No hub meets the volume floor with a response in this range.</div> : <LeagueTable rows={league.top} />}
      </Panel>
      <Panel icon="breach" tone="red" title="Worst 10 hubs · issues vs response" subtitle={`Slowest median response · ${league?.minVolume ?? 5}+ issues required`} action={null} bodyClassName="an-table-wrap">
        {empty ? <div className="muted">No hub meets the volume floor with a response in this range.</div> : <LeagueTable rows={league.bottom} tone="bad" />}
      </Panel>
    </div>
  );
}

// The leaderboard behind the segment switcher: kams (raisers) for all/kam/mx,
// cms (cm_assigned owners) for cm.
export function Leaderboard({ data, segment }) {
  const isCm = segment === 'cm';
  const rows = isCm ? (data.cms || []) : (data.kams || []);
  const title = isCm ? 'Performance by CM owner'
    : segment === 'kam' ? 'Performance by KAM'
      : segment === 'mx' ? 'Performance by MX'
        : 'Performance by raiser';
  const subtitle = isCm
    ? 'Issues owned by each CM · sorted by volume'
    : 'Each person’s raised issues · sorted by volume';
  return (
    <Panel className="mt" icon="team" tone="slate" title={title} subtitle={subtitle} bodyClassName="an-table-wrap">
      {rows.length === 0 ? <div className="empty">No people in this segment for the range.</div> : (
        <table>
          <thead>
            <tr>
              <th>{isCm ? 'CM' : 'Person'}</th><th>Issues</th><th>Open</th><th>Resolved</th>
              <th>{isCm ? 'Avg completion' : 'Avg resolve'}</th><th>Median response</th><th>Breaches</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.email}>
                <td><b>{r.name}</b>{r.teams?.length ? <div className="small muted">{r.teams.join(', ')}</div> : null}</td>
                <td className="mono">{fmtN(r.total)}</td>
                <td className="mono">{fmtN(r.open)}</td>
                <td className="mono">{fmtN(r.resolved)}{r.resolvedPct != null ? <span className="muted"> · {fmtPct(r.resolvedPct)}</span> : null}</td>
                <td className="mono">{fmtH(isCm ? r.avgCompletionHours : r.avgResolveHours)}</td>
                <td className="mono">{fmtH(r.medianResponseHours)}</td>
                <td className={`mono ${r.breaches ? 'bad' : ''}`}>{fmtN(r.breaches)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

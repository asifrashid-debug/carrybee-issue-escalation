'use client';
// Admin & masters → Hub report (super admin), redesign approved Dec 2026.
// Data: GET /api/admin/hub-report?from&to (Dhaka days, empty = all time); maths in lib/hubReport.mjs.
// The zone chips scope the hub lists and tables (the zone cards always show every zone), as before.
// The CSV holds the same sections as the screen (components/reports/reportCsv.js).
import { useCallback, useMemo, useState } from 'react';
import { fmtN, fmtPct } from '../cw/format';
import { formatDhaka } from '../../lib/time';
import { REPORT_ZONES, RANK_METRICS, HUB_LEAGUE_MIN, filterHubsByZone, rankHubs, rankHubsBy, hubRankIndex } from '../../lib/hubReport.mjs';
import { buildHubReportCsv, AVG_DEF } from './reportCsv';
import { hubReportPng, downloadBlob, rangeText } from './reportPng';
import HubDetailDrawer from './HubDetailDrawer';
import {
  ReportHeader, RangeBar, ChipGroup, Kpi, CardHead, Ring, StackBar, Legend, ScoreTable,
  ZONE_LOOK, rangeFor, barW, downloadCsv, downloadFrom, useReport,
} from './ReportKit';

const hrs = (v) => (v == null ? '—' : `${v} h`);
const OPS_PARTS = [
  { key: 'completed', label: 'Completed', color: '#2FBF71' },
  { key: 'inProgress', label: 'In progress', color: '#5B8CFF' },
  { key: 'pending', label: 'Pending', color: '#F5A524' },
];
// KAM feedback outcome colours; anything not listed takes the next spare colour.
const FEEDBACK_COLOR = {
  Resolved: '#2FBF71',
  'Auto Resolved (HUB No Response)': '#7FD7A8',
  'Not Resolved': '#F27C5C',
  'Improper Remarks': '#F5A524',
  Pending: '#8E73F2',
  'No feedback yet': '#C5C9D3',
};
const SPARE = ['#1C8AA6', '#E0573A', '#B06D00', '#5A5F6E'];
const feedbackColor = (label, i) => FEEDBACK_COLOR[label] || SPARE[i % SPARE.length];
const heat = (pct) => (pct == null ? 'h0' : pct >= 40 ? 'h3' : pct >= 25 ? 'h2' : pct >= 10 ? 'h1' : 'h0');

function ZoneTag({ zone }) {
  return <span className={`rp-zone ${ZONE_LOOK[zone]?.cls || 'z-all'}`}>{zone || '—'}</span>;
}

// A hub name that opens the hub's drill-down (HubDetailDrawer).
function HubLink({ hub, onOpen, filter = 'all' }) {
  return <button type="button" className="rp-hublink" onClick={() => onOpen({ hub, filter })} title={`Open ${hub}: issues and answers by layer`}>{hub}</button>;
}

// "#3 of 120" in the scorecard; a dash with a tooltip for hubs below the ranking minimum.
function RankCell({ rank, of }) {
  if (rank == null) return <span className="muted" title={`Not ranked: fewer than ${HUB_LEAGUE_MIN} issues`}>—</span>;
  return <span className="rp-rankcell"><b className={rank <= 3 ? 'c-good' : rank > of - 3 && of > 6 ? 'c-bad' : ''}>#{rank}</b><small> of {fmtN(of)}</small></span>;
}

// Hub ranking: issues vs response (share answered at any layer) or issues vs complete (share with
// Ops status Completed). Best or worst first; top 10, or every ranked hub. Maths: rankHubsBy.
function HubRankingCard({ hubs, zone, onOpen }) {
  const [metric, setMetric] = useState('response');
  const [order, setOrder] = useState('best');
  const [all, setAll] = useState(false);
  const r = rankHubsBy(hubs, metric);
  const list = order === 'best' ? r.ranked : [...r.ranked].reverse();
  const shown = all ? list : list.slice(0, 10);
  const isResp = metric === 'response';
  const tone = (p) => (p >= 85 ? 'good' : p >= 60 ? 'warn' : 'bad');
  return (
    <section className="card rp-card rp-flush rp-ranking">
      <CardHead
        icon="target"
        tone="green"
        title="Hub ranking"
        sub={`${isResp ? 'Share of each hub\'s issues answered at any layer' : 'Share of each hub\'s issues with Ops status Completed'} · ${r.minVolume}+ issues · a tie goes to the hub with more issues${zone === 'All Zones' ? '' : ` · ${zone}`}`}
      >
        <div className="rp-rank-tools">
          <div className="rp-seg" role="group" aria-label="Rank by">
            {Object.entries(RANK_METRICS).map(([k, m]) => (
              <button key={k} type="button" className={metric === k ? 'on' : ''} aria-pressed={metric === k} onClick={() => { setMetric(k); setAll(false); }}>{m.label}</button>
            ))}
          </div>
          <div className="rp-seg" role="group" aria-label="Order">
            <button type="button" className={order === 'best' ? 'on' : ''} aria-pressed={order === 'best'} onClick={() => setOrder('best')}>Best first</button>
            <button type="button" className={order === 'worst' ? 'on' : ''} aria-pressed={order === 'worst'} onClick={() => setOrder('worst')}>Worst first</button>
          </div>
        </div>
      </CardHead>
      <div className="rp-tablewrap">
        <table className="rp-table">
          <thead>
            <tr>
              <th className="c">Rank</th><th>Hub</th><th>Zone</th><th className="num">Issues</th>
              <th className="num">{isResp ? 'Answered' : 'Completed'}</th>
              <th>{isResp ? 'Issues vs response' : 'Issues vs complete'}</th>
              <th className="num">{isResp ? 'Not answered' : 'Not completed'}</th>
              {isResp ? <th className="num">Avg reply</th> : <th className="num">In progress · Pending</th>}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={8}><div className="rp-empty">No hub has {r.minVolume}+ issues in this scope.</div></td></tr>}
            {shown.map((h) => (
              <tr key={h.hub}>
                <td className="c"><span className={`rp-pos${h.rank <= 3 ? ' gold' : h.rank > r.qualified - 3 && r.qualified > 6 ? ' bad' : ''}`}>{h.rank}</span></td>
                <td><b><HubLink hub={h.hub} onOpen={onOpen} /></b></td>
                <td><ZoneTag zone={h.zone} /></td>
                <td className="num"><b>{fmtN(h.total)}</b></td>
                <td className="num">{fmtN(h.count)}</td>
                <td><span className="rp-inline"><span className={`rp-bar mini ${tone(h.rate)}`}><i style={{ width: barW(h.rate) }} /></span><b>{fmtPct(h.rate)}</b></span></td>
                <td className="num">{h.gap ? <button type="button" className="rp-hublink" onClick={() => onOpen({ hub: h.hub, filter: isResp ? 'none' : 'notdone' })} title={`${h.hub}: issues ${isResp ? 'with no answer at any layer' : 'not completed'}`}>{fmtN(h.gap)}</button> : '0'}</td>
                {isResp
                  ? <td className="num"><b className={h.avgResponseHours == null ? '' : h.avgResponseHours <= 2 ? 'c-good' : h.avgResponseHours >= 5 ? 'c-bad' : ''}>{hrs(h.avgResponseHours)}</b></td>
                  : <td className="num">{fmtN(h.inProgress.count)} · {fmtN(h.pending.count)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rp-pager">
        <span>
          {all || list.length <= 10 ? `All ${fmtN(r.qualified)} ranked hubs` : `${order === 'best' ? 'Top' : 'Bottom'} 10 of ${fmtN(r.qualified)} ranked hubs`}
          {r.unranked > 0 && ` · ${fmtN(r.unranked)} with fewer than ${r.minVolume} issues not ranked`}
        </span>
        {list.length > 10 && <button type="button" className="btn sm" onClick={() => setAll((v) => !v)}>{all ? 'Show 10' : 'Show all'}</button>}
      </div>
    </section>
  );
}

// "OSD is slowest at 3.9 h" and similar lines, from the zone rows.
function summaryOf(report) {
  const o = report.overall;
  const timed = report.zones.filter((z) => z.avgResponseHours != null && z.total > 0);
  const slowest = timed.length > 1 ? [...timed].sort((a, b) => b.avgResponseHours - a.avgResponseHours)[0] : null;
  const mostPending = [...report.zones].sort((a, b) => b.pending.count - a.pending.count)[0];
  return { o, slowest, mostPending };
}

export default function HubReportPanel() {
  const [range, setRange] = useState(rangeFor('month'));
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [zone, setZone] = useState('All Zones');
  const [allLayers, setAllLayers] = useState(false);
  // { hub, filter } while a hub's drill-down is open.
  const [drill, setDrill] = useState(null);
  const closeDrill = useCallback(() => setDrill(null), []);

  // Custom ranges wait until both dates are set.
  const url = useMemo(() => {
    if (range.key === 'custom' && (!range.from || !range.to)) return null;
    const qs = new URLSearchParams();
    if (range.from && range.to) { qs.set('from', range.from); qs.set('to', range.to); }
    return `/api/admin/hub-report${qs.toString() ? `?${qs}` : ''}`;
  }, [range]);
  const { report, busy, error, reload } = useReport(url);

  const pickRange = (key) => setRange(rangeFor(key, custom));
  const changeCustom = (c) => { setCustom(c); setRange(rangeFor('custom', c)); };

  const hubsScoped = report ? filterHubsByZone(report.hubs, zone) : [];
  const layerScoped = report ? filterHubsByZone(report.layerNoResponse || [], zone) : [];
  const rescScoped = report ? filterHubsByZone(report.reescalated || [], zone) : [];
  const league = report ? rankHubs(hubsScoped) : null;
  // Response and complete rank per hub, within the zone scope (scorecard columns).
  const ranks = hubRankIndex(hubsScoped);
  const zoneCards = report ? [...report.zones, { zone: 'All', ...report.overall }] : [];

  function exportCsv() {
    if (!report) return;
    const csv = buildHubReportCsv(report, zone, hubsScoped, league, layerScoped, rescScoped);
    downloadCsv(`hub-report_${range.from || 'all'}_${range.to || 'all'}_${zone.replace(/\s+/g, '-').toLowerCase()}.csv`, csv);
  }

  // Hub-wise issue list (one row per issue) for the Operations team, built on the server
  // with the same range and zone chip as the screen.
  const [issuesBusy, setIssuesBusy] = useState(false);
  const [issuesError, setIssuesError] = useState('');
  async function exportIssues() {
    if (!url || issuesBusy) return;
    setIssuesBusy(true);
    setIssuesError('');
    try {
      const qs = new URLSearchParams({ zone });
      if (range.from && range.to) { qs.set('from', range.from); qs.set('to', range.to); }
      await downloadFrom(`/api/admin/hub-report/issues?${qs}`, 'hub-issues.csv');
    } catch (e) {
      setIssuesError(String(e.message || e));
    } finally {
      setIssuesBusy(false);
    }
  }

  // One-page PNG of the same report and zone scope, for WhatsApp or slides.
  const [pngBusy, setPngBusy] = useState(false);
  const [pngError, setPngError] = useState('');
  async function exportPng() {
    if (!report || pngBusy) return;
    setPngBusy(true);
    setPngError('');
    try {
      const blob = await hubReportPng({
        report, zone, league, layerScoped, rescScoped,
        rangeText: rangeText(range), generatedAt: formatDhaka(report.generatedAt),
        opsParts: OPS_PARTS, feedbackColor,
      });
      downloadBlob(`hub-report_${range.from || 'all'}_${range.to || 'all'}_${zone.replace(/\s+/g, '-').toLowerCase()}.png`, blob);
    } catch (e) {
      setPngError(String(e.message || e));
    } finally {
      setPngBusy(false);
    }
  }

  const status = busy ? 'Loading…' : report ? `Updated ${formatDhaka(report.generatedAt)} · archived issues left out` : '';

  return (
    <div className="rp">
      <ReportHeader icon="hub" tone="blue" title="Hub report" sub="How fast hubs answer, what they finish, and where answers stop.">
        <button type="button" className="btn" onClick={reload} disabled={busy || !url}>Refresh</button>
        <button type="button" className="btn" onClick={exportCsv} disabled={!report}>
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
          Summary CSV
        </button>
        <button type="button" className="btn" onClick={exportIssues} disabled={!url || issuesBusy} title="Every issue in this range and zone, one row each, grouped hub-wise: ID, details and each layer's answer. For the Operations team.">
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
          {issuesBusy ? 'Preparing…' : 'Hub-wise issues CSV'}
        </button>
        <button type="button" className="btn" onClick={exportPng} disabled={!report || pngBusy} title="One-page picture of this report">
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></svg>
          {pngBusy ? 'Preparing…' : 'Download PNG'}
        </button>
      </ReportHeader>
      {pngError && <div className="box box-bad" role="alert">{pngError}</div>}
      {issuesError && <div className="box box-bad" role="alert">{issuesError}</div>}

      <RangeBar range={range} onRange={pickRange} custom={custom} onCustom={changeCustom} status={status}>
        <ChipGroup
          label="Zone"
          value={zone}
          onChange={setZone}
          options={[{ value: 'All Zones', label: 'All zones', dot: '#F5B800' }, ...REPORT_ZONES.map((z) => ({ value: z, label: z, dot: ZONE_LOOK[z].color }))]}
        />
      </RangeBar>

      {error && <div className="box box-bad" role="alert">{error}</div>}
      {!report && busy && <div className="card rp-loading" aria-busy="true">Building the report…</div>}

      {report && (() => {
        const { o, slowest, mostPending } = summaryOf(report);
        return (
          <div className={`rp-body${busy ? ' is-busy' : ''}`}>
            <section className="card rp-summary">
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-trend" /></svg>
              <p>
                {report.total === 0 ? 'No issues in this range.' : (
                  <>
                    Hubs answered <b>{fmtPct(o.responded.pct)}</b> of {fmtN(report.total)} issues at some layer, with an avg first reply of <b>{hrs(o.avgResponseHours)}</b>. Hub in-charges answered <b>{fmtPct(o.layer1.pct)}</b> at Layer 1.
                    {slowest && <> <b className="rp-em">{slowest.zone} is slowest</b> at {hrs(slowest.avgResponseHours)}.</>}
                    {o.pending.count > 0 && <> <b className="rp-bad">{fmtN(o.pending.count)} issues are still pending</b>{mostPending?.pending.count ? `, ${fmtN(mostPending.pending.count)} of them in ${mostPending.zone}` : ''}.</>}
                  </>
                )}
              </p>
            </section>

            <div className="rp-kpis six">
              <Kpi icon="escalation" tone="blue" label="Issues in range" value={fmtN(report.total)} pct={100} note={report.zones.map((z) => `${z.zone} ${fmtN(z.total)}`).join(' · ')} />
              <Kpi icon="resolved" tone="green" label="Answered (any layer)" value={fmtPct(o.responded.pct)} pct={o.responded.pct} note={`${fmtN(o.responded.count)} issues · avg ${hrs(o.avgResponseHours)}`} />
              <Kpi icon="hub" tone="blue" label="Hub in-charge (Layer 1)" value={fmtPct(o.layer1.pct)} pct={o.layer1.pct} note={`${fmtN(o.layer1.count)} issues · avg ${hrs(o.avgLayer1Hours)}`} />
              <Kpi icon="target" tone="green" label="Completed" value={fmtN(o.completed.count)} pct={o.completed.pct} note={`${fmtPct(o.completed.pct)} · Ops status Completed`} />
              <Kpi icon="sla" tone="violet" label="Open" value={fmtN(o.open.count)} pct={o.open.pct} note={`${fmtPct(o.open.pct)} · not Closed yet`} />
              <Kpi icon="breach" tone="red" label="Pending" value={fmtN(o.pending.count)} pct={o.pending.pct} note={`${fmtPct(o.pending.pct)} · Pending + Critical`} alert={o.pending.count > 0} />
            </div>

            <div className="rp-zones">
              {zoneCards.map((z) => {
                const timed = report.zones.filter((x) => x.avgResponseHours != null && x.total > 0).sort((a, b) => a.avgResponseHours - b.avgResponseHours);
                const rank = z.zone === 'All' ? 'All zones' : timed.length > 1 && timed[0].zone === z.zone ? 'Fastest' : timed.length > 1 && timed[timed.length - 1].zone === z.zone ? 'Slowest' : '';
                return (
                  <section key={z.zone} className="card rp-zone-card">
                    <div className="rp-zone-top">
                      <span><ZoneTag zone={z.zone} /> <small>{fmtN(z.total)} issues</small></span>
                      {rank && <span className={`rp-rank ${rank === 'Fastest' ? 'good' : rank === 'Slowest' ? 'bad' : 'all'}`}>{rank}</span>}
                    </div>
                    <div className="rp-zone-mid">
                      <Ring pct={z.responded.pct} color={ZONE_LOOK[z.zone]?.color} label={`${z.zone} answered`} />
                      <dl>
                        <dt>Answered (any layer)</dt><dd>{fmtN(z.responded.count)}</dd>
                        <dt>Avg reply</dt><dd>{hrs(z.avgResponseHours)}</dd>
                        <dt>Layer 1 answered</dt><dd>{fmtN(z.layer1.count)} · {fmtPct(z.layer1.pct)}</dd>
                        <dt>Layer 1 avg</dt><dd>{hrs(z.avgLayer1Hours)}</dd>
                        <dt>Open</dt><dd>{fmtN(z.open.count)}</dd>
                      </dl>
                    </div>
                    <StackBar total={z.total} parts={OPS_PARTS.map((p) => ({ label: p.label, count: z[p.key].count, color: p.color }))} />
                    <small className="rp-ops-line">Completed <b className="c-good">{fmtN(z.completed.count)}</b> · In progress <b className="c-blue">{fmtN(z.inProgress.count)}</b> · Pending <b className="c-warn">{fmtN(z.pending.count)}</b></small>
                  </section>
                );
              })}
            </div>

            <div className="rp-two">
              {[
                { key: 'fast', title: 'Fastest hubs', icon: 'resolved', tone: 'green', list: league.top, bar: 'good' },
                { key: 'slow', title: 'Slowest hubs', icon: 'sla', tone: 'red', list: league.bottom, bar: 'bad' },
              ].map((g) => {
                // One scale for both lists, so a bar means the same hours on either side.
                const max = Math.max(...league.top.map((h) => h.avgResponseHours || 0), ...league.bottom.map((h) => h.avgResponseHours || 0), 0.1);
                return (
                  <section key={g.key} className="card rp-card">
                    <CardHead icon={g.icon} tone={g.tone} title={g.title} sub={`Avg first reply ·${league.minVolume}+ issues${zone === 'All Zones' ? '' : ` · ${zone}`}`} />
                    {g.list.length === 0 ? <div className="rp-empty">No hub has {league.minVolume}+ issues with an answer here.</div> : (
                      <ol className="rp-rank-list">
                        {g.list.map((h, i) => (
                          <li key={h.hub}>
                            <span className={`rp-pos ${g.bar}${i < 3 && g.key === 'fast' ? ' gold' : ''}`}>{i + 1}</span>
                            <span className="rp-who"><b><HubLink hub={h.hub} onOpen={setDrill} /></b><small>{h.zone || '—'} · {fmtN(h.total)} issues · {fmtPct(h.responded.pct)} answered · Layer 1 {fmtPct(h.layer1.pct)}</small></span>
                            <span className={`rp-bar ${g.bar}`}><i style={{ width: barW(((h.avgResponseHours || 0) / max) * 100) }} /></span>
                            <b className={`num ${g.bar === 'bad' ? 'c-bad' : ''}`}>{hrs(h.avgResponseHours)}</b>
                          </li>
                        ))}
                      </ol>
                    )}
                  </section>
                );
              })}
            </div>

            <div className="rp-two">
              <section className="card rp-card">
                <CardHead icon="feedback" tone="violet" title="KAM feedback" sub="Share of each zone's issues" />
                {zoneCards.map((z) => (
                  <div key={z.zone} className="rp-stack-row">
                    <b>{z.zone}</b>
                    <StackBar total={z.total} parts={z.feedback.map((f, i) => ({ label: f.label, count: f.count, color: feedbackColor(f.label, i) }))} />
                    <span className="num">{fmtN(z.total)}</span>
                  </div>
                ))}
                <Legend items={o.feedback.map((f, i) => ({ label: f.label, color: feedbackColor(f.label, i), text: `${fmtN(f.count)} · ${fmtPct(f.pct)}` }))} />
              </section>
              <section className="card rp-card">
                <CardHead icon="followup" tone="amber" title="Re-escalated most" sub="Issues raised again or linked to an earlier one · count and share of the hub's issues" />
                {(() => {
                  const list = rescScoped.filter((h) => h.reescalated.count > 0).slice(0, 7);
                  const max = Math.max(...list.map((h) => h.reescalated.count), 1);
                  return list.length === 0 ? <div className="rp-empty">No re-escalated issues in this scope.</div> : (
                    <ul className="rp-bars">
                      {list.map((h) => (
                        <li key={h.hub}>
                          <span className="rp-who"><b><HubLink hub={h.hub} onOpen={setDrill} /></b><small>{h.zone || '—'} · {fmtN(h.total)} issues</small></span>
                          <span className="rp-bar warn"><i style={{ width: barW((h.reescalated.count / max) * 100) }} /></span>
                          <span className="num"><b>{fmtN(h.reescalated.count)}</b> <small>· {fmtPct(h.reescalated.pct)}</small></span>
                        </li>
                      ))}
                    </ul>
                  );
                })()}
              </section>
            </div>

            <HubRankingCard hubs={hubsScoped} zone={zone} onOpen={setDrill} />

            <section className="card rp-card rp-flush">
              <CardHead icon="layers" tone="red" title="Where answers stop" sub="Issues with no answer at each layer · darker = larger share of the hub's issues · click a hub or a cell for its issues">
                <span className="rp-heat-key" aria-hidden="true">Less<i className="h0" /><i className="h1" /><i className="h2" /><i className="h3" />More</span>
              </CardHead>
              <div className="rp-tablewrap">
                <table className="rp-table">
                  <thead><tr><th>Hub</th><th>Zone</th><th className="num">Issues</th><th className="c">Layer 1</th><th className="c">Layer 2</th><th className="c">Layer 3</th></tr></thead>
                  <tbody>
                    {layerScoped.length === 0 && <tr><td colSpan={6}><div className="rp-empty">No hubs in this zone scope.</div></td></tr>}
                    {(allLayers ? layerScoped : layerScoped.slice(0, 10)).map((h) => (
                      <tr key={h.hub}>
                        <td><b><HubLink hub={h.hub} onOpen={setDrill} /></b></td>
                        <td><ZoneTag zone={h.zone} /></td>
                        <td className="num">{fmtN(h.total)}</td>
                        {['layer1', 'layer2', 'layer3'].map((k, n) => (
                          <td key={k} className="rp-heat-td">
                            <button type="button" className={`rp-heat ${heat(h[k].pct)}`} onClick={() => setDrill({ hub: h.hub, filter: `l${n + 1}` })} title={`${h.hub}: issues with no Layer ${n + 1} answer`}>
                              {fmtN(h[k].count)} · {fmtPct(h[k].pct)}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {layerScoped.length > 10 && (
                <div className="rp-pager"><span>{allLayers ? `All ${layerScoped.length} hubs` : `Top 10 of ${layerScoped.length} hubs, most Layer 1 gaps first`}</span><button type="button" className="btn sm" onClick={() => setAllLayers((v) => !v)}>{allLayers ? 'Show top 10' : 'Show all'}</button></div>
              )}
            </section>

            <section className="card rp-card rp-flush">
              <CardHead icon="hub" tone="blue" title="Hub scorecard" sub={`${fmtN(hubsScoped.length)} hubs with issues · most issues first · click a column to sort (Response rank / Complete rank to rank) · click a hub for its issues`} />
              <ScoreTable
                rows={hubsScoped}
                rowKey={(h) => h.hub}
                searchKey="hub"
                searchLabel="Search hubs"
                empty="No hubs in this zone scope."
                columns={[
                  { key: 'hub', label: 'Hub', sort: (h) => h.hub, render: (h) => <span className="rp-who"><b><HubLink hub={h.hub} onOpen={setDrill} /></b><small>{[h.division && `${h.division} division`, h.regionalLead].filter(Boolean).join(' · ') || '—'}</small></span> },
                  { key: 'zone', label: 'Zone', sort: (h) => h.zone || '', render: (h) => <ZoneTag zone={h.zone} /> },
                  { key: 'total', label: 'Issues', num: true, sort: (h) => h.total, render: (h) => <b>{fmtN(h.total)}</b> },
                  { key: 'resp', label: 'Answered (any layer)', sort: (h) => h.responded.pct, render: (h) => <span className="rp-inline"><span className={`rp-bar mini ${h.responded.pct >= 85 ? 'good' : h.responded.pct >= 70 ? 'warn' : 'bad'}`}><i style={{ width: barW(h.responded.pct) }} /></span>{fmtPct(h.responded.pct)}</span> },
                  { key: 'l1', label: 'Layer 1', sort: (h) => h.layer1.pct, render: (h) => <span className="rp-inline" title={`Hub in-charge avg reply ${hrs(h.avgLayer1Hours)}`}><span className={`rp-bar mini ${h.layer1.pct >= 85 ? 'good' : h.layer1.pct >= 70 ? 'warn' : 'bad'}`}><i style={{ width: barW(h.layer1.pct) }} /></span>{fmtPct(h.layer1.pct)}</span> },
                  { key: 'avg', label: 'Avg reply', num: true, sort: (h) => h.avgResponseHours, render: (h) => <b className={h.avgResponseHours == null ? '' : h.avgResponseHours <= 2 ? 'c-good' : h.avgResponseHours >= 5 ? 'c-bad' : ''}>{hrs(h.avgResponseHours)}</b> },
                  { key: 'done', label: 'Completed', sort: (h) => h.completed.pct, render: (h) => <span className="rp-inline" title={`${fmtN(h.completed.count)} of ${fmtN(h.total)} issues with Ops status Completed`}><span className={`rp-bar mini ${h.completed.pct >= 85 ? 'good' : h.completed.pct >= 60 ? 'warn' : 'bad'}`}><i style={{ width: barW(h.completed.pct) }} /></span>{fmtPct(h.completed.pct)}</span> },
                  { key: 'rresp', label: 'Response rank', num: true, sort: (h) => (ranks.get(h.hub)?.response == null ? null : -ranks.get(h.hub).response), render: (h) => <RankCell rank={ranks.get(h.hub)?.response} of={ranks.get(h.hub)?.of} /> },
                  { key: 'rdone', label: 'Complete rank', num: true, sort: (h) => (ranks.get(h.hub)?.complete == null ? null : -ranks.get(h.hub).complete), render: (h) => <RankCell rank={ranks.get(h.hub)?.complete} of={ranks.get(h.hub)?.of} /> },
                  { key: 'open', label: 'Open', num: true, sort: (h) => h.open.count, render: (h) => fmtN(h.open.count) },
                  { key: 'ops', label: 'Ops status', render: (h) => <span className="rp-mini-stack"><StackBar total={h.total} parts={OPS_PARTS.map((p) => ({ label: p.label, count: h[p.key].count, color: p.color }))} /></span> },
                ]}
              />
            </section>

            <details className="card rp-method">
              <summary>How this report is counted</summary>
              <dl>
                <dt>First reply</dt><dd>time from raising to the first answer at any layer (hub in-charge, cluster lead or regional lead)</dd>
                <dt>Avg</dt><dd>{AVG_DEF}</dd>
                <dt>Answered (any layer)</dt><dd>has a first-reply time and a saved answer in Layer 1, 2 or 3; a reply typed and then deleted does not count</dd>
                <dt>Layer 1</dt><dd>the hub in-charge answered: the Layer 1 cell holds text. Layer 1 reply time runs from raising to the first Layer 1 answer</dd>
                <dt>Open</dt><dd>issue status is not Closed (Reopened counts as open)</dd>
                <dt>Ops status</dt><dd>Completed and In progress from the Ops status; everything else (Pending, Critical, blank) is Pending, so the three always add up to the total</dd>
                <dt>No answer at a layer</dt><dd>a blank layer answer cell; an issue resolved at Layer 1 counts as no answer for Layers 2 and 3</dd>
                <dt>Re-escalated</dt><dd>raised again, or linked to an earlier issue (same rule as Analytics)</dd>
                <dt>Fastest / slowest</dt><dd>by avg first reply; hubs need {league.minVolume}+ issues with an answer</dd>
                <dt>Hub ranking</dt><dd>Issues vs response = share of the hub&apos;s issues answered at any layer; Issues vs complete = share with Ops status Completed. Higher share ranks higher; a tie goes to the hub with more issues. Hubs need {league.minVolume}+ issues to be ranked, and ranks are within the zone chip&apos;s scope</dd>
                <dt>Range</dt><dd>Dhaka days on the raised time; archived issues are left out</dd>
              </dl>
            </details>
          </div>
        );
      })()}

      {drill && (
        <HubDetailDrawer
          key={`${drill.hub}|${drill.filter}|${range.from || ''}|${range.to || ''}`}
          drill={drill}
          range={range}
          rangeLabel={rangeText(range)}
          onClose={closeDrill}
        />
      )}
    </div>
  );
}

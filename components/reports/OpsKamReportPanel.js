'use client';
// Admin & masters → Ops-KAM report (super admin), redesign approved Dec 2026.
// Data: GET /api/admin/ops-kam-report?from&to&source (Dhaka days on raised time; source = hub | ir | sort | tnl,
// blank = all). Maths in lib/opsKamReport.mjs. Targets: pick within 30 min, close within 24 h (lib/opsLifecycle.mjs).
import { useMemo, useState } from 'react';
import { fmtN, fmtPct } from '../cw/format';
import { formatDhaka } from '../../lib/time';
import { REPORT_ZONES, rankKams } from '../../lib/opsKamReport.mjs';
import { PICK_WINDOW_MIN, RESOLVE_WINDOW_H } from '../../lib/opsLifecycle.mjs';
import { buildOpsKamReportCsv, MEDIAN_DEF } from './reportCsv';
import { opsKamReportPng, downloadBlob, rangeText } from './reportPng';
import {
  ReportHeader, RangeBar, ChipGroup, Kpi, CardHead, StackBar, Legend, ScoreTable,
  ZONE_LOOK, rangeFor, barW, downloadCsv, useReport,
} from './ReportKit';

const SOURCES = [
  { value: 'all', label: 'All sources' },
  { value: 'hub', label: 'HUB' },
  { value: 'ir', label: 'IR' },
  { value: 'sort', label: 'Central Sort' },
  { value: 'tnl', label: 'TNL' },
];
const STAGES = [
  { key: 'raised', label: 'Raised · to pick', color: '#F5A524' },
  { key: 'picked', label: 'Picked', color: '#5B8CFF' },
  { key: 'inProgress', label: 'In progress', color: '#8E73F2' },
  { key: 'resolved', label: 'Resolved', color: '#2FBF71' },
  { key: 'notResolved', label: 'Not resolved', color: '#F27C5C' },
];
const VALIDATION_COLOR = { Valid: '#2FBF71', Invalid: '#F27C5C', Duplicate: '#8E73F2', 'No proper info': '#F5A524', 'Not set': '#C5C9D3' };

const mins = (v) => (v == null ? '—' : `${v} min`);
const hrs = (v) => (v == null ? '—' : `${v} h`);
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const stageCounts = (s) => ({ ...s.detail, resolved: s.resolved ?? 0, notResolved: s.notResolved ?? 0 });

function ZoneTag({ zone }) {
  return <span className={`rp-zone ${ZONE_LOOK[zone]?.cls || 'z-all'}`}>{zone || '—'}</span>;
}

// Pick-time pill: green inside the 30-minute target, red past it.
function PickPill({ v }) {
  if (v == null) return <span className="rp-pill none">—</span>;
  return <span className={`rp-pill ${v <= PICK_WINDOW_MIN ? 'good' : 'bad'}`}>{mins(v)}</span>;
}

function Meter({ pct, label }) {
  const tone = pct == null ? '' : pct >= 85 ? 'good' : pct >= 60 ? 'warn' : 'bad';
  return (
    <span className="rp-inline" aria-label={`${label} ${pct == null ? 'no data' : `${pct}%`}`}>
      <span className={`rp-bar mini ${tone}`}><i style={{ width: barW(pct) }} /></span>{fmtPct(pct)}
    </span>
  );
}

export default function OpsKamReportPanel() {
  const [range, setRange] = useState(rangeFor('month'));
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [source, setSource] = useState('all');

  const url = useMemo(() => {
    if (range.key === 'custom' && (!range.from || !range.to)) return null;
    const qs = new URLSearchParams();
    if (range.from && range.to) { qs.set('from', range.from); qs.set('to', range.to); }
    if (source !== 'all') qs.set('source', source);
    return `/api/admin/ops-kam-report${qs.toString() ? `?${qs}` : ''}`;
  }, [range, source]);
  const { report, busy, error, reload } = useReport(url);

  const pickRange = (key) => setRange(rangeFor(key, custom));
  const changeCustom = (c) => { setCustom(c); setRange(rangeFor('custom', c)); };
  const sourceLabel = SOURCES.find((s) => s.value === source)?.label || 'All sources';
  const league = report ? rankKams(report.kams) : null;
  const zoneCards = report ? [...report.zones, { zone: 'All', ...report.overall }] : [];

  function exportCsv() {
    if (!report) return;
    const csv = buildOpsKamReportCsv(report, report.kams, league, source === 'all' ? 'HUB · IR · Sort · TNL (all)' : sourceLabel);
    downloadCsv(`ops-kam-report_${range.from || 'all'}_${range.to || 'all'}_${source}.csv`, csv);
  }

  // One-page PNG of the same report and source, for WhatsApp or slides.
  const [pngBusy, setPngBusy] = useState(false);
  const [pngError, setPngError] = useState('');
  async function exportPng() {
    if (!report || pngBusy) return;
    setPngBusy(true);
    setPngError('');
    try {
      const blob = await opsKamReportPng({
        report, league, sourceLabel,
        rangeText: rangeText(range), generatedAt: formatDhaka(report.generatedAt),
        stages: STAGES, validationColor: VALIDATION_COLOR,
      });
      downloadBlob(`ops-kam-report_${range.from || 'all'}_${range.to || 'all'}_${source}.png`, blob);
    } catch (e) {
      setPngError(String(e.message || e));
    } finally {
      setPngBusy(false);
    }
  }

  const status = busy ? 'Loading…' : report ? `Updated ${formatDhaka(report.generatedAt)}` : '';
  const counts = report?.sourceCounts || {};

  return (
    <div className="rp">
      <ReportHeader icon="kam" tone="amber" title="Ops-KAM report" sub="How fast KAMs pick and close ops issues, and how complete their feedback is.">
        <button type="button" className="btn" onClick={reload} disabled={busy || !url}>Refresh</button>
        <button type="button" className="btn" onClick={exportCsv} disabled={!report}>
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
          Download CSV
        </button>
        <button type="button" className="btn" onClick={exportPng} disabled={!report || pngBusy} title="One-page picture of this report">
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></svg>
          {pngBusy ? 'Preparing…' : 'Download PNG'}
        </button>
      </ReportHeader>
      {pngError && <div className="box box-bad" role="alert">{pngError}</div>}

      <RangeBar range={range} onRange={pickRange} custom={custom} onCustom={changeCustom} status={status}>
        <ChipGroup label="Source" value={source} onChange={setSource} options={SOURCES.map((s) => ({ ...s, n: counts[s.value] }))} />
      </RangeBar>

      {error && <div className="box box-bad" role="alert">{error}</div>}
      {!report && busy && <div className="card rp-loading" aria-busy="true">Building the report…</div>}

      {report && (() => {
        const o = report.overall;
        const st = stageCounts(o);
        const slowZone = [...report.zones].filter((z) => z.medianPickMins != null).sort((a, b) => b.medianPickMins - a.medianPickMins)[0];
        return (
          <div className={`rp-body${busy ? ' is-busy' : ''}`}>
            <section className="card rp-summary">
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-trend" /></svg>
              <p>
                {report.total === 0 ? `No ops issues in this range${source === 'all' ? '' : ` for ${sourceLabel}`}.` : (
                  <>
                    KAMs picked <b>{fmtPct(o.picked.pct)}</b> of {fmtN(o.due ?? report.total)} {source === 'all' ? '' : `${sourceLabel} `}issues due, with a median pick of <b>{mins(o.medianPickMins)}</b>
                    {o.medianPickMins != null && (o.medianPickMins <= PICK_WINDOW_MIN ? <> (inside the {PICK_WINDOW_MIN}-minute target)</> : <> (<b className="rp-bad">over the {PICK_WINDOW_MIN}-minute target</b>)</>)}.
                    {' '}<b>{fmtPct(o.closed.pct)}</b> are closed.
                    {st.raised > 0 && <> <b className="rp-bad">{fmtN(st.raised)} still wait to be picked</b>{slowZone && report.zones.length > 1 ? `; ${slowZone.zone} picks slowest at ${mins(slowZone.medianPickMins)}` : ''}.</>}
                  </>
                )}
                {report.noKam > 0 && <> {fmtN(report.noKam)} {report.noKam === 1 ? 'issue' : 'issues'} with no KAM {report.noKam === 1 ? 'is' : 'are'} left out.</>}
              </p>
            </section>

            <div className="rp-kpis">
              <Kpi icon="escalation" tone="amber" label="Issues raised" value={fmtN(report.total)} pct={100} note={report.zones.map((z) => `${z.zone} ${fmtN(z.total)}`).join(' · ')} />
              <Kpi icon="pick" tone="blue" label="Picked" value={fmtPct(o.picked.pct)} pct={o.picked.pct} note={`${fmtN(o.picked.count)} issues · median ${mins(o.medianPickMins)}`} />
              <Kpi icon="resolved" tone="green" label="Closed" value={fmtPct(o.closed.pct)} pct={o.closed.pct} note={`${fmtN(st.resolved)} resolved · ${fmtN(st.notResolved)} not resolved`} />
              <Kpi icon="feedback" tone="violet" label="Feedback given" value={fmtPct(o.coverage.feedback.pct)} pct={o.coverage.feedback.pct} note={`${fmtN(o.coverage.feedback.given)} of ${fmtN(o.coverage.eligible)} picked issues`} />
              <Kpi icon="breach" tone="red" label="Waiting to pick" value={fmtN(st.raised)} pct={report.total ? (st.raised / report.total) * 100 : 0} note={o.detail.notDue ? `${fmtN(o.detail.notDue)} raised after 20:00, due from 10:00` : 'Raised and not picked yet'} alert={st.raised > 0} />
            </div>

            <section className="card rp-card">
              <CardHead icon="layers" tone="slate" title="Where the issues are now" sub={`${fmtN(report.total)} issues by current status`} />
              <StackBar tall total={report.total} parts={STAGES.map((s) => ({ label: s.label, count: st[s.key] || 0, color: s.color, inBar: report.total && (st[s.key] / report.total) >= 0.08 ? fmtN(st[s.key]) : null }))} />
              <Legend items={STAGES.map((s) => ({ label: s.label, color: s.color, text: `${fmtN(st[s.key] || 0)} · ${fmtPct(report.total ? Math.round(((st[s.key] || 0) / report.total) * 1000) / 10 : null)}` }))} />
            </section>

            <div className="rp-zones">
              {zoneCards.map((z) => {
                const zs = stageCounts(z);
                return (
                  <section key={z.zone} className="card rp-zone-card">
                    <div className="rp-zone-top">
                      <span><ZoneTag zone={z.zone} /> <small>{fmtN(z.total)} issues</small></span>
                      <span className="rp-rank all">{fmtPct(z.picked.pct)} picked</span>
                    </div>
                    <div className="rp-target">
                      <span>Median pick <small>target {PICK_WINDOW_MIN} min</small></span>
                      <b className={z.medianPickMins == null ? '' : z.medianPickMins <= PICK_WINDOW_MIN ? 'c-good' : 'c-bad'}>{mins(z.medianPickMins)}</b>
                      <span className={`rp-bar ${z.pickOnTime?.pct >= 80 ? 'good' : z.pickOnTime?.pct >= 50 ? 'warn' : 'bad'}`}><i style={{ width: barW(z.pickOnTime?.pct) }} /></span>
                      <small>{fmtPct(z.pickOnTime?.pct)} picked inside {PICK_WINDOW_MIN} min · avg {mins(z.avgPickMins)}</small>
                    </div>
                    <div className="rp-target">
                      <span>Median close <small>target {RESOLVE_WINDOW_H} h</small></span>
                      <b className={z.medianCloseHours == null ? '' : z.medianCloseHours <= RESOLVE_WINDOW_H ? 'c-good' : 'c-bad'}>{hrs(z.medianCloseHours)}</b>
                      <span className={`rp-bar ${z.closeOnTime?.pct >= 80 ? 'good' : z.closeOnTime?.pct >= 50 ? 'warn' : 'bad'}`}><i style={{ width: barW(z.closeOnTime?.pct) }} /></span>
                      <small>{fmtPct(z.closeOnTime?.pct)} closed inside {RESOLVE_WINDOW_H} h · avg {hrs(z.avgCloseHours)}</small>
                    </div>
                    <small className="rp-ops-line">Still open <b>{fmtN(z.open.count)}</b>: <b className="c-warn">{fmtN(zs.raised)}</b> to pick · <b className="c-blue">{fmtN(zs.picked)}</b> picked · {fmtN(zs.inProgress)} in progress</small>
                  </section>
                );
              })}
            </div>

            <div className="rp-two">
              <section className="card rp-card">
                <CardHead icon="shield" tone="green" title="Validation" sub="KAM verdict on each issue · share of the zone's issues" />
                {zoneCards.map((z) => (
                  <div key={z.zone} className="rp-stack-row">
                    <b>{z.zone}</b>
                    <StackBar total={z.total} parts={z.validation.map((v) => ({ label: v.label, count: v.count, color: VALIDATION_COLOR[v.label] || '#5A5F6E' }))} />
                    <span className="num">{fmtN(z.total)}</span>
                  </div>
                ))}
                <Legend items={o.validation.map((v) => ({ label: v.label, color: VALIDATION_COLOR[v.label] || '#5A5F6E', text: `${fmtN(v.count)} · ${fmtPct(v.pct)}` }))} />
              </section>
              <section className="card rp-card">
                <CardHead icon="audit" tone="violet" title="Feedback and validation coverage" sub="Of issues past Raised: how many have KAM feedback and a validation" />
                <div className="rp-tablewrap">
                <table className="rp-table rp-cov">
                  <thead><tr><th>Zone</th><th className="num">Picked issues</th><th>Feedback</th><th>Validation</th></tr></thead>
                  <tbody>
                    {zoneCards.map((z) => (
                      <tr key={z.zone}>
                        <td><ZoneTag zone={z.zone} /></td>
                        <td className="num">{fmtN(z.coverage.eligible)}</td>
                        <td><Meter pct={z.coverage.feedback.pct} label="Feedback" /></td>
                        <td><Meter pct={z.coverage.validation.pct} label="Validation" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </section>
            </div>

            <div className="rp-two">
              {[
                { key: 'fast', title: 'Fastest KAMs', icon: 'resolved', tone: 'green', list: league.top, bar: 'good' },
                { key: 'slow', title: 'Slowest KAMs', icon: 'sla', tone: 'red', list: league.bottom, bar: 'bad' },
              ].map((g) => {
                // One scale for both lists (and room for the target line), so bars compare across them.
                const max = Math.max(PICK_WINDOW_MIN * 1.25, ...league.top.map((k) => k.medianPickMins || 0), ...league.bottom.map((k) => k.medianPickMins || 0));
                return (
                  <section key={g.key} className="card rp-card">
                    <CardHead icon={g.icon} tone={g.tone} title={g.title} sub={`Median time to pick · ${league.minVolume}+ issues · line = ${PICK_WINDOW_MIN} min target`} />
                    {g.list.length === 0 ? <div className="rp-empty">No KAM has {league.minVolume}+ picked issues here.</div> : (
                      <ol className="rp-rank-list">
                        {g.list.map((k) => (
                          <li key={k.kam}>
                            <span className="rp-avatar" aria-hidden="true">{initials(k.kam)}</span>
                            <span className="rp-who"><b>{k.kam}</b><small>{fmtN(k.total)} issues · {fmtPct(k.picked.pct)} picked</small></span>
                            <span className={`rp-bar ${k.medianPickMins <= PICK_WINDOW_MIN ? 'good' : 'bad'}`} style={{ '--mark': barW((PICK_WINDOW_MIN / max) * 100) }}>
                              <i style={{ width: barW(((k.medianPickMins || 0) / max) * 100) }} /><em className="rp-mark" aria-hidden="true" />
                            </span>
                            <b className={`num ${k.medianPickMins > PICK_WINDOW_MIN ? 'c-bad' : 'c-good'}`}>{mins(k.medianPickMins)}</b>
                          </li>
                        ))}
                      </ol>
                    )}
                  </section>
                );
              })}
            </div>

            <section className="card rp-card rp-flush">
              <CardHead icon="kam" tone="amber" title="KAM scorecard" sub={`${fmtN(report.kams.length)} KAMs · most issues first · click a column to sort`} />
              <ScoreTable
                rows={report.kams}
                rowKey={(k) => k.kam}
                searchKey="kam"
                searchLabel="Search KAMs"
                empty="No KAMs in this range."
                columns={[
                  { key: 'kam', label: 'KAM', sort: (k) => k.kam, render: (k) => <span className="rp-kam"><span className="rp-avatar sm" aria-hidden="true">{initials(k.kam)}</span><b>{k.kam}</b></span> },
                  { key: 'total', label: 'Issues', num: true, sort: (k) => k.total, render: (k) => <b>{fmtN(k.total)}</b> },
                  { key: 'picked', label: 'Picked', num: true, sort: (k) => k.picked.pct, render: (k) => fmtPct(k.picked.pct) },
                  { key: 'pick', label: 'Median pick', sort: (k) => k.medianPickMins, render: (k) => <PickPill v={k.medianPickMins} /> },
                  { key: 'closed', label: 'Closed', num: true, sort: (k) => k.closed.pct, render: (k) => fmtPct(k.closed.pct) },
                  { key: 'close', label: 'Median close', num: true, sort: (k) => k.medianCloseHours, render: (k) => <span className={k.medianCloseHours > RESOLVE_WINDOW_H ? 'c-bad' : ''}>{hrs(k.medianCloseHours)}</span> },
                  { key: 'open', label: 'Open', num: true, sort: (k) => k.open.count, render: (k) => fmtN(k.open.count) },
                  { key: 'fb', label: 'Feedback', sort: (k) => k.coverage.feedback.pct, render: (k) => <Meter pct={k.coverage.feedback.pct} label="Feedback" /> },
                  { key: 'val', label: 'Validation', sort: (k) => k.coverage.validation.pct, render: (k) => <Meter pct={k.coverage.validation.pct} label="Validation" /> },
                ]}
              />
            </section>

            <details className="card rp-method">
              <summary>How this report is counted</summary>
              <dl>
                <dt>Range</dt><dd>Dhaka days on the raised time. Source: {source === 'all' ? 'every Ops Issues sheet (HUB, IR, Central Sort, TNL)' : sourceLabel}</dd>
                <dt>Picked</dt><dd>has a valid pick time after the raise time; share of issues due (an issue raised after 20:00 is not due until 10:00)</dd>
                <dt>Office hours</dt><dd>pick and close times count 10:00–20:00 Dhaka only, like the Ops sheet SLA; an issue raised after 20:00 starts at 10:00 next day</dd>
                <dt>Pick time</dt><dd>raised → picked, in office minutes; target {PICK_WINDOW_MIN} min</dd>
                <dt>Close time</dt><dd>raised → closed, in office hours; target {RESOLVE_WINDOW_H} h</dd>
                <dt>Median</dt><dd>{MEDIAN_DEF}</dd>
                <dt>Closed</dt><dd>status Resolved or Not Resolved; everything else is open (a blank status counts as Raised)</dd>
                <dt>Coverage</dt><dd>among issues with a status past Raised: share with KAM feedback, and with a validation</dd>
                <dt>No KAM</dt><dd>issues with no KAM name (the merchant has no KAM in the business master) are left out of every number, because no KAM can see them to pick{report.noKam ? ` — ${report.noKam} in this range` : ''}</dd>
                <dt>Ranking</dt><dd>KAMs need {league.minVolume}+ issues and a pick time</dd>
                <dt>Zones</dt><dd>from the hub’s zone in Hub master; {REPORT_ZONES.join(', ')}</dd>
              </dl>
            </details>
          </div>
        );
      })()}
    </div>
  );
}

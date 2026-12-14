'use client';
// Hub report → click a hub name (or a "Where answers stop" cell): this hub's answers by layer and
// every issue with its Layer 1/2/3 answers. Data: GET /api/admin/hub-report/hub (lib/hubReport.mjs
// buildHubDetail), with the report's own date range, so the counts match the row that was clicked.
// Uses the issue drawer's frame styles (app/issue-drawer.css); kept self-contained for bundle size.
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtN, fmtPct } from '../cw/format';
import { formatDhaka } from '../../lib/time';
import { ChipGroup, useReport, downloadFrom, ZONE_LOOK, barW } from './ReportKit';

const hrs = (v) => (v == null ? '—' : `${v} h`);
const WHO = ['Hub in-charge', 'Cluster lead', 'Regional lead'];
// Issue filters. l1–l3 match the "Where answers stop" cells (a blank layer answer).
const FILTERS = [
  ['all', 'All', () => true],
  ['l1', 'No answer · L1', (i) => !i.layers[0].text],
  ['l2', 'No answer · L2', (i) => !i.layers[1].text],
  ['l3', 'No answer · L3', (i) => !i.layers[2].text],
  ['none', 'No answer at any layer', (i) => !i.answeredLayers],
  ['answered', 'Answered', (i) => i.answeredLayers > 0],
  // Matches the Hub ranking's "Not completed" count (Ops status is not Completed).
  ['notdone', 'Not completed', (i) => i.opsStatus !== 'Completed'],
];
const PAGE = 50;
const tone = (p) => (p >= 85 ? 'good' : p >= 70 ? 'warn' : 'bad');

function IssueRow({ i }) {
  return (
    <li className="hd-issue">
      <details>
        <summary>
          <span className="hd-issue-main">
            <b className="mono">{i.id}</b>
            <small>{formatDhaka(i.raisedAt)} · {[i.merchant, i.consignment].filter(Boolean).join(' · ') || '—'}</small>
            <small className="hd-cat">{[i.category, i.subCategory].filter(Boolean).join(' › ') || '—'}</small>
          </span>
          <span className="hd-issue-side">
            <span className="hd-dots" aria-label={`Answered at ${i.answeredLayers} of 3 layers`}>
              {i.layers.map((l) => <i key={l.n} className={l.text ? 'on' : ''} title={`Layer ${l.n}: ${l.text ? 'answered' : 'no answer'}`}>{l.n}</i>)}
            </span>
            <small>{i.answeredLayers ? `First reply ${hrs(i.firstReplyHours)}` : 'No answer yet'}</small>
            <span className={`hd-pill ${i.opsStatus === 'Completed' ? 'good' : i.opsStatus === 'In progress' ? 'blue' : 'warn'}`}>{i.opsStatus || 'Pending'}</span>
          </span>
        </summary>
        <div className="hd-issue-body">
          {i.details && <p className="hd-details">{i.details}</p>}
          <ol className="hd-answers">
            {i.layers.map((l) => (
              <li key={l.n} className={l.text ? 'on' : ''}>
                <span className="hd-answer-h"><b>Layer {l.n}</b> <small>{WHO[l.n - 1]}</small>
                  <small className="hd-answer-at">{!l.text ? 'No answer' : l.at ? `${formatDhaka(l.at)}${l.hours != null ? ` · after ${hrs(l.hours)}` : ''}` : 'time not recorded'}</small>
                </span>
                {l.text && <span className="hd-answer-t">{l.text}</span>}
              </li>
            ))}
          </ol>
          <dl className="hd-props">
            {[['Final response', i.finalResponse], ['Issue status', i.issueStatus], ['KAM feedback', i.feedback], ['KAM', i.kam],
              ['Priority', i.priority], ['Consignment', i.consignment], ['Re-escalated', i.reescalated ? 'Yes' : 'No']]
              .map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}
          </dl>
        </div>
      </details>
    </li>
  );
}

// drill: { hub, filter } · range: the report's { from, to } (empty = all time) · rangeLabel: shown in the header.
export default function HubDetailDrawer({ drill, range, rangeLabel, onClose }) {
  const [filter, setFilter] = useState(drill.filter || 'all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const ref = useRef(null);
  const qs = new URLSearchParams({ hub: drill.hub });
  if (range?.from && range?.to) { qs.set('from', range.from); qs.set('to', range.to); }
  const { report: d, busy, error } = useReport(`/api/admin/hub-report/hub?${qs}`);

  // Esc closes, the page behind stops scrolling, focus goes to Close and returns to the hub link.
  useEffect(() => {
    const back = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.querySelector('.td-close')?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (back instanceof HTMLElement) back.focus();
    };
  }, [onClose]);

  const list = useMemo(() => {
    if (!d) return [];
    const test = (FILTERS.find((f) => f[0] === filter) || FILTERS[0])[2];
    const s = query.trim().toLowerCase();
    return d.issues.filter((i) => test(i) && (!s || [i.id, i.merchant, i.consignment, i.category, i.subCategory].some((v) => String(v).toLowerCase().includes(s))));
  }, [d, filter, query]);
  const pick = (v) => { setFilter(v); setShown(PAGE); };

  // This hub's issue list as CSV (same server builder as the report's hub-wise issues CSV).
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvError, setCsvError] = useState('');
  async function exportCsv() {
    setCsvBusy(true);
    setCsvError('');
    try {
      await downloadFrom(`/api/admin/hub-report/issues?${qs}`, 'hub-issues.csv');
    } catch (e) {
      setCsvError(String(e.message || e));
    } finally {
      setCsvBusy(false);
    }
  }

  return (
    <>
      <div className="td-scrim on" onClick={onClose} aria-hidden="true" />
      <aside ref={ref} className="td-drawer on" role="dialog" aria-modal="true" aria-labelledby="hub-detail-title">
        <div className="td-scroll">
          <div className="hd">
            <header className="hd-head">
              <div>
                <small>Hub</small>
                <h2 id="hub-detail-title">{drill.hub}</h2>
                <p>
                  {d?.zone && <span className={`rp-zone ${ZONE_LOOK[d.zone]?.cls || 'z-all'}`}>{d.zone}</span>}
                  {[d?.division && `${d.division} division`, d?.regionalLead, rangeLabel].filter(Boolean).join(' · ')}
                </p>
              </div>
              <span className="hd-actions">
                <button type="button" className="btn sm" onClick={exportCsv} disabled={csvBusy} title="This hub's issues, one row each: ID, details and each layer's answer. For the Operations team.">
                  <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
                  {csvBusy ? 'Preparing…' : 'Issues CSV'}
                </button>
                <button type="button" className="td-close" onClick={onClose} aria-label="Close hub view" title="Close (Esc)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>Close <kbd>Esc</kbd>
                </button>
              </span>
            </header>

            {error && <div className="box box-bad" role="alert">{error}</div>}
            {csvError && <div className="box box-bad" role="alert">{csvError}</div>}
            {!d && busy && <div className="rp-empty" aria-busy="true">Loading this hub's issues…</div>}

            {d && (
              <>
                <div className="hd-kpis">
                  {[
                    ['Issues', fmtN(d.total)],
                    ['Answered (any layer)', fmtN(d.stats.responded.count), fmtPct(d.stats.responded.pct)],
                    ['No answer at any layer', fmtN(d.depth[0].count), fmtPct(d.depth[0].pct), d.depth[0].count ? 'c-bad' : ''],
                    ['Avg first reply', hrs(d.stats.avgResponseHours), `Layer 1 avg ${hrs(d.stats.avgLayer1Hours)}`],
                    ['Open', fmtN(d.stats.open.count), fmtPct(d.stats.open.pct)],
                    ['Re-escalated', fmtN(d.reescalated.count), fmtPct(d.reescalated.pct)],
                  ].map(([label, value, note, cls]) => <div key={label}><span>{label}</span><b className={cls}>{value}</b>{note && <small>{note}</small>}</div>)}
                </div>

                <section className="hd-sec">
                  <h3>Answers by layer</h3>
                  <table className="rp-table hd-layers">
                    <thead><tr><th>Layer</th><th>Answered</th><th className="num">No answer</th></tr></thead>
                    <tbody>
                      {[1, 2, 3].map((n) => {
                        const a = d.answers[`layer${n}`];
                        return (
                          <tr key={n}>
                            <td><span className="rp-who"><b>Layer {n}</b><small>{WHO[n - 1]}</small></span></td>
                            <td><span className="rp-inline"><span className={`rp-bar mini ${tone(a.answered.pct)}`}><i style={{ width: barW(a.answered.pct || 0) }} /></span>{fmtN(a.answered.count)} · {fmtPct(a.answered.pct)}</span></td>
                            <td className="num">
                              <button type="button" className={`hd-link${filter === `l${n}` ? ' on' : ''}`} onClick={() => pick(`l${n}`)} disabled={!a.noAnswer.count} title="Show these issues">
                                {fmtN(a.noAnswer.count)} · {fmtPct(a.noAnswer.pct)}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <p className="hd-depth">Layers answered per issue:{d.depth.map((x) => <span key={x.layers}><b>{x.layers}/3</b> {fmtN(x.count)}</span>)}</p>
                </section>

                <section className="hd-sec">
                  <div className="hd-tools">
                    <h3>Issues <small>{fmtN(list.length)} of {fmtN(d.total)}</small></h3>
                    <input type="search" className="hd-search" placeholder="Search ID, merchant, consignment, category" value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} aria-label="Search this hub's issues" />
                  </div>
                  <ChipGroup label="Show" value={filter} onChange={pick} options={FILTERS.map(([value, label, test]) => ({ value, label, n: d.issues.filter(test).length }))} />
                  {list.length === 0 ? <div className="rp-empty">No issues match.</div> : (
                    <ul className="hd-list">{list.slice(0, shown).map((i) => <IssueRow key={i.id} i={i} />)}</ul>
                  )}
                  {list.length > shown && (
                    <div className="rp-pager"><span>Showing {fmtN(shown)} of {fmtN(list.length)}</span><button type="button" className="btn sm" onClick={() => setShown((n) => n + PAGE)}>Show more</button></div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}

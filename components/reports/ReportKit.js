'use client';
// Building blocks shared by the Hub Report and the Ops-KAM Report (Admin & masters, redesign).
// Styles: app/reports.css (rp-*). Light and dark follow html[data-theme].
import { useEffect, useMemo, useState } from 'react';
import Tile from '../cw/Tile';
import { RANGE_OPTIONS, rangeFor, barW } from '../../lib/reportRange.mjs';

export { rangeFor, barW };

export const ZONE_LOOK = {
  ISD: { cls: 'z-isd', color: '#2F5BD8' },
  CTG: { cls: 'z-ctg', color: '#13804A' },
  OSD: { cls: 'z-osd', color: '#6A4BD8' },
  All: { cls: 'z-all', color: '#F5B800' },
};

// Page header: tile, kicker, title, sub-line and the action buttons on the right.
export function ReportHeader({ icon, tone, title, sub, children }) {
  return (
    <div className="rp-head">
      <div className="ph-title">
        <Tile icon={icon} tone={tone} size="lg" />
        <div>
          <div className="kicker">Admin &amp; masters · Reports</div>
          <h1>{title}</h1>
          <p className="sub">{sub}</p>
        </div>
      </div>
      <div className="rp-actions">{children}</div>
    </div>
  );
}

// The controls card: date range presets, custom dates, then whatever the report adds (zone or source chips).
export function RangeBar({ range, onRange, custom, onCustom, children, status }) {
  return (
    <section className="card rp-controls" aria-label="Report range">
      <div className="rp-seg" role="group" aria-label="Date range">
        {RANGE_OPTIONS.map((o) => (
          <button key={o.key} type="button" className={range.key === o.key ? 'on' : ''} aria-pressed={range.key === o.key} onClick={() => onRange(o.key)}>{o.label}</button>
        ))}
      </div>
      {range.key === 'custom' ? (
        <div className="rp-dates">
          <label>From<input type="date" value={custom.from} onChange={(e) => onCustom({ ...custom, from: e.target.value })} /></label>
          <label>To<input type="date" value={custom.to} onChange={(e) => onCustom({ ...custom, to: e.target.value })} /></label>
        </div>
      ) : (
        <span className="rp-when">
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
          {range.from ? (range.from === range.to ? range.from : `${range.from} → ${range.to}`) : 'All time'} · Dhaka days
        </span>
      )}
      {children}
      {status && <span className="rp-status" aria-live="polite">{status}</span>}
    </section>
  );
}

// A labelled group of pill buttons (zone or source). options: [{ value, label, n?, dot? }].
export function ChipGroup({ label, value, onChange, options }) {
  return (
    <div className="rp-chipgroup">
      <span className="rp-chiplabel">{label}</span>
      <div className="rp-chips" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" className={`rp-chip${value === o.value ? ' on' : ''}`} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
            {o.dot && <span className="rp-dot" style={{ background: o.dot }} aria-hidden="true" />}
            {o.label}
            {o.n != null && <span className="rp-chip-n">{o.n}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// One headline number with a tile, a progress bar and a note. tone colours the tile and bar.
export function Kpi({ icon, tone, label, value, note, pct, alert }) {
  return (
    <section className={`card rp-kpi tone-${tone}${alert ? ' alert' : ''}`}>
      <div className="rp-kpi-top">
        <Tile icon={icon} tone={tone} size="md" />
        <div><span>{label}</span><b>{value}</b></div>
      </div>
      <div className="rp-bar"><i style={{ width: barW(pct) }} /></div>
      <small>{note}</small>
    </section>
  );
}

// Card section heading with a tile.
export function CardHead({ icon, tone, title, sub, children }) {
  return (
    <div className="rp-card-head">
      <Tile icon={icon} tone={tone} size="sm" />
      <div className="rp-card-t"><h2>{title}</h2>{sub && <small>{sub}</small>}</div>
      {children}
    </div>
  );
}

// Response-rate ring. pct 0..100 (null shows a dash).
export function Ring({ pct, color, label }) {
  const C = 2 * Math.PI * 34;
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return (
    <svg className="rp-ring" width="84" height="84" viewBox="0 0 84 84" role="img" aria-label={`${label}: ${pct == null ? 'no data' : `${pct}%`}`}>
      <circle cx="42" cy="42" r="34" fill="none" className="rp-ring-bg" strokeWidth="10" />
      <circle cx="42" cy="42" r="34" fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(p / 100) * C} ${C}`} transform="rotate(-90 42 42)" />
      <text x="42" y="47" textAnchor="middle">{pct == null ? '—' : `${Math.round(pct)}%`}</text>
    </svg>
  );
}

// A horizontal bar split into parts. parts: [{ label, count, color }]. Each part's title gives the numbers.
export function StackBar({ parts, total, tall }) {
  const t = total ?? parts.reduce((a, p) => a + (p.count || 0), 0);
  return (
    <div className={`rp-stack${tall ? ' tall' : ''}`} role="img" aria-label={parts.map((p) => `${p.label} ${p.count}`).join(', ')}>
      {parts.map((p) => (p.count ? (
        <span key={p.label} title={`${p.label}: ${p.count}${t ? ` (${((p.count / t) * 100).toFixed(1)}%)` : ''}`} style={{ width: `${t ? (p.count / t) * 100 : 0}%`, background: p.color }}>
          {tall && p.inBar ? p.inBar : null}
        </span>
      ) : null))}
    </div>
  );
}

// Legend chips for a StackBar.
export function Legend({ items }) {
  return (
    <div className="rp-legend">
      {items.map((l) => <span key={l.label}><i style={{ background: l.color }} aria-hidden="true" />{l.label} <b>{l.text}</b></span>)}
    </div>
  );
}

// A sortable, searchable, paged table. columns: [{ key, label, num?, sort?(row) => value, render(row) }].
export function ScoreTable({ rows, columns, searchKey, searchLabel, rowKey, pageSize = 15, empty, defaultSort }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState(defaultSort || null); // { key, dir }
  const [page, setPage] = useState(1);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let list = needle ? rows.filter((r) => String(r[searchKey] || '').toLowerCase().includes(needle)) : rows;
    const col = sort && columns.find((c) => c.key === sort.key);
    if (col?.sort) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const va = col.sort(a); const vb = col.sort(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
      });
    }
    return list;
  }, [rows, q, sort, columns, searchKey]);
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const cur = Math.min(page, pages);
  const slice = shown.slice((cur - 1) * pageSize, cur * pageSize);
  const toggle = (key) => { setPage(1); setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' })); };

  return (
    <>
      <label className="rp-search">
        <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input type="search" placeholder={searchLabel} aria-label={searchLabel} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </label>
      <div className="rp-tablewrap">
        <table className="rp-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={c.num ? 'num' : undefined} aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sort ? <button type="button" onClick={() => toggle(c.key)}>{c.label}{sort?.key === c.key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button> : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slice.length === 0 && <tr><td colSpan={columns.length}><div className="rp-empty">{empty}</div></td></tr>}
            {slice.map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c) => <td key={c.key} className={c.num ? 'num' : undefined}>{c.render(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rp-pager">
        <span>Showing {slice.length ? (cur - 1) * pageSize + 1 : 0}–{(cur - 1) * pageSize + slice.length} of {shown.length}</span>
        <span>
          <button type="button" className="btn sm" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>Previous</button>
          <button type="button" className="btn sm" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>Next</button>
        </span>
      </div>
    </>
  );
}

// Download a CSV string as a file.
export function downloadCsv(name, csv) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// Fetch a file the server builds (e.g. the hub-wise issues CSV) and save it under the
// server's filename. Throws the server's error message, so callers can show it.
export async function downloadFrom(url, fallbackName) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || 'Download failed.');
  }
  const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

// Loads a report from url whenever it changes. Returns { report, busy, error }.
// url null means "not ready" (a custom range with a date missing): the last report stays on screen.
// A slower earlier response never replaces a newer one. reload() fetches the same URL again.
export function useReport(url) {
  const [state, setState] = useState({ report: null, busy: false, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    setState((s) => ({ ...s, busy: true, error: null }));
    fetch(url, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Report failed.');
        if (live) setState({ report: j, busy: false, error: null });
      })
      .catch((e) => { if (live) setState((s) => ({ ...s, busy: false, error: String(e.message || e) })); });
    return () => { live = false; };
  }, [url, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}

'use client';
import { useMemo, useState } from 'react';
import { BGD_DIVISION_PATHS, BGD_VIEWBOX, HEAT_DIVISIONS } from '../lib/bgdDivisionMap';

// Bangladesh division heat map plus the top-issue lists and best / worst zone. Every number comes from the live
// analytics payload (data.heatmap, lib/analytics.js). Nothing is sample data. The map is inline SVG (no network).

const METRICS = [
  { key: 'raised', label: 'Raised' },
  { key: 'solved', label: 'Solved' },
  { key: 'unresolved', label: 'Unresolved' },
];

// Light to dark: pale cream, then amber, then red. t is 0..1.
const STOPS = [[251, 243, 220], [255, 176, 32], [224, 52, 79]];
function heatColor(t) {
  const x = Math.max(0, Math.min(1, t));
  const seg = x < 0.5 ? 0 : 1;
  const local = seg === 0 ? x / 0.5 : (x - 0.5) / 0.5;
  const a = STOPS[seg];
  const b = STOPS[seg + 1];
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * local));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

const EMPTY_FILL = '#EEEAE0';
// Labels keep a halo of the opposite colour, so they stay readable over any shade and over rivers.
const labelHalo = (onDark) => (onDark
  ? { fill: '#FFFFFF', stroke: 'rgba(17,18,22,0.55)', strokeWidth: 2.5, paintOrder: 'stroke' }
  : { fill: '#111216', stroke: 'rgba(255,255,255,0.9)', strokeWidth: 2.5, paintOrder: 'stroke' });
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const pctText = (n) => (n == null ? '—' : `${n}%`);

function TopList({ title, sub, items, total }) {
  return (
    <div className="card">
      <div className="card-h"><div><h2>{title}</h2><small>{sub}</small></div></div>
      {items.length === 0 ? (
        <div className="empty">No issues in this range</div>
      ) : (
        <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 8 }}>
          {items.map((c) => (
            <li key={c.label} style={{ fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>{c.label}</span>
                <b className="mono" style={{ whiteSpace: 'nowrap' }}>{fmt(c.count)} <span className="muted small">({pctText(c.pct)})</span></b>
              </div>
            </li>
          ))}
        </ol>
      )}
      {total != null && <p className="note" style={{ marginTop: 10 }}>Out of {fmt(total)} issues</p>}
    </div>
  );
}

function ZoneTile({ label, zone }) {
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="small muted">{label}</div>
      {zone ? (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
            <b style={{ fontSize: 26 }}>{zone.zone}</b>
            <span className="mono" style={{ fontSize: 18 }}>{pctText(zone.solvedPct)} resolved</span>
          </div>
          <div className="small muted">{fmt(zone.resolved)} resolved of {fmt(zone.total)} issues</div>
        </>
      ) : (
        <div className="empty">Needs issues in at least two zones</div>
      )}
    </div>
  );
}

export default function DivisionHeatMap({ heatmap }) {
  const [metric, setMetric] = useState('raised');
  const [picked, setPicked] = useState(null);

  const divisions = useMemo(
    () => HEAT_DIVISIONS.map((name) => heatmap.divisions.find((d) => d.division === name) || { division: name, raised: 0, solved: 0, unresolved: 0, solvedPct: null, topRaised: null, topSolved: null, topUnresolved: null }),
    [heatmap],
  );
  const max = Math.max(1, ...divisions.map((d) => d[metric]));
  // Default selection: the division with the most issues for the chosen metric (first one if all zero).
  const top = divisions.reduce((best, d) => (d[metric] > best[metric] ? d : best), divisions[0]);
  const selected = divisions.find((d) => d.division === picked) || (top[metric] > 0 ? top : divisions[0]);
  const totals = heatmap.totals;
  const metricLabel = METRICS.find((m) => m.key === metric).label;

  return (
    <div>
      <div className="card">
        <div className="card-h" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div><h2>Bangladesh heat map</h2><small>Issues by division · colour shows the number for the chosen measure · tap or hover a division for its top categories</small></div>
          <div role="group" aria-label="Heat map measure" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {METRICS.map((m) => (
              <button key={m.key} type="button" className="btn" aria-pressed={metric === m.key} onClick={() => { setMetric(m.key); setPicked(null); }}
                style={{ padding: '6px 12px', fontSize: 13, background: metric === m.key ? 'var(--ink, #111216)' : undefined, color: metric === m.key ? '#fff' : undefined }}>
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 300px) 1fr', gap: 24, alignItems: 'start' }} className="heat-grid">
          <div>
            <svg viewBox={BGD_VIEWBOX} role="img" aria-label={`Bangladesh divisions, ${metricLabel.toLowerCase()} issues`} style={{ width: '100%', height: 'auto', display: 'block' }}>
              {divisions.map((d) => {
                const shape = BGD_DIVISION_PATHS[d.division];
                if (!shape) return null;
                const v = d[metric];
                const fill = v > 0 ? heatColor(v / max) : EMPTY_FILL;
                const dark = v > 0 && v / max > 0.55;
                const isSel = selected.division === d.division;
                return (
                  <g key={d.division}
                    role="button" tabIndex={0} aria-label={`${d.division}: ${fmt(v)} ${metricLabel.toLowerCase()}`}
                    aria-pressed={isSel}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setPicked(d.division)}
                    onFocus={() => setPicked(d.division)}
                    onClick={() => setPicked(d.division)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(d.division); } }}>
                    <path d={shape.d} fill={fill} stroke={isSel ? '#111216' : '#FFFFFF'} strokeWidth={isSel ? 2.4 : 1.2} strokeLinejoin="round" />
                    <text x={shape.cx} y={shape.cy - 3} textAnchor="middle" fontSize={d.division.length > 8 ? 8 : d.division.length > 6 ? 9 : 11} fontWeight="700" {...labelHalo(dark)} style={{ pointerEvents: 'none' }}>{d.division}</text>
                    <text x={shape.cx} y={shape.cy + 11} textAnchor="middle" fontSize="13" fontWeight="800" {...labelHalo(dark)} style={{ pointerEvents: 'none' }}>{fmt(v)}</text>
                  </g>
                );
              })}
            </svg>
            <div style={{ marginTop: 10 }}>
              <div style={{ height: 10, borderRadius: 99, background: `linear-gradient(90deg, ${heatColor(0)}, ${heatColor(0.5)}, ${heatColor(1)})`, border: '1px solid var(--line2, #E5E2D9)' }} />
              <div className="small muted" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                <span>0</span><span>{fmt(max)} {metricLabel.toLowerCase()}</span>
              </div>
            </div>
            {heatmap.unmappedRaised > 0 && (
              <p className="note" style={{ marginTop: 8 }}>{fmt(heatmap.unmappedRaised)} of {fmt(totals.raised)} issues have no division and are not on the map.</p>
            )}
          </div>

          <div className="stack" style={{ gap: 12, minWidth: 0 }}>
            <div>
              <div className="kicker">Selected division</div>
              <h3 style={{ margin: '4px 0 8px' }}>{selected.division}</h3>
              <div className="grid g3" style={{ gap: 8 }}>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Raised</div><b className="mono">{fmt(selected.raised)}</b></div>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Solved</div><b className="mono">{fmt(selected.solved)}</b></div>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Unresolved</div><b className="mono">{fmt(selected.unresolved)}</b></div>
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>{pctText(selected.solvedPct)} of issues solved</div>
            </div>
            {selected.raised === 0 ? (
              <div className="empty">No issues from {selected.division} in this range</div>
            ) : (
              <div className="grid g3" style={{ gap: 8 }}>
                {[['Top raised', selected.topRaised], ['Top solved', selected.topSolved], ['Top unresolved', selected.topUnresolved]].map(([label, c]) => (
                  <div key={label} className="card" style={{ padding: 10 }}>
                    <div className="small muted">{label}</div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{c ? c.label : '—'}</div>
                    <div className="small muted">{c ? `${fmt(c.count)} issues` : 'None'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="grid g3 mt">
        <TopList title="Top raised issues" sub="Most raised categories · % of all raised" items={heatmap.topRaised} total={totals.raised} />
        <TopList title="Top solved issues" sub="Most resolved categories · % of all solved" items={heatmap.topSolved} total={totals.solved} />
        <TopList title="Top unresolved issues" sub="Categories still not resolved · % of all unresolved" items={heatmap.topUnresolved} total={totals.unresolved} />
      </div>

      <div className="grid g2 mt">
        <ZoneTile label="Best zone" zone={heatmap.bestZone} />
        <ZoneTile label="Worst zone" zone={heatmap.worstZone} />
      </div>
      <p className="note" style={{ marginTop: 8 }}>Best and worst zone: the share of each zone&apos;s issues that are Resolved in this range. Solved means ops status Resolved, the same as the Resolved figure above.</p>
    </div>
  );
}

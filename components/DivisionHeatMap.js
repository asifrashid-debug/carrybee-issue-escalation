'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BGD_DIVISION_PATHS, BGD_VIEWBOX, HEAT_DIVISIONS } from '../lib/bgdDivisionMap';

// Bangladesh division heat map plus top-issue lists and best / worst zone. Every number comes from the live analytics
// payload (data.heatmap, lib/analytics.js). Nothing is sample data. The map is inline SVG (no network).
// Motion: numbers count up, bars and colours glide, the selected division pulses, and the card flashes when fresh data
// arrives. Everything is switched off when the viewer has "reduce motion" turned on.

const METRICS = [
  { key: 'raised', label: 'Raised' },
  { key: 'solved', label: 'Solved' },
  { key: 'unresolved', label: 'Unresolved' },
];
const TOP_KEY = { raised: 'topRaised', solved: 'topSolved', unresolved: 'topUnresolved' };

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
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const pctText = (n) => (n == null ? '—' : `${n}%`);

// Labels keep a halo of the opposite colour, so they stay readable over any shade and over rivers.
const labelHalo = (onDark) => (onDark
  ? { fill: '#FFFFFF', stroke: 'rgba(17,18,22,0.55)', strokeWidth: 2.5, paintOrder: 'stroke' }
  : { fill: '#111216', stroke: 'rgba(255,255,255,0.9)', strokeWidth: 2.5, paintOrder: 'stroke' });

const EASE = 'cubic-bezier(.2,.8,.2,1)';

// All keyframes and motion rules for this card. Reduced-motion users get none of the animation.
const CSS = `
@keyframes bgdRise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes bgdPulse { 0% { opacity: 0.9; stroke-width: 2.4px; } 80%, 100% { opacity: 0; stroke-width: 10px; } }
@keyframes bgdFlash { 0% { box-shadow: inset 0 0 0 2px rgba(255,204,0,0.95); opacity: 1; } 100% { box-shadow: inset 0 0 0 2px rgba(255,204,0,0); opacity: 0; } }
@keyframes bgdDot { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.7); opacity: 0.4; } }
.bgd-rise { animation: bgdRise 460ms ${EASE} both; }
.bgd-pulse { animation: bgdPulse 1.8s ease-out infinite; pointer-events: none; }
.bgd-flash { position: absolute; inset: 0; border-radius: 14px; pointer-events: none; animation: bgdFlash 1.2s ease-out both; }
.bgd-dot { animation: bgdDot 1.6s ease-in-out infinite; }
.bgd-region { transform-box: fill-box; transform-origin: center; transition: transform 260ms ${EASE}; }
.bgd-region:hover, .bgd-region:focus-visible { transform: scale(1.03); }
.bgd-row { transition: background-color 250ms ease, transform 250ms ${EASE}; }
.bgd-row:hover { transform: translateX(3px); }
@media (prefers-reduced-motion: reduce) {
  .bgd-rise, .bgd-pulse, .bgd-flash, .bgd-dot, .bgd-region, .bgd-row { animation: none !important; transition: none !important; transform: none !important; }
}
`;

// Eases a number from its previous value to `target`. Starts from 0 on first render, so the figures count up on load.
function useTween(target, ms = 700) {
  const [v, setV] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    const t0 = target == null ? 0 : target;
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || fromRef.current === t0) {
      fromRef.current = t0;
      setV(t0);
      return undefined;
    }
    let raf;
    const start = performance.now();
    const from = fromRef.current;
    const step = (now) => {
      const p = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      const val = Math.round(from + (t0 - from) * e);
      fromRef.current = val;
      setV(val);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

// Animated number text. Used inside SVG and HTML.
function AnimNum({ value, format = fmt }) {
  const v = useTween(value);
  return <>{format(v)}</>;
}

// Bar whose width glides to its value.
function Bar({ pct, color, height = 8 }) {
  return (
    <span style={{ display: 'block', height, borderRadius: 99, background: 'var(--track, #EFEDE6)', overflow: 'hidden' }}>
      <span style={{ display: 'block', height: '100%', width: `${Math.max(0, Math.min(100, pct || 0))}%`, background: color, borderRadius: 99, transition: `width 800ms ${EASE}, background-color 600ms ease` }} />
    </span>
  );
}

function Region({ name, shape, value, max, metricLabel, selected, onSelect, onNavigate, onHover, onLeave, setRef }) {
  const fill = value > 0 ? heatColor(value / max) : EMPTY_FILL;
  const dark = value > 0 && value / max > 0.55;
  const shown = useTween(value);
  const ink = labelHalo(dark);
  return (
    <g ref={setRef} className="bgd-region" role="button" tabIndex={0}
      aria-pressed={selected} aria-label={`${name}: ${fmt(value)} ${metricLabel.toLowerCase()}`}
      style={{ cursor: 'pointer' }}
      onClick={() => onSelect(name)}
      onPointerEnter={(e) => onHover(name, e)}
      onPointerMove={(e) => onHover(name, e)}
      onPointerLeave={onLeave}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(name); }
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); onNavigate(name, 1); }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); onNavigate(name, -1); }
      }}>
      <path d={shape.d} strokeLinejoin="round"
        style={{ fill, stroke: selected ? '#111216' : '#FFFFFF', strokeWidth: selected ? 2.4 : 1.2, transition: `fill 650ms ${EASE}, stroke 250ms ease` }} />
      {selected && <path d={shape.d} fill="none" stroke="#111216" strokeLinejoin="round" className="bgd-pulse" />}
      <text x={shape.cx} y={shape.cy - 3} textAnchor="middle" fontSize={name.length > 8 ? 8 : name.length > 6 ? 9 : 11} fontWeight="700" {...ink} style={{ pointerEvents: 'none' }}>{name}</text>
      <text x={shape.cx} y={shape.cy + 11} textAnchor="middle" fontSize="13" fontWeight="800" {...ink} style={{ pointerEvents: 'none' }}>{fmt(shown)}</text>
    </g>
  );
}

function TopList({ title, sub, items, total, accent }) {
  const top = items.length ? items[0].count : 1;
  return (
    <div className="card">
      <div className="card-h"><div><h2>{title}</h2><small>{sub}</small></div></div>
      {items.length === 0 ? (
        <div className="empty">No issues in this range</div>
      ) : (
        <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 10 }}>
          {items.map((c, i) => (
            <li key={c.label} className="bgd-rise" style={{ fontSize: 13, animationDelay: `${i * 70}ms` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>{c.label}</span>
                <b className="mono" style={{ whiteSpace: 'nowrap' }}><AnimNum value={c.count} /> <span className="muted small">({pctText(c.pct)})</span></b>
              </div>
              <div style={{ marginTop: 4 }}><Bar pct={(c.count / top) * 100} color={accent} height={5} /></div>
            </li>
          ))}
        </ol>
      )}
      {total != null && <p className="note" style={{ marginTop: 10 }}>Out of <AnimNum value={total} /> issues</p>}
    </div>
  );
}

function ZoneTile({ label, zone }) {
  return (
    <div className="card bgd-rise" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="small muted">{label}</div>
      {zone ? (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
            <b style={{ fontSize: 26 }}>{zone.zone}</b>
            <span className="mono" style={{ fontSize: 18 }}>{pctText(zone.solvedPct)} resolved</span>
          </div>
          <Bar pct={zone.solvedPct} color={zone.zone === 'CTG' ? '#A78BFA' : zone.zone === 'OSD' ? '#37A9FF' : '#FFCC00'} height={8} />
          <div className="small muted" style={{ marginTop: 2 }}>
            <AnimNum value={zone.resolved} /> resolved of <AnimNum value={zone.total} /> issues
          </div>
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
  const [hover, setHover] = useState(null); // { name, x, y } relative to the map box
  const [flashKey, setFlashKey] = useState(0);
  const mapRef = useRef(null);
  const regionRefs = useRef({});
  const prevHeatmap = useRef(heatmap);

  // Fresh data (the page refreshes every minute): flash the card once.
  useEffect(() => {
    if (prevHeatmap.current !== heatmap) {
      prevHeatmap.current = heatmap;
      setFlashKey((k) => k + 1);
    }
  }, [heatmap]);

  const divisions = useMemo(
    () => HEAT_DIVISIONS.map((name) => heatmap.divisions.find((d) => d.division === name) || { division: name, raised: 0, solved: 0, unresolved: 0, solvedPct: null, topRaised: null, topSolved: null, topUnresolved: null }),
    [heatmap],
  );
  const max = Math.max(1, ...divisions.map((d) => d[metric]));
  const top = divisions.reduce((best, d) => (d[metric] > best[metric] ? d : best), divisions[0]);
  const selected = divisions.find((d) => d.division === picked) || (top[metric] > 0 ? top : divisions[0]);
  const totals = heatmap.totals;
  const metricIndex = METRICS.findIndex((m) => m.key === metric);
  const metricLabel = METRICS[metricIndex].label;
  const accent = heatColor(0.75);
  const ranked = [...divisions].sort((a, b) => b[metric] - a[metric]);
  const hovered = hover ? divisions.find((d) => d.division === hover.name) : null;

  const select = (name) => setPicked(name);
  const navigate = (name, dir) => {
    const i = HEAT_DIVISIONS.indexOf(name);
    const next = HEAT_DIVISIONS[(i + dir + HEAT_DIVISIONS.length) % HEAT_DIVISIONS.length];
    setPicked(next);
    regionRefs.current[next]?.focus();
  };
  const onHover = (name, e) => {
    const box = mapRef.current?.getBoundingClientRect();
    if (!box) return;
    const x = Number.isFinite(e.clientX) ? e.clientX - box.left : 0;
    const y = Number.isFinite(e.clientY) ? e.clientY - box.top : 0;
    setHover({ name, x, y });
  };
  const onLeave = () => setHover(null);
  const switchMetric = (key) => { setMetric(key); setPicked(null); };

  // Tooltip position: to the right of the pointer, pulled back inside the box.
  const boxWidth = mapRef.current?.clientWidth || 320;
  const tipLeft = hover ? Math.min(hover.x + 14, Math.max(8, boxWidth - 196)) : 0;
  const tipTop = hover ? Math.max(8, hover.y - 12) : 0;

  return (
    <div>
      <style>{CSS}</style>
      <div className="card" style={{ position: 'relative' }}>
        {flashKey > 0 && <div key={flashKey} className="bgd-flash" aria-hidden />}
        <div className="card-h" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2>Bangladesh heat map</h2>
            <small style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="bgd-dot" aria-hidden style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: '#00E5A0' }} />
              Live · colour shows the chosen measure · hover, tap or use arrow keys
            </small>
          </div>
          <div role="group" aria-label="Heat map measure" style={{ position: 'relative', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(88px, 1fr))', background: 'var(--track, #EFEDE6)', borderRadius: 99, padding: 3 }}>
            <span aria-hidden style={{ position: 'absolute', top: 3, bottom: 3, left: 3, width: 'calc((100% - 6px) / 3)', borderRadius: 99, background: 'var(--ink, #111216)', transform: `translateX(${metricIndex * 100}%)`, transition: `transform 420ms ${EASE}` }} />
            {METRICS.map((m) => (
              <button key={m.key} type="button" aria-pressed={metric === m.key} onClick={() => switchMetric(m.key)}
                style={{ position: 'relative', zIndex: 1, background: 'transparent', border: 0, padding: '6px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', color: metric === m.key ? '#FFFFFF' : 'inherit', transition: 'color 300ms ease' }}>
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="heat-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 300px) 1fr', gap: 24, alignItems: 'start' }}>
          <div ref={mapRef} style={{ position: 'relative' }} onPointerLeave={onLeave}>
            <svg viewBox={BGD_VIEWBOX} role="img" aria-label={`Bangladesh divisions, ${metricLabel.toLowerCase()} issues`} style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}>
              {divisions.map((d) => {
                const shape = BGD_DIVISION_PATHS[d.division];
                if (!shape) return null;
                return (
                  <Region key={d.division} name={d.division} shape={shape} value={d[metric]} max={max} metricLabel={metricLabel}
                    selected={selected.division === d.division}
                    onSelect={select} onNavigate={navigate} onHover={onHover} onLeave={onLeave}
                    setRef={(el) => { regionRefs.current[d.division] = el; }} />
                );
              })}
            </svg>

            {hovered && (
              <div aria-hidden style={{
                position: 'absolute', left: tipLeft, top: tipTop, pointerEvents: 'none', zIndex: 3, width: 184,
                background: '#111216', color: '#FFFFFF', borderRadius: 10, padding: '9px 11px', boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
                fontSize: 12, lineHeight: 1.4, transition: `left 180ms ${EASE}, top 180ms ${EASE}, opacity 150ms ease`,
              }}>
                <div style={{ fontWeight: 800, fontSize: 13 }}>{hovered.division}</div>
                <div><b className="mono"><AnimNum value={hovered[metric]} /></b> {metricLabel.toLowerCase()}{totals[metric] ? ` · ${pctText(Math.round((hovered[metric] / totals[metric]) * 1000) / 10)} of all` : ''}</div>
                <div style={{ opacity: 0.8, marginTop: 3 }}>Top: {hovered[TOP_KEY[metric]]?.label || 'none'}</div>
              </div>
            )}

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
            <div key={`sel-${selected.division}`} className="bgd-rise">
              <div className="kicker">Selected division</div>
              <h3 style={{ margin: '4px 0 8px' }}>{selected.division}</h3>
              <div className="grid g3" style={{ gap: 8 }}>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Raised</div><b className="mono"><AnimNum value={selected.raised} /></b></div>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Solved</div><b className="mono"><AnimNum value={selected.solved} /></b></div>
                <div className="card" style={{ padding: 10 }}><div className="small muted">Unresolved</div><b className="mono"><AnimNum value={selected.unresolved} /></b></div>
              </div>
              <div style={{ marginTop: 10 }}>
                <div className="small muted" style={{ marginBottom: 4 }}>{pctText(selected.solvedPct)} of issues solved</div>
                <Bar pct={selected.solvedPct} color="#00E5A0" height={8} />
              </div>
            </div>
            {selected.raised === 0 ? (
              <div className="empty">No issues from {selected.division} in this range</div>
            ) : (
              <div key={`top-${selected.division}-${metric}`} className="grid g3" style={{ gap: 8 }}>
                {[['Top raised', selected.topRaised], ['Top solved', selected.topSolved], ['Top unresolved', selected.topUnresolved]].map(([label, c], i) => (
                  <div key={label} className="card bgd-rise" style={{ padding: 10, animationDelay: `${i * 80}ms` }}>
                    <div className="small muted">{label}</div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{c ? c.label : '—'}</div>
                    <div className="small muted">{c ? <><AnimNum value={c.count} /> issues</> : 'None'}</div>
                  </div>
                ))}
              </div>
            )}

            <div>
              <div className="kicker" style={{ marginBottom: 6 }}>Ranking · {metricLabel.toLowerCase()}</div>
              <div style={{ display: 'grid', gap: 2 }} role="list">
                {ranked.map((d) => (
                  <button key={d.division} type="button" role="listitem" className="bgd-row" aria-pressed={selected.division === d.division}
                    onClick={() => select(d.division)}
                    onPointerEnter={() => setHover(null)}
                    style={{ display: 'grid', gridTemplateColumns: '96px 1fr 52px', alignItems: 'center', gap: 10, width: '100%', background: selected.division === d.division ? 'var(--track, #EFEDE6)' : 'transparent', border: 0, borderRadius: 8, padding: '6px 8px', cursor: 'pointer', textAlign: 'left', fontSize: 13, color: 'inherit' }}>
                    <span>{d.division}</span>
                    <Bar pct={(d[metric] / max) * 100} color={d[metric] > 0 ? heatColor(d[metric] / max) : EMPTY_FILL} height={8} />
                    <b className="mono" style={{ textAlign: 'right' }}><AnimNum value={d[metric]} /></b>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid g3 mt">
        <TopList title="Top raised issues" sub="Most raised categories · % of all raised" items={heatmap.topRaised} total={totals.raised} accent={accent} />
        <TopList title="Top solved issues" sub="Most resolved categories · % of all solved" items={heatmap.topSolved} total={totals.solved} accent="#00E5A0" />
        <TopList title="Top unresolved issues" sub="Categories still not resolved · % of all unresolved" items={heatmap.topUnresolved} total={totals.unresolved} accent="#FF5470" />
      </div>

      <div className="grid g2 mt">
        <ZoneTile label="Best zone" zone={heatmap.bestZone} />
        <ZoneTile label="Worst zone" zone={heatmap.worstZone} />
      </div>
      <p className="note" style={{ marginTop: 8 }}>Best and worst zone: the share of each zone&apos;s issues that are Resolved in this range. Solved means ops status Resolved, the same as the Resolved figure above.</p>
    </div>
  );
}

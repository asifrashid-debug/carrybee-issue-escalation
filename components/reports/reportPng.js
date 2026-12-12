'use client';
// One-page PNG of the Hub report and the Ops-KAM report (Admin & masters).
// Drawn straight onto a canvas from the same report data the screen shows, so there is no
// screenshot library and the picture is the same on every device. 1080 px wide (sharp at 2x),
// portrait, light theme: ready for WhatsApp, email or a slide.
import { fmtN, fmtPct } from '../cw/format';
import { ZONE_LOOK } from './ReportKit';
import { PICK_WINDOW_MIN, RESOLVE_WINDOW_H } from '../../lib/opsLifecycle.mjs';

const W = 1080;
const PAD = 40;
const INNER = W - PAD * 2;
const GAP = 16;
const SCALE = 2;
const LIST_MAX = 5; // rows per ranked list on the page
const TABLE_MAX = 8; // hubs in the "Where answers stop" table

const C = {
  bg: '#EEF0F4', card: '#FFFFFF', line: '#E3E6EC', track: '#ECEEF2',
  ink: '#16161D', ink2: '#3F4350', mut: '#6B7080', bee: '#FFCC00',
  good: '#13804A', bad: '#C2341A', warn: '#B26A00', blue: '#2F5BD8',
  goodBar: '#2FBF71', badBar: '#F27C5C', warnBar: '#F5A524',
};
const TONE = { blue: '#4F7BFF', green: '#21B26B', red: '#F0533F', amber: '#F5A524', violet: '#8E73F2', slate: '#5A6275' };
const HEAT = [['#F2F3F6', '#646A76'], ['#FFE7DC', '#8A3A1C'], ['#FFC4AD', '#7A2A10'], ['#E0573A', '#FFFFFF']];

let FONT = 'system-ui, sans-serif';
const font = (ctx, weight, size) => { ctx.font = `${weight} ${size}px ${FONT}`; };
const hrs = (v) => (v == null ? '—' : `${v} h`);
const mins = (v) => (v == null ? '—' : `${v} min`);
const heatLevel = (pct) => (pct == null ? 0 : pct >= 40 ? 3 : pct >= 25 ? 2 : pct >= 10 ? 1 : 0);
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

// ---------- drawing kit ----------

function fit(ctx, s, maxW) {
  const str = String(s ?? '');
  if (!maxW || ctx.measureText(str).width <= maxW) return str;
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${str.slice(0, mid)}…`).width <= maxW) lo = mid; else hi = mid - 1;
  }
  return `${str.slice(0, lo)}…`;
}

// Draws one line of text; returns its width.
function txt(ctx, s, x, y, { size = 14, weight = 500, color = C.ink, align = 'left', max, spacing = 0 } = {}) {
  font(ctx, weight, size);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const out = fit(ctx, s, max);
  ctx.fillText(out, x, y);
  const width = ctx.measureText(out).width;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  return width;
}

function rrect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function card(ctx, x, y, w, h) {
  ctx.save();
  ctx.shadowColor = 'rgba(16,24,40,0.08)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = C.card;
  rrect(ctx, x, y, w, h, 16);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  rrect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 16);
  ctx.stroke();
}

function bar(ctx, x, y, w, h, pct, color) {
  ctx.fillStyle = C.track;
  rrect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  if (pct == null || pct <= 0) return;
  ctx.fillStyle = color;
  rrect(ctx, x, y, Math.max(h, (w * Math.min(pct, 100)) / 100), h, h / 2);
  ctx.fill();
}

// Segmented bar; parts: [{ count, color, inBar? }].
function stack(ctx, x, y, w, h, parts, total) {
  ctx.save();
  rrect(ctx, x, y, w, h, Math.min(8, h / 2));
  ctx.clip();
  ctx.fillStyle = C.track;
  ctx.fillRect(x, y, w, h);
  if (total > 0) {
    let at = x;
    for (const p of parts) {
      if (!p.count) continue;
      const pw = (w * p.count) / total;
      ctx.fillStyle = p.color;
      ctx.fillRect(at, y, pw + 0.5, h);
      if (p.inBar && pw > 40) txt(ctx, p.inBar, at + pw / 2, y + h / 2 + 5, { size: 13, weight: 700, color: '#FFFFFF', align: 'center' });
      at += pw;
    }
  }
  ctx.restore();
}

// A small rounded label; y is the top. Returns its width.
function pill(ctx, label, x, y, { bg, color, size = 12, weight = 700 } = {}) {
  font(ctx, weight, size);
  const w = ctx.measureText(label).width + 16;
  ctx.fillStyle = bg;
  rrect(ctx, x, y, w, size + 10, (size + 10) / 2);
  ctx.fill();
  txt(ctx, label, x + 8, y + size + 2, { size, weight, color });
  return w;
}

function zonePill(ctx, zone, x, y) {
  const c = ZONE_LOOK[zone]?.color || '#5A5F6E';
  return pill(ctx, zone || '—', x, y, { bg: `${c}1F`, color: zone === 'All' ? '#8A6400' : c });
}

// Draws an icon from the page's sprite (<symbol id="i-…">, 24-unit grid) in white on a tile.
function tile(ctx, icon, x, y, size, tone) {
  ctx.fillStyle = TONE[tone] || TONE.slate;
  rrect(ctx, x, y, size, size, size * 0.3);
  ctx.fill();
  const sym = typeof document !== 'undefined' ? document.getElementById(`i-${icon}`) : null;
  if (!sym) return;
  const k = (size * 0.58) / 24;
  ctx.save();
  ctx.translate(x + (size - 24 * k) / 2, y + (size - 24 * k) / 2);
  ctx.scale(k, k);
  ctx.strokeStyle = '#FFFFFF';
  ctx.fillStyle = 'transparent';
  ctx.lineWidth = 2.1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const el of sym.querySelectorAll('path,circle,rect,line,polyline')) {
    const a = (n) => parseFloat(el.getAttribute(n) || '0');
    const p = new Path2D();
    const tag = el.tagName.toLowerCase();
    if (tag === 'path') p.addPath(new Path2D(el.getAttribute('d') || ''));
    else if (tag === 'circle') p.arc(a('cx'), a('cy'), a('r'), 0, Math.PI * 2);
    else if (tag === 'rect') p.rect(a('x'), a('y'), a('width'), a('height'));
    else if (tag === 'line') { p.moveTo(a('x1'), a('y1')); p.lineTo(a('x2'), a('y2')); }
    else if (tag === 'polyline') {
      const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) (i ? p.lineTo : p.moveTo).call(p, pts[i], pts[i + 1]);
    }
    ctx.stroke(p);
  }
  ctx.restore();
}

// Word-wrapped text made of segments [{ t, b?, color? }]. Returns the height used.
function rich(ctx, segs, x, y, maxW, { size = 16, lh = 24, draw = true } = {}) {
  const words = [];
  segs.forEach((s) => String(s.t).split(/(\s+)/).forEach((w) => { if (w) words.push({ ...s, t: w }); }));
  const lines = [[]];
  let at = 0;
  for (const w of words) {
    font(ctx, w.b ? 750 : 500, size);
    const ww = ctx.measureText(w.t).width;
    const space = /^\s+$/.test(w.t);
    if (space && at === 0) continue;
    if (!space && at > 0 && at + ww > maxW) { lines.push([]); at = 0; }
    lines[lines.length - 1].push({ ...w, x: at });
    at += ww;
  }
  if (draw) {
    lines.forEach((line, i) => line.forEach((w) => {
      txt(ctx, w.t, x + w.x, y + size + i * lh, { size, weight: w.b ? 750 : 500, color: w.color || (w.b ? C.ink : C.ink2) });
    }));
  }
  return lines.length * lh;
}

// Legend chips that flow onto new lines. Returns the height used.
function legend(ctx, items, x, y, maxW, { draw = true } = {}) {
  let cx = 0;
  let row = 0;
  const lh = 24;
  for (const it of items) {
    font(ctx, 600, 12.5);
    const label = `${it.label}  ${it.text}`;
    const w = 14 + ctx.measureText(label).width + 18;
    if (cx > 0 && cx + w > maxW) { cx = 0; row += 1; }
    if (draw) {
      ctx.fillStyle = it.color;
      rrect(ctx, x + cx, y + row * lh + 6, 9, 9, 3);
      ctx.fill();
      const lw = txt(ctx, it.label, x + cx + 14, y + row * lh + 15, { size: 12.5, weight: 600, color: C.ink2 });
      txt(ctx, it.text, x + cx + 14 + lw + 5, y + row * lh + 15, { size: 12.5, weight: 500, color: C.mut });
    }
    cx += w;
  }
  return (row + 1) * lh;
}

function cardHead(ctx, x, y, w, { icon, tone, title, sub }) {
  tile(ctx, icon, x + 18, y + 18, 32, tone);
  txt(ctx, title, x + 62, y + 33, { size: 16.5, weight: 750, max: w - 80 });
  if (sub) txt(ctx, sub, x + 62, y + 51, { size: 12, color: C.mut, max: w - 80 });
  return 68;
}

// ---------- page parts ----------

function pageHeader(ctx, y, { icon, tone, title, rangeText, scopeText, generatedAt }) {
  ctx.fillStyle = C.bee;
  ctx.fillRect(0, 0, W, 8);
  const h = 118;
  card(ctx, PAD, y, INNER, h);
  tile(ctx, icon, PAD + 22, y + 26, 64, tone);
  txt(ctx, 'CARRYBEE · ADMIN & MASTERS · REPORTS', PAD + 104, y + 38, { size: 11.5, weight: 750, color: C.mut, spacing: 1.2 });
  txt(ctx, title, PAD + 104, y + 74, { size: 32, weight: 800 });
  txt(ctx, `${rangeText}  ·  ${scopeText}`, PAD + 104, y + 99, { size: 14, weight: 600, color: C.ink2, max: 560 });
  txt(ctx, 'Generated', W - PAD - 22, y + 66, { size: 11.5, weight: 700, color: C.mut, align: 'right' });
  txt(ctx, generatedAt, W - PAD - 22, y + 87, { size: 14, weight: 650, color: C.ink, align: 'right' });
  return y + h + GAP;
}

function summaryCard(ctx, y, segs) {
  const textW = INNER - 84;
  const th = rich(ctx, segs, 0, 0, textW, { draw: false });
  const h = Math.max(64, th + 34);
  card(ctx, PAD, y, INNER, h);
  ctx.fillStyle = C.bee;
  rrect(ctx, PAD, y, 6, h, 3);
  ctx.fill();
  tile(ctx, 'trend', PAD + 20, y + (h - 34) / 2, 34, 'amber');
  rich(ctx, segs, PAD + 68, y + 14, textW);
  return y + h + GAP;
}

function kpiRow(ctx, y, items) {
  const n = items.length;
  const w = (INNER - (n - 1) * 12) / n;
  const h = 124;
  items.forEach((k, i) => {
    const x = PAD + i * (w + 12);
    card(ctx, x, y, w, h);
    tile(ctx, k.icon, x + 14, y + 14, 28, k.tone);
    txt(ctx, k.label, x + 50, y + 33, { size: 13, weight: 700, color: C.ink2, max: w - 60 });
    txt(ctx, k.value, x + 14, y + 76, { size: 30, weight: 800, color: k.alert ? C.bad : C.ink, max: w - 28 });
    bar(ctx, x + 14, y + 88, w - 28, 6, k.pct, TONE[k.tone] || TONE.slate);
    txt(ctx, k.note, x + 14, y + 112, { size: 11.5, color: C.mut, max: w - 28 });
  });
  return y + h + GAP;
}

// Two cards side by side, both as tall as the taller one. Each side: { head, height, draw(x, y, w) }.
function twoCards(ctx, y, left, right) {
  const w = (INNER - GAP) / 2;
  const h = Math.max(left.height(w), right.height(w));
  [left, right].forEach((side, i) => {
    const x = PAD + i * (w + GAP);
    card(ctx, x, y, w, h);
    const hh = cardHead(ctx, x, y, w, side.head);
    side.draw(x, y + hh, w);
  });
  return y + h + GAP;
}

function fullCard(ctx, y, head, height, draw) {
  const h = height;
  card(ctx, PAD, y, INNER, h);
  const hh = cardHead(ctx, PAD, y, INNER, head);
  draw(PAD, y + hh, INNER);
  return y + h + GAP;
}

function emptyNote(ctx, text, x, y, w) {
  txt(ctx, text, x + 18, y + 22, { size: 13, color: C.mut, max: w - 36 });
}

// Ranked list rows: { pos | avatar, name, sub, value, valueColor, pct, barColor, mark? }.
function rankRows(ctx, rows, x, y, w) {
  rows.forEach((r, i) => {
    const ry = y + i * 42;
    const cy = ry + 16;
    if (r.avatar) {
      ctx.fillStyle = '#F1F2F5';
      ctx.beginPath(); ctx.arc(x + 32, cy, 14, 0, Math.PI * 2); ctx.fill();
      txt(ctx, r.avatar, x + 32, cy + 4.5, { size: 11, weight: 750, color: C.ink2, align: 'center' });
    } else {
      ctx.fillStyle = r.posBg;
      ctx.beginPath(); ctx.arc(x + 32, cy, 13, 0, Math.PI * 2); ctx.fill();
      txt(ctx, String(i + 1), x + 32, cy + 4.5, { size: 12.5, weight: 800, color: r.posColor, align: 'center' });
    }
    const nameW = w - 56 - 150 - 78;
    txt(ctx, r.name, x + 56, cy - 1, { size: 14, weight: 700, max: nameW });
    txt(ctx, r.sub, x + 56, cy + 15, { size: 11.5, color: C.mut, max: nameW });
    const bx = x + w - 150 - 78;
    bar(ctx, bx, cy - 4, 140, 8, r.pct, r.barColor);
    if (r.mark != null) {
      ctx.fillStyle = C.ink;
      ctx.fillRect(bx + (140 * r.mark) / 100 - 1, cy - 8, 2, 16);
    }
    txt(ctx, r.value, x + w - 18, cy + 5, { size: 14.5, weight: 800, color: r.valueColor, align: 'right' });
  });
}

function footer(ctx, y, left, right) {
  ctx.strokeStyle = '#D7DAE2';
  ctx.beginPath(); ctx.moveTo(PAD, y + 4.5); ctx.lineTo(W - PAD, y + 4.5); ctx.stroke();
  txt(ctx, left, PAD, y + 28, { size: 12, weight: 650, color: C.ink2 });
  txt(ctx, right, W - PAD, y + 28, { size: 12, color: C.mut, align: 'right', max: 560 });
  return y + 48;
}

// Draws on a tall scratch canvas, then crops to the height actually used.
async function render(draw) {
  if (typeof document === 'undefined') throw new Error('PNG export runs in the browser only.');
  try { await document.fonts?.ready; } catch { /* use whatever font is loaded */ }
  FONT = getComputedStyle(document.body).fontFamily || FONT;
  const scratch = document.createElement('canvas');
  scratch.width = W * SCALE;
  scratch.height = 4200 * SCALE;
  const ctx = scratch.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, 4200);
  const height = Math.ceil(Math.min(4200, draw(ctx)));
  const out = document.createElement('canvas');
  out.width = W * SCALE;
  out.height = height * SCALE;
  out.getContext('2d').drawImage(scratch, 0, 0, out.width, out.height, 0, 0, out.width, out.height);
  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not build the PNG.'))), 'image/png'));
}

// "2026-12-01 → 2026-12-09 · Dhaka days", or "All time".
export function rangeText(range) {
  if (!range?.from || !range?.to) return 'All time';
  return `${range.from === range.to ? range.from : `${range.from} → ${range.to}`} · Dhaka days`;
}

export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Hub report ----------

// opts: { report, zone, league, layerScoped, rescScoped, rangeText, generatedAt, opsParts, feedbackColor }
export function hubReportPng({ report, zone, league, layerScoped = [], rescScoped = [], rangeText, generatedAt, opsParts, feedbackColor }) {
  return render((ctx) => {
    const o = report.overall;
    const zoneCards = [...report.zones, { zone: 'All', ...report.overall }];
    const timed = report.zones.filter((z) => z.medianResponseHours != null && z.total > 0).sort((a, b) => a.medianResponseHours - b.medianResponseHours);
    const slowest = timed.length > 1 ? timed[timed.length - 1] : null;
    const mostPending = [...report.zones].sort((a, b) => b.pending.count - a.pending.count)[0];
    const scope = zone === 'All Zones' ? 'All zones' : `${zone} (hub lists)`;

    let y = pageHeader(ctx, 28, { icon: 'hub', tone: 'blue', title: 'Hub report', rangeText, scopeText: scope, generatedAt });

    const segs = report.total === 0 ? [{ t: 'No issues in this range.' }] : [
      { t: 'Hubs answered ' }, { t: fmtPct(o.responded.pct), b: true }, { t: ` of ${fmtN(report.total)} issues at some layer, with a median first reply of ` }, { t: hrs(o.medianResponseHours), b: true }, { t: '. Hub in-charges answered ' }, { t: fmtPct(o.layer1.pct), b: true }, { t: ' at Layer 1.' },
      ...(slowest ? [{ t: ' ' }, { t: `${slowest.zone} is slowest`, b: true, color: C.warn }, { t: ` at ${hrs(slowest.medianResponseHours)}.` }] : []),
      ...(o.pending.count > 0 ? [{ t: ' ' }, { t: `${fmtN(o.pending.count)} issues are still pending`, b: true, color: C.bad }, { t: `${mostPending?.pending.count ? `, ${fmtN(mostPending.pending.count)} of them in ${mostPending.zone}` : ''}.` }] : []),
    ];
    y = summaryCard(ctx, y, segs);

    y = kpiRow(ctx, y, [
      { icon: 'escalation', tone: 'blue', label: 'Issues in range', value: fmtN(report.total), pct: 100, note: report.zones.map((z) => `${z.zone} ${fmtN(z.total)}`).join(' · ') },
      { icon: 'resolved', tone: 'green', label: 'Answered', value: fmtPct(o.responded.pct), pct: o.responded.pct, note: `any layer · median ${hrs(o.medianResponseHours)}` },
      { icon: 'hub', tone: 'blue', label: 'Layer 1', value: fmtPct(o.layer1.pct), pct: o.layer1.pct, note: `in-charge · median ${hrs(o.medianLayer1Hours)}` },
      { icon: 'target', tone: 'green', label: 'Completed', value: fmtN(o.completed.count), pct: o.completed.pct, note: `${fmtPct(o.completed.pct)} · Ops Completed` },
      { icon: 'sla', tone: 'violet', label: 'Open', value: fmtN(o.open.count), pct: o.open.pct, note: `${fmtPct(o.open.pct)} · not Closed` },
      { icon: 'breach', tone: 'red', label: 'Pending', value: fmtN(o.pending.count), pct: o.pending.pct, note: `${fmtPct(o.pending.pct)} · Pending + Critical`, alert: o.pending.count > 0 },
    ]);

    // Zone cards
    {
      const w = (INNER - 3 * 12) / 4;
      const h = 204;
      zoneCards.forEach((z, i) => {
        const x = PAD + i * (w + 12);
        card(ctx, x, y, w, h);
        const pw = zonePill(ctx, z.zone, x + 16, y + 16);
        txt(ctx, `${fmtN(z.total)} issues`, x + 16 + pw + 8, y + 32, { size: 12, color: C.mut, max: w - 32 - pw - 8 - 72 });
        const rank = z.zone === 'All' ? '' : timed.length > 1 && timed[0].zone === z.zone ? 'Fastest' : timed.length > 1 && timed[timed.length - 1].zone === z.zone ? 'Slowest' : '';
        if (rank) {
          font(ctx, 750, 11);
          const rw = ctx.measureText(rank).width + 16;
          pill(ctx, rank, x + w - 16 - rw, y + 17, { size: 11, bg: rank === 'Fastest' ? '#E3F6EC' : '#FDE6E1', color: rank === 'Fastest' ? C.good : C.bad });
        }
        txt(ctx, 'Answered (any layer)', x + 16, y + 66, { size: 12, weight: 650, color: C.mut, max: w - 32 - 70 });
        txt(ctx, fmtPct(z.responded.pct), x + w - 16, y + 70, { size: 24, weight: 800, align: 'right' });
        bar(ctx, x + 16, y + 80, w - 32, 7, z.responded.pct, ZONE_LOOK[z.zone]?.color || TONE.slate);
        const cols = [['Median', hrs(z.medianResponseHours)], ['Average', hrs(z.avgResponseHours)], ['Layer 1', fmtPct(z.layer1.pct)], ['Open', fmtN(z.open.count)]];
        const cw = (w - 32) / cols.length;
        cols.forEach(([label, value], j) => {
          const cx = x + 16 + j * cw;
          txt(ctx, label, cx, y + 116, { size: 11, color: C.mut, max: cw - 4 });
          txt(ctx, value, cx, y + 136, { size: 14, weight: 750, max: cw - 4 });
        });
        stack(ctx, x + 16, y + 154, w - 32, 9, opsParts.map((p) => ({ count: z[p.key].count, color: p.color })), z.total);
        rich(ctx, [
          { t: `${fmtN(z.completed.count)}`, b: true, color: C.good }, { t: ' done · ' },
          { t: `${fmtN(z.inProgress.count)}`, b: true, color: C.blue }, { t: ' in prog. · ' },
          { t: `${fmtN(z.pending.count)}`, b: true, color: C.warn }, { t: ' pending' },
        ], x + 16, y + 170, w - 32, { size: 11.5, lh: 16 });
      });
      y += h + GAP;
    }

    // Fastest / slowest hubs
    const top = league.top.slice(0, LIST_MAX);
    const bottom = league.bottom.slice(0, LIST_MAX);
    const max = Math.max(...top.map((h) => h.medianResponseHours || 0), ...bottom.map((h) => h.medianResponseHours || 0), 0.1);
    const zoneSub = zone === 'All Zones' ? '' : ` · ${zone}`;
    const rankSide = (title, icon, tone, list, good) => ({
      head: { icon, tone, title, sub: `Median first reply · ${league.minVolume}+ issues${zoneSub}` },
      height: () => 68 + Math.max(1, list.length) * 42 + 14,
      draw: (x, yy, w) => {
        if (!list.length) { emptyNote(ctx, `No hub has ${league.minVolume}+ issues with an answer here.`, x, yy, w); return; }
        rankRows(ctx, list.map((h, i) => ({
          name: h.hub,
          sub: `${h.zone || '—'} · ${fmtN(h.total)} · ${fmtPct(h.responded.pct)} answered · L1 ${fmtPct(h.layer1.pct)}`,
          value: hrs(h.medianResponseHours),
          valueColor: good ? C.ink : C.bad,
          pct: ((h.medianResponseHours || 0) / max) * 100,
          barColor: good ? C.goodBar : C.badBar,
          posBg: good ? (i < 3 ? '#FFF1B8' : '#E3F6EC') : '#FDE6E1',
          posColor: good ? (i < 3 ? '#8A6400' : C.good) : C.bad,
        })), x, yy, w);
      },
    });
    y = twoCards(ctx, y, rankSide(`Fastest hubs · top ${LIST_MAX}`, 'resolved', 'green', top, true), rankSide(`Slowest hubs · top ${LIST_MAX}`, 'sla', 'red', bottom, false));

    // KAM feedback / re-escalated
    const fbItems = o.feedback.map((f, i) => ({ label: f.label, color: feedbackColor(f.label, i), text: `${fmtN(f.count)} · ${fmtPct(f.pct)}` }));
    const resc = rescScoped.filter((h) => h.reescalated.count > 0).slice(0, LIST_MAX);
    const rescMax = Math.max(...resc.map((h) => h.reescalated.count), 1);
    y = twoCards(ctx, y, {
      head: { icon: 'feedback', tone: 'violet', title: 'KAM feedback', sub: "Share of each zone's issues" },
      height: (w) => 68 + zoneCards.length * 32 + 8 + legend(ctx, fbItems, 0, 0, w - 36, { draw: false }) + 14,
      draw: (x, yy, w) => {
        zoneCards.forEach((z, i) => {
          const ry = yy + i * 32;
          txt(ctx, z.zone, x + 18, ry + 15, { size: 13, weight: 750 });
          stack(ctx, x + 64, ry + 4, w - 64 - 70, 13, z.feedback.map((f, j) => ({ count: f.count, color: feedbackColor(f.label, j) })), z.total);
          txt(ctx, fmtN(z.total), x + w - 18, ry + 15, { size: 13, weight: 650, color: C.ink2, align: 'right' });
        });
        legend(ctx, fbItems, x + 18, yy + zoneCards.length * 32 + 8, w - 36);
      },
    }, {
      head: { icon: 'followup', tone: 'amber', title: 'Re-escalated most', sub: "Raised again or linked to an earlier issue" },
      height: () => 68 + Math.max(1, resc.length) * 42 + 14,
      draw: (x, yy, w) => {
        if (!resc.length) { emptyNote(ctx, 'No re-escalated issues in this scope.', x, yy, w); return; }
        rankRows(ctx, resc.map((h) => ({
          name: h.hub, sub: `${h.zone || '—'} · ${fmtN(h.total)} issues`,
          value: `${fmtN(h.reescalated.count)} · ${fmtPct(h.reescalated.pct)}`, valueColor: C.ink,
          pct: (h.reescalated.count / rescMax) * 100, barColor: C.warnBar, posBg: '#FFF1DA', posColor: C.warn,
        })), x, yy, w);
      },
    });

    // Where answers stop
    const rows = layerScoped.slice(0, TABLE_MAX);
    y = fullCard(ctx, y, {
      icon: 'layers', tone: 'red', title: 'Where answers stop',
      sub: `No answer at each layer · ${layerScoped.length > TABLE_MAX ? `top ${TABLE_MAX} of ${fmtN(layerScoped.length)} hubs, ` : ''}most Layer 1 gaps first · darker = larger share`,
    }, 68 + 30 + Math.max(1, rows.length) * 36 + 14, (x, yy, w) => {
      const cols = [x + 18, x + 330, x + 430, x + 520, x + 680, x + 840];
      ['Hub', 'Zone', 'Issues', 'Layer 1', 'Layer 2', 'Layer 3'].forEach((label, i) => {
        txt(ctx, label.toUpperCase(), i >= 3 ? cols[i] + 70 : i === 2 ? cols[i] + 50 : cols[i], yy + 14, { size: 11, weight: 750, color: C.mut, spacing: 0.6, align: i >= 3 ? 'center' : i === 2 ? 'right' : 'left' });
      });
      ctx.fillStyle = C.line;
      ctx.fillRect(x + 18, yy + 24, w - 36, 1);
      if (!rows.length) { emptyNote(ctx, 'No hubs in this zone scope.', x, yy + 30, w); return; }
      rows.forEach((h, r) => {
        const ry = yy + 30 + r * 36;
        txt(ctx, h.hub, cols[0], ry + 22, { size: 13.5, weight: 700, max: 300 });
        zonePill(ctx, h.zone, cols[1], ry + 6);
        txt(ctx, fmtN(h.total), cols[2] + 50, ry + 22, { size: 13.5, weight: 650, align: 'right' });
        ['layer1', 'layer2', 'layer3'].forEach((k, i) => {
          const [bg, fg] = HEAT[heatLevel(h[k].pct)];
          ctx.fillStyle = bg;
          rrect(ctx, cols[3 + i], ry + 5, 140, 24, 7);
          ctx.fill();
          txt(ctx, `${fmtN(h[k].count)} · ${fmtPct(h[k].pct)}`, cols[3 + i] + 70, ry + 22, { size: 12.5, weight: 650, color: fg, align: 'center' });
        });
      });
    });

    return footer(ctx, y, 'CarryBee Issue Escalation Tracker · Hub report', 'First reply = raised → first layer answer · median = middle value · archived issues left out');
  });
}

// ---------- Ops-KAM report ----------

// opts: { report, league, sourceLabel, rangeText, generatedAt, stages, validationColor }
export function opsKamReportPng({ report, league, sourceLabel, rangeText, generatedAt, stages, validationColor }) {
  return render((ctx) => {
    const o = report.overall;
    const counts = (s) => ({ ...s.detail, resolved: s.resolved ?? 0, notResolved: s.notResolved ?? 0 });
    const st = counts(o);
    const zoneCards = [...report.zones, { zone: 'All', ...report.overall }];
    const slowZone = [...report.zones].filter((z) => z.medianPickMins != null).sort((a, b) => b.medianPickMins - a.medianPickMins)[0];
    const allSources = sourceLabel === 'All sources';

    let y = pageHeader(ctx, 28, { icon: 'kam', tone: 'amber', title: 'Ops-KAM report', rangeText, scopeText: allSources ? 'All sources (HUB, IR, Central Sort, TNL)' : `Source: ${sourceLabel}`, generatedAt });

    const segs = report.total === 0 ? [{ t: `No ops issues in this range${allSources ? '' : ` for ${sourceLabel}`}.` }] : [
      { t: 'KAMs picked ' }, { t: fmtPct(o.picked.pct), b: true }, { t: ` of ${fmtN(o.due ?? report.total)} ${allSources ? '' : `${sourceLabel} `}issues due, with a median pick of ` }, { t: mins(o.medianPickMins), b: true },
      ...(o.medianPickMins == null ? [] : o.medianPickMins <= PICK_WINDOW_MIN ? [{ t: ` (inside the ${PICK_WINDOW_MIN}-minute target)` }] : [{ t: ' (' }, { t: `over the ${PICK_WINDOW_MIN}-minute target`, b: true, color: C.bad }, { t: ')' }]),
      { t: '. ' }, { t: fmtPct(o.closed.pct), b: true }, { t: ' are closed.' },
      ...(st.raised > 0 ? [{ t: ' ' }, { t: `${fmtN(st.raised)} still wait to be picked`, b: true, color: C.bad }, { t: `${slowZone && report.zones.length > 1 ? `; ${slowZone.zone} picks slowest at ${mins(slowZone.medianPickMins)}` : ''}.` }] : []),
    ];
    if (report.noKam > 0) segs.push({ t: ` ${fmtN(report.noKam)} ${report.noKam === 1 ? 'issue' : 'issues'} with no KAM ${report.noKam === 1 ? 'is' : 'are'} left out.` });
    y = summaryCard(ctx, y, segs);

    y = kpiRow(ctx, y, [
      { icon: 'escalation', tone: 'amber', label: 'Issues raised', value: fmtN(report.total), pct: 100, note: report.zones.map((z) => `${z.zone} ${fmtN(z.total)}`).join(' · ') },
      { icon: 'pick', tone: 'blue', label: 'Picked', value: fmtPct(o.picked.pct), pct: o.picked.pct, note: `${fmtN(o.picked.count)} · median ${mins(o.medianPickMins)}` },
      { icon: 'resolved', tone: 'green', label: 'Closed', value: fmtPct(o.closed.pct), pct: o.closed.pct, note: `${fmtN(st.resolved)} resolved · ${fmtN(st.notResolved)} not` },
      { icon: 'feedback', tone: 'violet', label: 'Feedback given', value: fmtPct(o.coverage.feedback.pct), pct: o.coverage.feedback.pct, note: `${fmtN(o.coverage.feedback.given)} of ${fmtN(o.coverage.eligible)} picked` },
      { icon: 'breach', tone: 'red', label: 'Waiting to pick', value: fmtN(st.raised), pct: report.total ? (st.raised / report.total) * 100 : 0, note: o.detail.notDue ? `${fmtN(o.detail.notDue)} after 20:00, due 10:00` : 'Raised, not picked yet', alert: st.raised > 0 },
    ]);

    // Where the issues are now
    const stageItems = stages.map((s) => ({ label: s.label, color: s.color, text: `${fmtN(st[s.key] || 0)} · ${fmtPct(report.total ? Math.round(((st[s.key] || 0) / report.total) * 1000) / 10 : null)}` }));
    y = fullCard(ctx, y, { icon: 'layers', tone: 'slate', title: 'Where the issues are now', sub: `${fmtN(report.total)} issues by current status` },
      68 + 30 + 10 + legend(ctx, stageItems, 0, 0, INNER - 36, { draw: false }) + 14, (x, yy, w) => {
        stack(ctx, x + 18, yy, w - 36, 30, stages.map((s) => ({ count: st[s.key] || 0, color: s.color, inBar: report.total && (st[s.key] / report.total) >= 0.08 ? fmtN(st[s.key]) : null })), report.total);
        legend(ctx, stageItems, x + 18, yy + 40, w - 36);
      });

    // Zone cards
    {
      const w = (INNER - 3 * 12) / 4;
      const h = 232;
      const target = (x, yy, cw, { label, sub, value, ok, pct, note }) => {
        txt(ctx, label, x + 16, yy + 14, { size: 12.5, weight: 700, color: C.ink2 });
        txt(ctx, sub, x + 16, yy + 30, { size: 11, color: C.mut });
        txt(ctx, value, x + cw - 16, yy + 22, { size: 19, weight: 800, color: ok == null ? C.ink : ok ? C.good : C.bad, align: 'right' });
        bar(ctx, x + 16, yy + 40, cw - 32, 7, pct, pct >= 80 ? C.goodBar : pct >= 50 ? C.warnBar : C.badBar);
        txt(ctx, note, x + 16, yy + 63, { size: 11, color: C.mut, max: cw - 32 });
      };
      zoneCards.forEach((z, i) => {
        const x = PAD + i * (w + 12);
        const zs = counts(z);
        card(ctx, x, y, w, h);
        const pw = zonePill(ctx, z.zone, x + 16, y + 16);
        const kw = txt(ctx, `${fmtPct(z.picked.pct)} picked`, x + w - 16, y + 32, { size: 12, weight: 700, color: C.ink2, align: 'right' });
        txt(ctx, `${fmtN(z.total)} issues`, x + 16 + pw + 8, y + 32, { size: 12, color: C.mut, max: w - 32 - pw - 16 - kw });
        target(x, y + 50, w, { label: 'Median pick', sub: `target ${PICK_WINDOW_MIN} min`, value: mins(z.medianPickMins), ok: z.medianPickMins == null ? null : z.medianPickMins <= PICK_WINDOW_MIN, pct: z.pickOnTime?.pct, note: `${fmtPct(z.pickOnTime?.pct)} inside ${PICK_WINDOW_MIN} min · avg ${mins(z.avgPickMins)}` });
        target(x, y + 126, w, { label: 'Median close', sub: `target ${RESOLVE_WINDOW_H} h`, value: hrs(z.medianCloseHours), ok: z.medianCloseHours == null ? null : z.medianCloseHours <= RESOLVE_WINDOW_H, pct: z.closeOnTime?.pct, note: `${fmtPct(z.closeOnTime?.pct)} inside ${RESOLVE_WINDOW_H} h · avg ${hrs(z.avgCloseHours)}` });
        rich(ctx, [
          { t: 'Open ' }, { t: fmtN(z.open.count), b: true }, { t: ': ' },
          { t: fmtN(zs.raised), b: true, color: C.warn }, { t: ' to pick · ' },
          { t: fmtN(zs.picked), b: true, color: C.blue }, { t: ' picked' },
        ], x + 16, y + 202, w - 32, { size: 11.5, lh: 16 });
      });
      y += h + GAP;
    }

    // Validation / coverage
    const valItems = o.validation.map((v) => ({ label: v.label, color: validationColor[v.label] || '#5A5F6E', text: `${fmtN(v.count)} · ${fmtPct(v.pct)}` }));
    const meter = (x, yy, pct) => {
      const tone = pct == null ? C.track : pct >= 85 ? C.goodBar : pct >= 60 ? C.warnBar : C.badBar;
      bar(ctx, x, yy - 5, 74, 7, pct, tone);
      txt(ctx, fmtPct(pct), x + 82, yy + 3, { size: 12.5, weight: 700 });
    };
    y = twoCards(ctx, y, {
      head: { icon: 'shield', tone: 'green', title: 'Validation', sub: "KAM verdict · share of the zone's issues" },
      height: (w) => 68 + zoneCards.length * 32 + 8 + legend(ctx, valItems, 0, 0, w - 36, { draw: false }) + 14,
      draw: (x, yy, w) => {
        zoneCards.forEach((z, i) => {
          const ry = yy + i * 32;
          txt(ctx, z.zone, x + 18, ry + 15, { size: 13, weight: 750 });
          stack(ctx, x + 64, ry + 4, w - 64 - 70, 13, z.validation.map((v) => ({ count: v.count, color: validationColor[v.label] || '#5A5F6E' })), z.total);
          txt(ctx, fmtN(z.total), x + w - 18, ry + 15, { size: 13, weight: 650, color: C.ink2, align: 'right' });
        });
        legend(ctx, valItems, x + 18, yy + zoneCards.length * 32 + 8, w - 36);
      },
    }, {
      head: { icon: 'audit', tone: 'violet', title: 'Feedback and validation coverage', sub: 'Of issues past Raised' },
      height: () => 68 + 28 + zoneCards.length * 34 + 14,
      draw: (x, yy, w) => {
        const cx = [x + 18, x + 150, x + 190, x + w - 18 - 130];
        txt(ctx, 'ZONE', cx[0], yy + 12, { size: 11, weight: 750, color: C.mut, spacing: 0.6 });
        txt(ctx, 'PICKED', cx[1], yy + 12, { size: 11, weight: 750, color: C.mut, spacing: 0.6, align: 'right' });
        txt(ctx, 'FEEDBACK', cx[2], yy + 12, { size: 11, weight: 750, color: C.mut, spacing: 0.6 });
        txt(ctx, 'VALIDATION', cx[3], yy + 12, { size: 11, weight: 750, color: C.mut, spacing: 0.6 });
        ctx.fillStyle = C.line;
        ctx.fillRect(x + 18, yy + 22, w - 36, 1);
        zoneCards.forEach((z, i) => {
          const ry = yy + 28 + i * 34;
          zonePill(ctx, z.zone, cx[0], ry + 5);
          txt(ctx, fmtN(z.coverage.eligible), cx[1], ry + 21, { size: 13.5, weight: 650, align: 'right' });
          meter(cx[2], ry + 17, z.coverage.feedback.pct);
          meter(cx[3], ry + 17, z.coverage.validation.pct);
        });
      },
    });

    // Fastest / slowest KAMs
    const top = league.top.slice(0, LIST_MAX);
    const bottom = league.bottom.slice(0, LIST_MAX);
    const max = Math.max(PICK_WINDOW_MIN * 1.25, ...top.map((k) => k.medianPickMins || 0), ...bottom.map((k) => k.medianPickMins || 0));
    const kamSide = (title, icon, tone, list) => ({
      head: { icon, tone, title, sub: `Median time to pick · ${league.minVolume}+ issues · line = ${PICK_WINDOW_MIN} min` },
      height: () => 68 + Math.max(1, list.length) * 42 + 14,
      draw: (x, yy, w) => {
        if (!list.length) { emptyNote(ctx, `No KAM has ${league.minVolume}+ picked issues here.`, x, yy, w); return; }
        rankRows(ctx, list.map((k) => {
          const ok = k.medianPickMins != null && k.medianPickMins <= PICK_WINDOW_MIN;
          return {
            avatar: initials(k.kam), name: k.kam, sub: `${fmtN(k.total)} issues · ${fmtPct(k.picked.pct)} picked`,
            value: mins(k.medianPickMins), valueColor: ok ? C.good : C.bad,
            pct: ((k.medianPickMins || 0) / max) * 100, barColor: ok ? C.goodBar : C.badBar, mark: (PICK_WINDOW_MIN / max) * 100,
          };
        }), x, yy, w);
      },
    });
    y = twoCards(ctx, y, kamSide(`Fastest KAMs · top ${LIST_MAX}`, 'resolved', 'green', top), kamSide(`Slowest KAMs · top ${LIST_MAX}`, 'sla', 'red', bottom));

    return footer(ctx, y, 'CarryBee Issue Escalation Tracker · Ops-KAM report', `Pick target ${PICK_WINDOW_MIN} min · close target ${RESOLVE_WINDOW_H} h · median = middle value`);
  });
}

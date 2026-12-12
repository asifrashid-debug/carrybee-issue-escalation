// Pure builder for the scheduled auto-report email (Hub Report + Ops-KAM Report in one
// message). No I/O — unit-tested in tests/autoReportEmail.mjs. Email HTML must be
// self-contained (Gmail strips <style> blocks), so every style is inline.
import { rankHubs } from './hubReport.mjs';
import { rankKams } from './opsKamReport.mjs';
import { formatDhaka } from './time.js';

const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const cnt = (s) => (s ? `${s.count} (${s.pct == null ? '—' : s.pct}%)` : '—');
const hrs = (v) => (v == null ? '—' : `${v}h`);
const mins = (v) => (v == null ? '—' : `${v}m`);

const TH = 'background:#f7f8fa;color:#5f6878;font-weight:600;text-align:left;padding:6px 10px;border:1px solid #e3e6eb;white-space:nowrap;';
const TD = 'padding:6px 10px;border:1px solid #e3e6eb;white-space:nowrap;font-variant-numeric:tabular-nums;';

function table(headers, rows) {
  const head = headers.map((h) => `<th style="${TH}">${esc(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c) => `<td style="${TD}">${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;width:100%;font-size:13px;font-family:Arial,sans-serif;">`
    + `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function emptyRow(colSpan, text) {
  return `<tr><td colspan="${colSpan}" style="${TD} color:#5f6878;">${esc(text)}</td></tr>`;
}

function tableOrEmpty(headers, rows, emptyText) {
  if (!rows.length) {
    const head = headers.map((h) => `<th style="${TH}">${esc(h)}</th>`).join('');
    return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;width:100%;font-size:13px;font-family:Arial,sans-serif;">`
      + `<thead><tr>${head}</tr></thead><tbody>${emptyRow(headers.length, emptyText)}</tbody></table>`;
  }
  return table(headers, rows);
}

const section = (title) => `<h2 style="font-size:16px;margin:26px 0 4px;font-family:Georgia,serif;font-weight:600;color:#1d2330;">${esc(title)}</h2>`;
const note = (text) => `<p style="font-size:12px;color:#5f6878;margin:0 0 8px;">${esc(text)}</p>`;

// { hubReport, opsKamReport } = the two built reports; rangeLabel describes the window
// (e.g. "Today so far · 00:00 → 14:00 Dhaka"); appUrl = absolute base for admin links.
export function buildAutoReportEmail({ hubReport, opsKamReport, rangeLabel, appUrl = '', now = new Date() }) {
  const hub = hubReport || {};
  const ops = opsKamReport || {};
  const overall = hub.overall || {};
  const opsOverall = ops.overall || {};
  const league = rankHubs(hub.hubs || []);
  const kamLeague = rankKams(ops.kams || []);
  const zoneCards = (hub.total ?? 0) === 0 ? [] : [...(hub.zones || []), { zone: 'All', ...(hub.overall || {}) }];
  const opsZones = (ops.total ?? 0) === 0 ? [] : [...(ops.zones || []), { zone: 'All', ...(ops.overall || {}) }];
  const generated = formatDhaka(now.toISOString());
  const subject = `CarryBee auto report · ${rangeLabel} · ${generated}`;

  const hubKpis = table(
    ['Metric', 'Value', 'Detail'],
    [
      ['Issues in range', String(hub.total ?? 0), 'non-archived'],
      ['Answered (any layer)', cnt(overall.responded), `avg ${hrs(overall.avgResponseHours)} · median ${hrs(overall.medianResponseHours)}`],
      ['Hub in-charge (Layer 1)', cnt(overall.layer1), `avg ${hrs(overall.avgLayer1Hours)} · median ${hrs(overall.medianLayer1Hours)}`],
      ['Open', cnt(overall.open), 'issue not Closed'],
      ['Completed', cnt(overall.completed), 'ops_status Completed'],
      ['Pending', cnt(overall.pending), 'Pending + Critical'],
    ],
  );
  const hubZones = tableOrEmpty(
    ['Zone', 'Issues', 'Answered (any layer)', 'Layer 1', 'Median response', 'Completed', 'Pending'],
    zoneCards.map((z) => [z.zone, String(z.total ?? 0), z.responded?.pct == null ? '—' : `${z.responded.pct}%`,
      z.layer1?.pct == null ? '—' : `${z.layer1.pct}%`,
      hrs(z.medianResponseHours), cnt(z.completed), cnt(z.pending)]),
    'No issues in range.',
  );
  const hubTop = tableOrEmpty(
    ['Rank', 'Hub', 'Zone', 'Issues', 'Median response'],
    league.top.slice(0, 5).map((h, i) => [String(i + 1), h.hub, h.zone || '—', String(h.total), hrs(h.medianResponseHours)]),
    `No hub qualifies yet (needs ${league.minVolume}+ issues with a response).`,
  );

  const opsKpis = table(
    ['Metric', 'Value', 'Detail'],
    [
      ['Issues in range', String(ops.total ?? 0), ops.noKam ? `ops issues with a KAM · ${ops.noKam} with no KAM left out` : 'ops issues with a KAM'],
      ['Picked', cnt(opsOverall.picked), `avg ${mins(opsOverall.avgPickMins)} · median ${mins(opsOverall.medianPickMins)}`],
      ['Closed', cnt(opsOverall.closed), `Resolved + Not Resolved · median ${hrs(opsOverall.medianCloseHours)}`],
      ['Feedback coverage', cnt(opsOverall.coverage?.feedback), 'eligible = picked or later'],
    ],
  );
  const opsZoneRows = tableOrEmpty(
    ['Zone', 'Issues', 'Picked', 'Median pick', 'Closed', 'Median close'],
    opsZones.map((z) => [z.zone, String(z.total ?? 0), cnt(z.picked), mins(z.medianPickMins),
      cnt(z.closed), hrs(z.medianCloseHours)]),
    'No ops issues in range.',
  );
  const opsTop = tableOrEmpty(
    ['Rank', 'KAM', 'Issues', 'Median pick'],
    kamLeague.top.slice(0, 5).map((k, i) => [String(i + 1), k.kam, String(k.total), mins(k.medianPickMins)]),
    `No KAM qualifies yet (needs ${kamLeague.minVolume}+ issues with a pick time).`,
  );

  const adminLink = appUrl
    ? `<p style="font-size:13px;margin:18px 0 0;">Open the full reports: `
      + `<a href="${esc(appUrl)}/admin">Admin → Hub Report &amp; Ops-KAM Report</a></p>`
    : '';

  const html = `<div style="font-family:Arial,sans-serif;color:#1d2330;max-width:760px;">`
    + `<p style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#5f6878;margin:0 0 4px;">CarryBee Issue Tracker · auto report</p>`
    + `<h1 style="font-family:Georgia,serif;font-weight:400;font-size:26px;margin:0;">Hub + Ops-KAM report</h1>`
    + `<p style="font-size:13px;color:#5f6878;margin:4px 0 0;">${esc(rangeLabel)} · generated ${esc(generated)} (Dhaka)</p>`
    + section('Hub report')
    + note('Count · percentage of issues in range. Median = middle value — half faster, half slower.')
    + hubKpis
    + `<div style="height:12px"></div>` + hubZones
    + `<p style="font-size:13px;font-weight:600;margin:14px 0 6px;">Top 5 hubs by median first response</p>` + hubTop
    + section('Ops-KAM report')
    + note('Raise → pick 30 min window · raise → close 24 h window. Median = middle value — half faster, half slower.')
    + opsKpis
    + `<div style="height:12px"></div>` + opsZoneRows
    + `<p style="font-size:13px;font-weight:600;margin:14px 0 6px;">Top 5 KAMs by median time-to-pick</p>` + opsTop
    + adminLink
    + `<p style="font-size:12px;color:#5f6878;margin:18px 0 0;">Sent automatically every 2 hours, 10:00–20:00 Dhaka. Archived issues excluded.</p>`
    + `</div>`;

  const text = [
    `CarryBee auto report — ${rangeLabel}`,
    `Generated ${generated} (Dhaka)`,
    '',
    `HUB REPORT — ${hub.total ?? 0} issues`,
    `Answered (any layer) ${cnt(overall.responded)} · median ${hrs(overall.medianResponseHours)} · Layer 1 ${cnt(overall.layer1)} · Open ${cnt(overall.open)} · Completed ${cnt(overall.completed)} · Pending ${cnt(overall.pending)}`,
    ...zoneCards.map((z) => `  ${z.zone}: ${z.total ?? 0} issues · answered ${z.responded?.pct == null ? '—' : `${z.responded.pct}%`} · Layer 1 ${z.layer1?.pct == null ? '—' : `${z.layer1.pct}%`} · median ${hrs(z.medianResponseHours)}`),
    'Top hubs by median first response:',
    ...(league.top.slice(0, 5).length
      ? league.top.slice(0, 5).map((h, i) => `  ${i + 1}. ${h.hub} (${h.zone || '—'}) — ${h.total} issues, median ${hrs(h.medianResponseHours)}`)
      : [`  none qualified (needs ${league.minVolume}+ issues with a response)`]),
    '',
    `OPS-KAM REPORT — ${ops.total ?? 0} issues`,
    `Picked ${cnt(opsOverall.picked)} · median pick ${mins(opsOverall.medianPickMins)} · Closed ${cnt(opsOverall.closed)} · median close ${hrs(opsOverall.medianCloseHours)}`,
    ...opsZones.map((z) => `  ${z.zone}: ${z.total ?? 0} issues · picked ${cnt(z.picked)} · median pick ${mins(z.medianPickMins)}`),
    'Top KAMs by median time-to-pick:',
    ...(kamLeague.top.slice(0, 5).length
      ? kamLeague.top.slice(0, 5).map((k, i) => `  ${i + 1}. ${k.kam} — ${k.total} issues, median pick ${mins(k.medianPickMins)}`)
      : [`  none qualified (needs ${kamLeague.minVolume}+ issues with a pick time)`]),
    '',
    appUrl ? `Full reports: ${appUrl}/admin` : 'Full reports: Admin → Hub Report / Ops-KAM Report',
    'Sent automatically every 2 hours, 10:00–20:00 Dhaka. Archived issues excluded.',
  ].join('\n');

  return { subject, text, html };
}

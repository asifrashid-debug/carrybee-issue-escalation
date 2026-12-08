'use client';
import { useEffect, useMemo, useState } from 'react';
import { fmtN, fmtH, fmtPct } from '../../components/cw/format';
import { formatDhaka } from '../../lib/time';
import { REPORT_ZONES, filterHubsByZone, rankHubs } from '../../lib/hubReport.mjs';
import { rankKams } from '../../lib/opsKamReport.mjs';
import { PageTitle } from '../../components/cw/Tile';
import HubHealthPanel from '../../components/HubHealthPanel';

const TABS = [
  { key: 'hubs', label: 'Hub Master' },
  { key: 'cats', label: 'Category Master' },
  { key: 'users', label: 'Users & RBAC' },
  { key: 'sla', label: 'SLA & Policy' },
  { key: 'kam', label: 'KAM Funnel' },
  { key: 'report', label: 'Hub Report' },
  { key: 'opskam', label: 'Ops-KAM Report' },
  { key: 'archive', label: 'Data Archive' },
];
const SHEET_LINK_DEFAULT = 'https://docs.google.com/spreadsheets/d/1YBOhdN5r6dPFfYg19ebSEsu0I0_cusZ-HrWVAgbm6UE/edit';
const CHANGE_FIELD_LABEL = { added: 'Added', kam_name: 'KAM', business_name: 'Name', is_active: 'Active' };
const PRI_BY_TYPE = { Critical: ['P1', 'pill p-crit'], Urgent: ['P2', 'pill p-urg'], Regular: ['P3', 'pill p-reg'] };
const EMPTY_HUB = { hub_name: '', zone: '', division: '', regional_lead: '', cluster_lead: '' };
const ZONE_COLOR = { ISD: '#FFCC00', OSD: '#37A9FF', CTG: '#A78BFA' };
const EMPTY_CAT = { category: '', sub_category: '', side: 'requester', issue_type: '', sla_isd: '', sla_osd: '', sla_ctg: '' };
const EMPTY_USER = { display_name: '', email: '', role: 'requester', teams: '', zone: '' };
const EMPTY_SETTING = { key: '', value: '', description: '' };
const SIDES = ['requester', 'ops'];
const ISSUE_TYPES = ['Critical', 'Urgent', 'Regular'];
const ROLES = ['requester', 'mx', 'team_lead', 'cm_lead', 'cm_member', 'hub_ops', 'regional_lead', 'management', 'admin'];
const ZONES_LIST = ['ISD', 'OSD', 'CTG'];

function Field({ id, label, required, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}{required ? ' *' : ''}</label>
      <div className="fctl">{children}</div>
    </div>
  );
}

// Admin & masters, demo layout (carrybee-complete-web.html pAdmin). Masters are read from the database and shown as they are.
// Add-hub form: five fields, no hub code, super admin only. Sync to the hub response sheet stays OFF until the sheet ID,
// tab name and header row are confirmed. Nothing is written from this form.
// KAM funnel upload (super admin). Preview first; nothing is written until Apply.
// A Google Sheet link (tab "Unique Merchants") or a CSV. Merchants missing from the upload become CM and inactive.
function KamFunnelPanel() {
  const [source, setSource] = useState('sheet');
  const [link, setLink] = useState(SHEET_LINK_DEFAULT);
  const [tabName, setTabName] = useState('Unique Merchants');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [confirmLarge, setConfirmLarge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [history, setHistory] = useState([]);

  async function loadHistory() {
    try {
      const r = await fetch('/api/business/upload', { cache: 'no-store' });
      const j = await r.json();
      if (r.ok) setHistory(j.uploads || []);
    } catch { /* history is optional */ }
  }
  useEffect(() => { loadHistory(); }, []);

  function changeSource(s) { setSource(s); setPreview(null); setConfirmLarge(false); setMsg(null); }

  function buildForm(mode) {
    const f = new FormData();
    f.set('mode', mode);
    f.set('source', source);
    if (source === 'csv') f.set('file', file);
    else { f.set('sheet', link); f.set('tab', tabName); }
    if (mode === 'apply' && confirmLarge) f.set('confirm_large', 'true');
    return f;
  }

  async function run(mode) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch('/api/business/upload', { method: 'POST', body: buildForm(mode) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      if (mode === 'preview') { setPreview(j); setConfirmLarge(false); return; }
      if (j.mode !== 'apply') { setPreview(j); throw new Error(j.blocked || 'The upload was not applied.'); }
      setPreview(null);
      setMsg({ kind: 'ok', text: `Applied. ${fmtN(j.summary.usable)} merchants in the list, ${fmtN(j.summary.added)} added, ${fmtN(j.summary.kamChanged)} KAM changes, ${fmtN(j.summary.deactivated)} set to CM and inactive.` });
      loadHistory();
    } catch (e) {
      setMsg({ kind: 'bad', text: String(e.message || e) });
    } finally { setBusy(false); }
  }

  const s = preview?.summary;
  const canPreview = source === 'csv' ? !!file : !!link.trim();
  const applyBlocked = !preview || (preview.blocked && !(preview.can_override && confirmLarge));

  return (
    <div className="stack" style={{ gap: 14, padding: 16 }}>
      <div className="card-h" style={{ marginBottom: 0 }}><div><h2>KAM funnel</h2><small>Super admin only · sets each merchant&apos;s KAM for the MX form</small></div></div>
      <p className="note" style={{ margin: 0 }}>Merchants in the upload get their KAM. Merchants missing from the upload are set to CM and made inactive. Preview first; nothing is written until you apply.</p>

      <div role="tablist" aria-label="Upload source" className="seg" style={{ alignSelf: 'flex-start' }}>
        <span role="tab" tabIndex={0} aria-selected={source === 'sheet'} className={source === 'sheet' ? 'on' : ''} onClick={() => changeSource('sheet')}>Google Sheet link</span>
        <span role="tab" tabIndex={0} aria-selected={source === 'csv'} className={source === 'csv' ? 'on' : ''} onClick={() => changeSource('csv')}>CSV file</span>
      </div>

      {source === 'sheet' ? (
        <div className="grid g2" style={{ gap: 12 }}>
          <div className="field"><label htmlFor="kam-link">Sheet link or ID *</label><div className="fctl"><input id="kam-link" value={link} onChange={(e) => { setLink(e.target.value); setPreview(null); }} /></div></div>
          <div className="field"><label htmlFor="kam-tab">Tab name</label><div className="fctl"><input id="kam-tab" value={tabName} onChange={(e) => { setTabName(e.target.value); setPreview(null); }} /></div></div>
        </div>
      ) : (
        <div className="field"><label htmlFor="kam-file">CSV file *</label><div className="fctl"><input id="kam-file" type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); }} /></div></div>
      )}
      <p className="note" style={{ margin: 0 }}>Columns: <b>business id</b>, <b>business name</b>, <b>KAM name</b> (or <b>ID</b>, <b>Merchant Name</b>, <b>KAM</b>). Blank KAM becomes CM.</p>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy || !canPreview} onClick={() => run('preview')}>{busy ? 'Working…' : 'Preview'}</button>
        <button type="button" className="btn bee" disabled={busy || applyBlocked} onClick={() => run('apply')}>Apply to database</button>
      </div>

      {msg && <div className={`box ${msg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={msg.kind === 'ok' ? 'status' : 'alert'}>{msg.text}</div>}

      {preview && s && (
        <div className="stack" style={{ gap: 10 }}>
          {preview.blocked && <div className="box box-warn" role="alert">{preview.blocked}</div>}
          {preview.can_override && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={confirmLarge} onChange={(e) => setConfirmLarge(e.target.checked)} />
              <span>Yes, set {fmtN(s.deactivated)} merchants to CM and inactive.</span>
            </label>
          )}
          <div className="grid g3" style={{ gap: 10 }}>
            <div className="kpi"><div className="lab">Rows in file</div><div className="num">{fmtN(s.rowsInFile)}</div></div>
            <div className="kpi"><div className="lab">Usable merchants</div><div className="num">{fmtN(s.usable)}</div><div className="delta muted">{fmtN(s.duplicateIds)} duplicate IDs skipped</div></div>
            <div className="kpi"><div className="lab">No KAM (→ CM)</div><div className="num">{fmtN(s.noKam)}</div></div>
            <div className="kpi"><div className="lab">Added</div><div className="num">{fmtN(s.added)}</div></div>
            <div className="kpi"><div className="lab">KAM changed</div><div className="num">{fmtN(s.kamChanged)}</div></div>
            <div className="kpi"><div className="lab">Set to CM and inactive</div><div className="num">{fmtN(s.deactivated)}</div></div>
          </div>
          {preview.total_changes > 0 && (
            <div>
              <p className="note" style={{ margin: '0 0 6px' }}>First {fmtN(preview.sample.length)} of {fmtN(preview.total_changes)} changes:</p>
              <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
                <table className="tbl">
                  <thead><tr><th>Business ID</th><th>Change</th><th>Was</th><th>Now</th></tr></thead>
                  <tbody>{preview.sample.map((c, i) => (
                    <tr key={`${c.business_id}-${c.field_name}-${i}`}><td>{c.business_id}</td><td>{CHANGE_FIELD_LABEL[c.field_name] || c.field_name}</td><td>{c.old_value ?? '—'}</td><td>{c.new_value ?? '—'}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div>
        <p className="note" style={{ margin: '0 0 6px' }}>Recent uploads</p>
        {history.length === 0 ? <div className="empty">No uploads yet.</div> : (
          <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead><tr><th>When (Dhaka)</th><th>By</th><th>Source</th><th>Status</th><th>Merchants</th><th>Added</th><th>To CM</th></tr></thead>
              <tbody>{history.map((h) => (
                <tr key={h.id}>
                  <td>{formatDhaka(h.created_at)}</td><td>{h.uploaded_by}</td><td>{h.source === 'sheet' ? 'Sheet' : 'CSV'}</td>
                  <td>{h.status}{h.error ? ` · ${h.error}` : ''}</td><td>{fmtN(h.usable)}</td><td>{fmtN(h.added)}</td><td>{fmtN(h.deactivated)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// Data Archive (super admin): pick a Dhaka-day range, archive those issues out of the tracker,
// analytics, reports and sheet syncs, and read the archived rows back here. DB rows are kept
// (flagged is_archived); their rows are deleted from every sheet that shows them.
function ArchivePanel() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState(null); // { pending_count, archived_count, truncated }
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function loadPreview() {
    if (!from || !to) { setMsg({ kind: 'bad', text: 'Pick both dates first.' }); return; }
    setMsg(null);
    try {
      const r = await fetch(`/api/admin/archive?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Preview failed.');
      setPreview(j); setRows(j.archived_rows || []);
    } catch (e) {
      setMsg({ kind: 'bad', text: e.message || 'Preview failed.' });
    }
  }

  async function runArchive() {
    if (!from || !to) { setMsg({ kind: 'bad', text: 'Pick both dates first.' }); return; }
    const ok = window.confirm(`Archive every issue submitted ${from} to ${to} (Dhaka days)?\n\nThey will disappear from the tracker, analytics and sheets. Archived data stays readable here and in the database. Use Unarchive to undo.`);
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch('/api/admin/archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'archive', from, to }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Archive failed.');
      setMsg({ kind: 'ok', text: `Archived ${fmtN(j.archived)} issues · ${fmtN(j.blank_jobs)} sheet rows queued for deletion.` });
      await loadPreview();
    } catch (e) {
      setMsg({ kind: 'bad', text: e.message || 'Archive failed.' });
    } finally {
      setBusy(false);
    }
  }

  // Stop/undo an archive: with dates set it unarchives that range; with both dates empty it
  // unarchives everything currently archived. Sheet rows that were deleted are re-queued to be written back.
  async function runUnarchive() {
    const scoped = from && to;
    const ok = window.confirm(scoped
      ? `Unarchive every issue submitted ${from} to ${to} (Dhaka days)? They return to the tracker, and deleted sheet rows are queued to be written back.`
      : 'Unarchive ALL currently archived issues? They return to the tracker, and every deleted sheet row is queued to be written back.');
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    try {
      const payload = { action: 'unarchive' };
      if (scoped) { payload.from = from; payload.to = to; }
      const r = await fetch('/api/admin/archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Unarchive failed.');
      const parts = [`Unarchived ${fmtN(j.unarchived)} issues`];
      if (j.blank_jobs_cancelled) parts.push(`${fmtN(j.blank_jobs_cancelled)} pending sheet deletions cancelled`);
      if (j.restore_jobs) parts.push(`${fmtN(j.restore_jobs)} sheet rows queued for restore`);
      setMsg({ kind: 'ok', text: `${parts.join(' · ')}. Restored rows appear in their sheets over the next few queue-drain minutes.` });
      await loadPreview();
    } catch (e) {
      setMsg({ kind: 'bad', text: e.message || 'Unarchive failed.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="box" style={{ marginBottom: 12 }}>
        <b>Archive a date range.</b> Archived issues leave the tracker, analytics, reports and sheet syncs, and their rows are <b>deleted from every sheet</b> (hub, division, IR, Central Sort, TNL). Nothing is deleted from the database — archived rows stay flagged and readable here and in the DB. <b>Unarchive</b> undoes it: with dates it restores that range, with both dates empty it restores everything currently archived (their sheet rows are written back).
      </div>
      <div className="grid g4" role="group" aria-label="Archive range" style={{ marginBottom: 12 }}>
        <Field id="arch-from" label="From (Dhaka)" required><input id="arch-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="arch-to" label="To (Dhaka)" required><input id="arch-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', paddingBottom: 2, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={loadPreview}>Preview</button>
          <button type="button" className="btn bee" disabled={busy} onClick={runArchive}>{busy ? 'Working…' : 'Archive range'}</button>
          <button type="button" className="btn" disabled={busy} onClick={runUnarchive}>{busy ? 'Working…' : (from && to ? 'Unarchive range' : 'Unarchive all archived')}</button>
        </div>
      </div>
      {msg && <div className={`box ${msg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={msg.kind === 'ok' ? 'status' : 'alert'} style={{ marginBottom: 12 }}>{msg.text}</div>}
      {preview && (
        <div className="kpis" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginBottom: 12 }}>
          <div className="kpi"><div className="lab">Live in range</div><div className="num">{fmtN(preview.pending_count)}</div><div className="delta muted">not archived yet</div></div>
          <div className="kpi" style={{ borderRight: 0 }}><div className="lab">Archived in range</div><div className="num">{fmtN(preview.archived_count)}</div><div className="delta muted">readable here and in the DB</div></div>
        </div>
      )}
      {rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Issue ID</th><th>Submitted (Dhaka)</th><th>Zone</th><th>Hub</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.issue_id}>
                  <td className="mono">{r.issue_id}</td>
                  <td>{formatDhaka(r.submitted_at)}</td>
                  <td>{r.zone}</td>
                  <td>{r.concern_hub || '—'}</td>
                  <td>{r.issue_status}{r.ops_issue_status ? ` · ${r.ops_issue_status}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview?.truncated && <p className="muted small">Showing the newest {rows.length} of {fmtN(preview.archived_count)} archived issues in this range.</p>}
        </div>
      )}
    </div>
  );
}

// "n (pct%)" cell for the report tables — one helper keeps every table in the same format.
const np = (s) => (!s ? '—' : `${fmtN(s.count)}${s.pct == null ? '' : ` (${s.pct}%)`}`);
const fmtM = (v) => (v == null ? '—' : `${v}m`);

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// One plain-language definition of "median", reused by both reports' methodology blocks.
const MEDIAN_DEF = 'the middle value when the times are sorted — half the issues were faster, half slower. Unlike the average (mean), a single extreme value barely moves it.';

// CSV export mirrors the on-screen .hr report section-for-section, in the same order:
// meta → KPI summary → zone summary → chart data → top/bottom hubs → KAM feedback →
// the two hub-wise sections → scorecard → methodology. Same labels as the screen.
function buildHubReportCsv(report, zone, hubsScoped, league, layerScoped = [], rescScoped = []) {
  const L = [];
  const push = (...cells) => L.push(cells);
  const npCsv = (s) => (!s ? '' : `${s.count} (${s.pct == null ? '' : s.pct}%)`);
  const zoneCards = [...report.zones, { zone: 'All', ...report.overall }];

  push('Hub performance report');
  push('Generated (UTC)', report.generatedAt);
  push('Range', report.range ? `${report.range.from} to ${report.range.to} (Dhaka days)` : 'All time');
  push('Hub tables zone scope', zone);
  push('');
  push('Summary (KPI cards)');
  push('Metric', 'Value', 'Detail');
  push('Issues in range', report.total, report.range ? `${report.range.from} → ${report.range.to}` : 'all time');
  push('Responded', npCsv(report.overall.responded),
    `avg ${report.overall.avgResponseHours ?? ''}h · median ${report.overall.medianResponseHours ?? ''}h`);
  push('Open', npCsv(report.overall.open), 'issue not Closed');
  push('Completed', npCsv(report.overall.completed), 'ops_status Completed');
  push('Pending', npCsv(report.overall.pending), 'Pending + Critical');
  push('');
  push('Zone-wise summary (zone cards on screen)');
  push('Zone', 'Issues', 'Response rate (%)', 'Responded', 'Avg response (h)', 'Median response (h)', 'Open', 'Closed', 'Completed', 'In progress', 'Pending');
  for (const z of zoneCards) {
    push(z.zone, z.total, z.responded.pct ?? '', npCsv(z.responded), z.avgResponseHours ?? '', z.medianResponseHours ?? '',
      npCsv(z.open), npCsv(z.closed), npCsv(z.completed), npCsv(z.inProgress), npCsv(z.pending));
  }
  push('');
  push('Charts');
  push('Response rate by zone');
  push('Zone', 'Response rate (%)', 'Responded', 'Issues');
  for (const z of zoneCards) push(z.zone, z.responded.pct ?? '', z.responded.count, z.total);
  push('Ops split');
  push('Bucket', 'Count', 'Share (%)');
  push('Completed', report.overall.completed.count, report.overall.completed.pct ?? '');
  push('In progress', report.overall.inProgress.count, report.overall.inProgress.pct ?? '');
  push('Pending', report.overall.pending.count, report.overall.pending.pct ?? '');
  push('');
  push('Top / bottom hubs by median first response');
  push(`Top 10 best performing hubs (median first response, ${league.minVolume}+ issues)`);
  push('Rank', 'Hub', 'Zone', 'Issues', 'Responded', 'Avg response (h)', 'Median response (h)', 'Completed');
  league.top.forEach((h, i) => push(i + 1, h.hub, h.zone || '', h.total, npCsv(h.responded),
    h.avgResponseHours ?? '', h.medianResponseHours ?? '', npCsv(h.completed)));
  push('');
  push(`Top 10 worst performing hubs (median first response, ${league.minVolume}+ issues)`);
  push('Rank', 'Hub', 'Zone', 'Issues', 'Responded', 'Avg response (h)', 'Median response (h)', 'Completed');
  league.bottom.forEach((h, i) => push(i + 1, h.hub, h.zone || '', h.total, npCsv(h.responded),
    h.avgResponseHours ?? '', h.medianResponseHours ?? '', npCsv(h.completed)));
  push('');
  push('KAM feedback-wise data');
  push('Feedback status', 'ISD', 'CTG', 'OSD', 'All');
  for (const f of report.overall.feedback) {
    const cell = (arr) => { const hit = (arr || []).find((x) => x.label === f.label); return hit ? npCsv(hit) : '0 (0%)'; };
    push(f.label, ...report.zones.map((z) => cell(z.feedback)), cell(report.overall.feedback));
  }
  push('');
  push('No response by layer (hub-wise · blank layer response cell)');
  push('Hub', 'Zone', 'Issues', 'Layer 1', 'Layer 2', 'Layer 3');
  for (const h of layerScoped) push(h.hub, h.zone || '', h.total, npCsv(h.layer1), npCsv(h.layer2), npCsv(h.layer3));
  push('');
  push('Re-escalated issues (hub-wise)');
  push('Hub', 'Zone', 'Issues', 'Re-escalated');
  for (const h of rescScoped) push(h.hub, h.zone || '', h.total, npCsv(h.reescalated));
  push('');
  push('Hub scorecard');
  push('Hub', 'Zone', 'Division', 'Issues', 'Responded', 'Avg response (h)', 'Median response (h)', 'Open', 'Completed', 'In progress', 'Pending');
  for (const h of hubsScoped) {
    push(h.hub, h.zone || '', h.division || '', h.total, npCsv(h.responded),
      h.avgResponseHours ?? '', h.medianResponseHours ?? '',
      npCsv(h.open), npCsv(h.completed), npCsv(h.inProgress), npCsv(h.pending));
  }
  push('');
  push('How this report is computed');
  push('Term', 'Definition');
  push('Response time', 'submitted → first layer response (issue_response_datetime)');
  push('Median', MEDIAN_DEF);
  push('Responded', 'has a parseable first-layer response timestamp');
  push('Open', 'issue_status ≠ Closed — Reopened counts as open');
  push('Ops partition', 'Completed / In progress by ops_status; Pending = everything else (Pending, Critical, blanks) — the three never overlap and always sum to the total');
  push('No response by layer', 'blank layer1/2/3_response cell — an issue resolved at Layer 1 counts as no response for Layers 2 and 3');
  push('Re-escalated', 'times_issue_escalated > 0 or a reference_issue_id (same rule as the analytics page)');
  push('Percentages', 'of the scope\'s issues, rounded to one decimal');
  push('Archived', 'excluded; empty dates mean all time (Dhaka days on submitted_at)');
  return L.map((row) => row.map(csvCell).join(',')).join('\n');
}

// Hub Report (super admin): fetches /api/admin/hub-report for a Dhaka-day range and renders
// counts + percentages for response, ops status and KAM feedback, split by zone, plus the
// top/bottom 10 hubs, hub-wise blank-layer no-response and re-escalated counts, and the
// full scorecard. Empty dates mean all time.
// The report follows the tracker's own theme toggle (html[data-theme]) so the .hr
// tokens switch with the rest of the app, not just the OS setting.
function useHtmlTheme() {
  const [theme, setTheme] = useState('light');
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setTheme(el.getAttribute('data-theme') || 'light');
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

const HR_ZONE_COLOR = { ISD: 'var(--hr-chart-1)', CTG: 'var(--hr-chart-2)', OSD: 'var(--hr-chart-3)', All: 'var(--hr-fg)' };

// Minimal horizontal bar chart in the report's own SVG style (no chart library).
function HrBars({ rows }) {
  const W = 580; const labelW = 92; const valueW = 100;
  const barMax = W - labelW - valueW;
  const rowH = 30; const pad = 6;
  const H = rows.length * rowH + pad * 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={rows.map((r) => `${r.label}: ${r.text}`).join('; ')}>
      {rows.map((r, i) => {
        const y = pad + i * rowH;
        const pct = Number.isFinite(r.pct) ? Math.max(0, Math.min(100, r.pct)) : 0;
        return (
          <g key={r.label}>
            <text x="0" y={y + 15}>{r.label}</text>
            <rect x={labelW} y={y + 5} width={barMax} height="14" rx="4" fill="var(--hr-grid)" />
            <rect x={labelW} y={y + 5} width={(pct / 100) * barMax} height="14" rx="4" fill={r.color}>
              <title>{`${r.label}: ${r.text}`}</title>
            </rect>
            <text x={labelW + barMax + 8} y={y + 15} className="hr-lab-strong">{r.text}</text>
          </g>
        );
      })}
    </svg>
  );
}

function HubReportPanel() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [zone, setZone] = useState('All Zones');
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function generate() {
    if ((from && !to) || (!from && to)) {
      setMsg({ kind: 'bad', text: 'Pick both dates, or leave both empty for all time.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const qs = new URLSearchParams();
      if (from && to) { qs.set('from', from); qs.set('to', to); }
      const r = await fetch(`/api/admin/hub-report${qs.toString() ? `?${qs}` : ''}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Report failed.');
      setReport(j);
      setMsg({ kind: 'ok', text: `Report ready · ${fmtN(j.total)} issues · ${j.range ? `${j.range.from} to ${j.range.to}` : 'all time'} (Dhaka days).` });
    } catch (e) {
      setMsg({ kind: 'bad', text: String(e.message || e) });
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    if (!report) return;
    const hubsScoped = filterHubsByZone(report.hubs, zone);
    const league = rankHubs(hubsScoped);
    const csv = buildHubReportCsv(report, zone, hubsScoped, league, layerScoped, rescScoped);
    const name = `hub-report_${from || 'all'}_${to || 'all'}_${zone.replace(/\s+/g, '-').toLowerCase()}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  const hubsScoped = report ? filterHubsByZone(report.hubs, zone) : [];
  const layerScoped = report ? filterHubsByZone(report.layerNoResponse || [], zone) : [];
  const rescScoped = report ? filterHubsByZone(report.reescalated || [], zone) : [];
  const league = report ? rankHubs(hubsScoped) : null;
  const leagueEmpty = league && league.top.length === 0;
  const zoneCards = report ? [...report.zones, { zone: 'All', ...report.overall }] : [];
  const respRows = zoneCards.map((z) => ({
    label: z.zone,
    pct: z.responded.pct ?? 0,
    text: z.responded.pct == null ? '—' : `${fmtPct(z.responded.pct)} · ${fmtN(z.responded.count)}/${fmtN(z.total)}`,
    color: HR_ZONE_COLOR[z.zone] || 'var(--hr-fg)',
  }));
  const opsBucket = (label, s, color) => ({
    label, pct: s.pct ?? 0, text: `${fmtN(s.count)} · ${fmtPct(s.pct)}`, color,
  });
  const opsRows = report ? [
    opsBucket('Completed', report.overall.completed, 'var(--hr-ok)'),
    opsBucket('In progress', report.overall.inProgress, 'var(--hr-chart-4)'),
    opsBucket('Pending', report.overall.pending, 'var(--hr-warn)'),
  ] : [];
  const rPct = report ? report.overall.responded.pct : null;
  const respAccent = rPct == null ? '' : rPct >= 70 ? 'hr-kpi--good' : rPct < 50 ? 'hr-kpi--bad' : '';
  const pendingAccent = report && report.overall.pending.count > 0 ? 'hr-kpi--bad' : '';
  const theme = useHtmlTheme();

  return (
    <div className="hr" data-theme={theme}>
      <p className="hr-eyebrow">Admin · Hub analytics</p>
      <h1 className="hr-title">Hub performance report</h1>
      <p className="hr-scope">
        {report?.range ? `${report.range.from} → ${report.range.to} (Dhaka days)` : 'All time'} · zone scope: {zone}
        {report ? ` · generated ${formatDhaka(report.generatedAt)} (Dhaka)` : ''}
      </p>
      <p className="hr-lede">
        Every metric as a count and a percentage, split by zone (<b>ISD · CTG · OSD</b>): response rate and response time,
        the ops partition (Completed · In progress · Pending + Critical), KAM-feedback outcomes, hub-wise
        <b> blank-layer no-response</b> (Layer 1/2/3) and <b>re-escalated</b> counts. Top/bottom 10 hubs are ranked by
        median first-response time and need <b>5+ issues</b> in range. Archived issues are excluded; empty dates mean all time.
      </p>
      <div className="hr-controls" role="group" aria-label="Report controls">
        <Field id="hr-from" label="From (Dhaka)"><input id="hr-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="hr-to" label="To (Dhaka)"><input id="hr-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="field">
          <label htmlFor="hr-zone-seg">Hub tables · zone</label>
          <div id="hr-zone-seg" className="seg" role="group" aria-label="Zone scope for hub tables" style={{ alignSelf: 'flex-start' }}>
            {['All Zones', ...REPORT_ZONES].map((z) => (
              <span key={z} role="button" tabIndex={0} aria-pressed={zone === z} className={zone === z ? 'on' : ''}
                onClick={() => setZone(z)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setZone(z); } }}>
                {z}
              </span>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', paddingBottom: 2, flexWrap: 'wrap' }}>
          <button type="button" className="btn bee" disabled={busy} onClick={generate}>{busy ? 'Generating…' : 'Generate report'}</button>
          <button type="button" className="btn" disabled={!report} onClick={downloadCsv}>Download CSV</button>
        </div>
      </div>
      {msg && <div className={`box ${msg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={msg.kind === 'ok' ? 'status' : 'alert'} style={{ marginBottom: 12 }}>{msg.text}</div>}

      {report && (
        <div>
          <p className="hr-sent">
            Across <b>{fmtN(report.total)}</b> issues, <b>{fmtPct(report.overall.responded.pct) ?? '—'}</b> responded
            (median <b>{fmtH(report.overall.medianResponseHours)}</b>); <b>{fmtN(report.overall.pending.count)}</b> pending
            and <b>{fmtN(report.overall.open.count)}</b> open.
          </p>
          <div className="hr-kpis">
            <div className="hr-card">
              <p className="hr-label">Issues in range</p>
              <div className="hr-big">{fmtN(report.total)}</div>
              <p className="hr-sub">{report.range ? `${report.range.from} → ${report.range.to}` : 'all time'} · non-archived</p>
            </div>
            <div className={`hr-card ${respAccent}`}>
              <p className="hr-label">Responded</p>
              <div className="hr-big">{fmtPct(report.overall.responded.pct) ?? '—'}</div>
              <p className="hr-sub">{fmtN(report.overall.responded.count)} issues · avg {fmtH(report.overall.avgResponseHours)} · median {fmtH(report.overall.medianResponseHours)}</p>
            </div>
            <div className="hr-card">
              <p className="hr-label">Open</p>
              <div className="hr-big">{fmtN(report.overall.open.count)}</div>
              <p className="hr-sub">{fmtPct(report.overall.open.pct)} · issue not Closed</p>
            </div>
            <div className="hr-card">
              <p className="hr-label">Completed</p>
              <div className="hr-big">{fmtN(report.overall.completed.count)}</div>
              <p className="hr-sub">{fmtPct(report.overall.completed.pct)} · ops_status Completed</p>
            </div>
            <div className={`hr-card ${pendingAccent}`}>
              <p className="hr-label">Pending</p>
              <div className="hr-big">{fmtN(report.overall.pending.count)}</div>
              <p className="hr-sub">{fmtPct(report.overall.pending.pct)} · Pending + Critical</p>
            </div>
          </div>

          <div className="hr-sec">
            <h2>Zone-wise summary</h2>
            <p className="hr-note">Response rate per zone with an animated meter · count · percentage of the zone&apos;s issues · all time or your range</p>
            <div className="hr-zones">
              {zoneCards.map((z) => (
                <div className="hr-card" key={z.zone}>
                  <div className="hr-zone-head"><h3>{z.zone}</h3><p>{fmtN(z.total)} issues</p></div>
                  <div className="hr-zone-rate"><span>Response rate</span><b>{fmtPct(z.responded.pct) ?? '—'}</b></div>
                  <div className="hr-meter"><i style={{ width: `${z.responded.pct ?? 0}%` }} /></div>
                  <dl className="hr-stats">
                    <dt>Responded</dt><dd>{np(z.responded)}</dd>
                    <dt>Avg · median response</dt><dd>{fmtH(z.avgResponseHours)} · {fmtH(z.medianResponseHours)}</dd>
                    <dt>Open · closed</dt><dd>{np(z.open)} · {np(z.closed)}</dd>
                    <dt>Completed</dt><dd>{np(z.completed)}</dd>
                    <dt>In progress</dt><dd>{np(z.inProgress)}</dd>
                    <dt>Pending</dt><dd>{np(z.pending)}</dd>
                  </dl>
                </div>
              ))}
            </div>
          </div>

          <div className="hr-sec">
            <h2>Charts</h2>
            <p className="hr-note">Response rate by zone and the ops partition for everything in range (all zones). Hover a bar for the exact numbers.</p>
            <div className="hr-grid2">
              <div className="hr-card">
                <p className="hr-h3" style={{ marginTop: 0 }}>Response rate by zone</p>
                <div className="hr-chart"><HrBars rows={respRows} /></div>
              </div>
              <div className="hr-card">
                <p className="hr-h3" style={{ marginTop: 0 }}>Ops split</p>
                <div className="hr-chart"><HrBars rows={opsRows} /></div>
              </div>
            </div>
          </div>

          <div className="hr-sec">
            <h2>Top / bottom hubs by median first response</h2>
            <p className="hr-note">fastest and slowest · {league.minVolume}+ issues with a response · zone scope applies</p>
            <div className="hr-grid2">
              <div>
                <p className="hr-h3" style={{ marginTop: 0 }}>Top 10 best performing hubs</p>
                {leagueEmpty ? <p className="hr-empty">No hub has {league.minVolume}+ issues with a response in this scope.</p> : (
                  <div className="hr-tablewrap">
                    <table className="hr-table">
                      <thead><tr><th>#</th><th>Hub</th><th>Zone</th><th className="num">Issues</th><th className="num">Responded</th><th className="num">Avg</th><th className="num">Median</th><th className="num">Completed</th></tr></thead>
                      <tbody>
                        {league.top.map((h, i) => (
                          <tr key={h.hub}>
                            <td>{i + 1}</td><td className="hr-hub">{h.hub}</td><td>{h.zone || '—'}</td>
                            <td className="num">{fmtN(h.total)}</td><td className="num">{np(h.responded)}</td>
                            <td className="num">{fmtH(h.avgResponseHours)}</td><td className="num">{fmtH(h.medianResponseHours)}</td>
                            <td className="num">{np(h.completed)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div>
                <p className="hr-h3" style={{ marginTop: 0 }}>Top 10 worst performing hubs</p>
                {leagueEmpty ? <p className="hr-empty">No hub qualifies in this scope.</p> : (
                  <div className="hr-tablewrap">
                    <table className="hr-table">
                      <thead><tr><th>#</th><th>Hub</th><th>Zone</th><th className="num">Issues</th><th className="num">Responded</th><th className="num">Avg</th><th className="num">Median</th><th className="num">Completed</th></tr></thead>
                      <tbody>
                        {league.bottom.map((h, i) => (
                          <tr key={h.hub}>
                            <td>{i + 1}</td><td className="hr-hub">{h.hub}</td><td>{h.zone || '—'}</td>
                            <td className="num">{fmtN(h.total)}</td><td className="num">{np(h.responded)}</td>
                            <td className="num">{fmtH(h.avgResponseHours)}</td><td className="num">{fmtH(h.medianResponseHours)}</td>
                            <td className="num">{np(h.completed)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="hr-sec">
            <h2>KAM feedback-wise data</h2>
            <p className="hr-note">count · percentage of each zone&apos;s issues</p>
            <div className="hr-tablewrap">
              <table className="hr-table">
                <thead><tr><th>Feedback status</th><th className="num">ISD</th><th className="num">CTG</th><th className="num">OSD</th><th className="num">All</th></tr></thead>
                <tbody>
                  {report.overall.feedback.map((f) => (
                    <tr key={f.label}>
                      <td className="hr-hub">{f.label}</td>
                      {report.zones.map((z) => {
                        const hit = z.feedback.find((x) => x.label === f.label);
                        return <td key={z.zone} className="num">{np(hit)}</td>;
                      })}
                      <td className="num">{np(f)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="hr-sec">
            <h2>No response by layer (hub-wise)</h2>
            <p className="hr-note">issues with a blank layer response cell · count · percentage of the hub&apos;s issues · mini-bar in red · sorted by Layer 1 no-response · zone scope applies</p>
            <div className="hr-tablewrap">
              <table className="hr-table">
                <thead><tr><th>Hub</th><th>Zone</th><th className="num">Issues</th><th className="num">Layer 1</th><th className="num">Layer 2</th><th className="num">Layer 3</th></tr></thead>
                <tbody>
                  {layerScoped.length === 0 && <tr><td colSpan={6}><div className="hr-empty">No hubs in this zone scope.</div></td></tr>}
                  {layerScoped.map((h) => (
                    <tr key={h.hub}>
                      <td className="hr-hub">{h.hub}</td>
                      <td>{h.zone || '—'}</td>
                      <td className="num">{fmtN(h.total)}</td>
                      <td className="num"><span className="hr-cellbar"><i style={{ width: `${h.layer1.pct ?? 0}%`, background: 'var(--hr-bad)' }} /></span>{np(h.layer1)}</td>
                      <td className="num"><span className="hr-cellbar"><i style={{ width: `${h.layer2.pct ?? 0}%`, background: 'var(--hr-bad)' }} /></span>{np(h.layer2)}</td>
                      <td className="num"><span className="hr-cellbar"><i style={{ width: `${h.layer3.pct ?? 0}%`, background: 'var(--hr-bad)' }} /></span>{np(h.layer3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="hr-sec">
            <h2>Re-escalated issues (hub-wise)</h2>
            <p className="hr-note">times_issue_escalated &gt; 0 or a reference issue (same rule as analytics) · count · percentage of the hub&apos;s issues · mini-bar in amber · sorted by count · zone scope applies</p>
            <div className="hr-tablewrap">
              <table className="hr-table">
                <thead><tr><th>Hub</th><th>Zone</th><th className="num">Issues</th><th className="num">Re-escalated</th></tr></thead>
                <tbody>
                  {rescScoped.length === 0 && <tr><td colSpan={4}><div className="hr-empty">No hubs in this zone scope.</div></td></tr>}
                  {rescScoped.map((h) => (
                    <tr key={h.hub}>
                      <td className="hr-hub">{h.hub}</td>
                      <td>{h.zone || '—'}</td>
                      <td className="num">{fmtN(h.total)}</td>
                      <td className="num"><span className="hr-cellbar"><i style={{ width: `${h.reescalated.pct ?? 0}%`, background: 'var(--hr-warn)' }} /></span>{np(h.reescalated)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="hr-sec">
            <h2>Hub scorecard</h2>
            <p className="hr-note">{fmtN(hubsScoped.length)} hubs with issues · sorted by volume · zone scope applies</p>
            <div className="hr-tablewrap">
              <table className="hr-table">
                <thead>
                  <tr>
                    <th>Hub</th><th>Zone</th><th>Division</th><th className="num">Issues</th><th className="num">Responded</th>
                    <th className="num">Avg response</th><th className="num">Median response</th><th className="num">Open</th><th className="num">Completed</th><th className="num">In progress</th><th className="num">Pending</th>
                  </tr>
                </thead>
                <tbody>
                  {hubsScoped.length === 0 && <tr><td colSpan={11}><div className="hr-empty">No hubs in this zone scope.</div></td></tr>}
                  {hubsScoped.map((h) => (
                    <tr key={h.hub}>
                      <td><span className="hr-hub">{h.hub}</span>{h.regionalLead ? <div className="hr-sub">{h.regionalLead}</div> : null}</td>
                      <td>{h.zone || '—'}</td><td>{h.division || '—'}</td>
                      <td className="num">{fmtN(h.total)}</td><td className="num">{np(h.responded)}</td>
                      <td className="num">{fmtH(h.avgResponseHours)}</td><td className="num">{fmtH(h.medianResponseHours)}</td>
                      <td className="num">{np(h.open)}</td><td className="num">{np(h.completed)}</td>
                      <td className="num">{np(h.inProgress)}</td><td className="num">{np(h.pending)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <details className="hr-details">
            <summary>How this report is computed</summary>
            <dl>
              <dt>Response time</dt><dd>submitted → first layer response (issue_response_datetime)</dd>
              <dt>Median</dt><dd>{MEDIAN_DEF}</dd>
              <dt>Responded</dt><dd>has a parseable first-layer response timestamp</dd>
              <dt>Open</dt><dd>issue_status ≠ Closed — Reopened counts as open</dd>
              <dt>Ops partition</dt><dd>Completed / In progress by ops_status; Pending = everything else (Pending, Critical, blanks) — the three never overlap and always sum to the total</dd>
              <dt>No response by layer</dt><dd>blank layer1/2/3_response cell — an issue resolved at Layer 1 counts as no response for Layers 2 and 3</dd>
              <dt>Re-escalated</dt><dd>times_issue_escalated &gt; 0 or a reference_issue_id (same rule as the analytics page)</dd>
              <dt>Percentages</dt><dd>of the scope&apos;s issues, rounded to one decimal</dd>
              <dt>Archived</dt><dd>excluded; empty dates mean all time (Dhaka days on submitted_at)</dd>
            </dl>
          </details>
        </div>
      )}
    </div>
  );
}

// CSV export of exactly what the Ops-KAM report shows.
function buildOpsKamReportCsv(report, kams, league) {
  const L = [];
  const push = (...cells) => L.push(cells);
  const npCsv = (s) => (!s ? '' : `${s.count} (${s.pct == null ? '' : s.pct}%)`);
  const covCsv = (c) => `${c.given}/${c.eligible} (${c.pct == null ? '' : c.pct}%)`;
  push('Ops-KAM performance report');
  push('Generated (UTC)', report.generatedAt);
  push('Range', report.range ? `${report.range.from} to ${report.range.to} (Dhaka days)` : 'All time');
  push('Sources', 'HUB · IR · Sort · TNL (all)');
  push('');
  push('Zone-wise summary');
  push('Zone', 'Issues', 'Picked', 'Avg pick (min)', 'Median pick (min)', 'Closed', 'Open',
    'Raised (open)', 'Picked (open)', 'In progress (open)', 'Avg close (h)', 'Median close (h)');
  for (const z of [...report.zones, { zone: 'All', ...report.overall }]) {
    push(z.zone, z.total, npCsv(z.picked), z.avgPickMins ?? '', z.medianPickMins ?? '',
      npCsv(z.closed), npCsv(z.open), z.detail.raised, z.detail.picked, z.detail.inProgress,
      z.avgCloseHours ?? '', z.medianCloseHours ?? '');
  }
  push('');
  push('Validation (count · percentage of issues in scope)');
  push('Validation status', 'ISD', 'CTG', 'OSD', 'All');
  for (const v of report.overall.validation) {
    const cell = (arr) => { const hit = (arr || []).find((x) => x.label === v.label); return hit ? npCsv(hit) : '0 (0%)'; };
    push(v.label, ...report.zones.map((z) => cell(z.validation)), cell(report.overall.validation));
  }
  push('');
  push('Coverage (eligible = picked or later)');
  push('Zone', 'Eligible', 'Feedback given', 'Validation given');
  for (const z of [...report.zones, { zone: 'All', coverage: report.overall.coverage }]) {
    push(z.zone, z.coverage.eligible, covCsv(z.coverage.feedback), covCsv(z.coverage.validation));
  }
  push('');
  push(`Top 10 best KAMs (median time-to-pick, ${league.minVolume}+ issues)`);
  push('Rank', 'KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Median pick (min)', 'Closed', 'Feedback coverage', 'Validation coverage');
  league.top.forEach((k, i) => push(i + 1, k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '', k.medianPickMins ?? '',
    npCsv(k.closed), covCsv(k.coverage.feedback), covCsv(k.coverage.validation)));
  push('');
  push(`Top 10 worst KAMs (median time-to-pick, ${league.minVolume}+ issues)`);
  push('Rank', 'KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Median pick (min)', 'Closed', 'Feedback coverage', 'Validation coverage');
  league.bottom.forEach((k, i) => push(i + 1, k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '', k.medianPickMins ?? '',
    npCsv(k.closed), covCsv(k.coverage.feedback), covCsv(k.coverage.validation)));
  push('');
  push('KAM scorecard');
  push('KAM', 'Issues', 'Picked', 'Avg pick (min)', 'Median pick (min)', 'Closed', 'Avg close (h)', 'Median close (h)', 'Open', 'Feedback coverage', 'Validation coverage');
  for (const k of kams) {
    push(k.kam, k.total, npCsv(k.picked), k.avgPickMins ?? '', k.medianPickMins ?? '',
      npCsv(k.closed), k.avgCloseHours ?? '', k.medianCloseHours ?? '', npCsv(k.open),
      covCsv(k.coverage.feedback), covCsv(k.coverage.validation));
  }
  push('');
  push('How this report is computed');
  push('Term', 'Definition');
  push('Median', MEDIAN_DEF);
  return L.map((row) => row.map(csvCell).join(',')).join('\n');
}

// Ops-KAM Report (super admin): fetches /api/admin/ops-kam-report for a Dhaka-day range and
// renders counts + percentages for pick/close, closed-vs-open, validation and coverage, split
// by zone, plus top/bottom 10 KAMs by median time-to-pick and the full KAM scorecard.
// Empty dates mean all time; all four sources (HUB · IR · Sort · TNL) are included.
function OpsKamReportPanel() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function generate() {
    if ((from && !to) || (!from && to)) {
      setMsg({ kind: 'bad', text: 'Pick both dates, or leave both empty for all time.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const qs = new URLSearchParams();
      if (from && to) { qs.set('from', from); qs.set('to', to); }
      const r = await fetch(`/api/admin/ops-kam-report${qs.toString() ? `?${qs}` : ''}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Report failed.');
      setReport(j);
      setMsg({ kind: 'ok', text: `Report ready · ${fmtN(j.total)} OPS-KAM issues · ${j.range ? `${j.range.from} to ${j.range.to}` : 'all time'} (Dhaka days).` });
    } catch (e) {
      setMsg({ kind: 'bad', text: String(e.message || e) });
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    if (!report) return;
    const league = rankKams(report.kams);
    const csv = buildOpsKamReportCsv(report, report.kams, league);
    const name = `ops-kam-report_${from || 'all'}_${to || 'all'}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  const league = report ? rankKams(report.kams) : null;
  const leagueEmpty = league && league.top.length === 0;
  const kpiCov = report?.overall.coverage;

  return (
    <div>
      <div className="box" style={{ marginBottom: 12 }}>
        <b>Ops-KAM performance report.</b> Every metric as a count and a percentage, split by zone (<b>ISD · CTG · OSD</b>): pick and close times (raise → pick <b>30 min</b> window, raise → close <b>24 h</b> window), <b>Closed = Resolved + Not Resolved</b> with Raised / Picked / In progress detail lines for everything still open, validation-wise data (Valid · Invalid · Duplicate · No proper info · Not set) and feedback/validation coverage (eligible = picked or later). Top/bottom 10 KAMs are ranked by <b>median time-to-pick</b> and need <b>5+ issues</b>. All four sources (HUB · IR · Sort · TNL); empty dates mean all time. <b>Median</b> = {MEDIAN_DEF}
      </div>
      <div className="grid g4" role="group" aria-label="Report controls" style={{ marginBottom: 12 }}>
        <Field id="okr-from" label="From (Dhaka)"><input id="okr-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="okr-to" label="To (Dhaka)"><input id="okr-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', paddingBottom: 2, flexWrap: 'wrap' }}>
          <button type="button" className="btn bee" disabled={busy} onClick={generate}>{busy ? 'Generating…' : 'Generate report'}</button>
          <button type="button" className="btn" disabled={!report} onClick={downloadCsv}>Download CSV</button>
        </div>
        <p className="note" style={{ margin: 0, alignSelf: 'center' }}>Same flow as the Hub Report · super admin only</p>
      </div>
      {msg && <div className={`box ${msg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={msg.kind === 'ok' ? 'status' : 'alert'} style={{ marginBottom: 12 }}>{msg.text}</div>}

      {report && (
        <div>
          <div className="kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', marginBottom: 12 }}>
            <div className="kpi"><div className="lab">Issues in range</div><div className="num">{fmtN(report.total)}</div><div className="delta muted">{report.range ? `${report.range.from} → ${report.range.to}` : 'all time'} · all sources</div></div>
            <div className="kpi"><div className="lab">Picked</div><div className="num">{fmtN(report.overall.picked.count)}</div><div className="delta muted">{fmtPct(report.overall.picked.pct)} · avg {fmtM(report.overall.avgPickMins)} · median {fmtM(report.overall.medianPickMins)}</div></div>
            <div className="kpi"><div className="lab">Closed</div><div className="num">{fmtN(report.overall.closed.count)}</div><div className="delta muted">{fmtPct(report.overall.closed.pct)} · Resolved + Not Resolved · median {fmtH(report.overall.medianCloseHours)}</div></div>
            <div className="kpi"><div className="lab">Open</div><div className="num">{fmtN(report.overall.open.count)}</div><div className="delta muted">{fmtPct(report.overall.open.pct)} · Raised {fmtN(report.overall.detail.raised)} · In progress {fmtN(report.overall.detail.inProgress)}</div></div>
            <div className="kpi"><div className="lab">Feedback coverage</div><div className="num">{fmtPct(kpiCov?.feedback?.pct)}</div><div className="delta muted">{fmtN(kpiCov?.feedback?.given)} of {fmtN(kpiCov?.eligible)} eligible · picked or later</div></div>
          </div>

          <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Zone-wise summary</h2><small>count · percentage · Picked = raise→pick action · Raised/Picked/In progress = open status detail</small></div></div>
          <div style={{ overflowX: 'auto', marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Zone</th><th>Issues</th><th>Picked</th><th>Avg pick</th><th>Median pick</th>
                  <th>Closed</th><th>Open</th><th>Raised (open)</th><th>Picked (open)</th><th>In progress (open)</th>
                  <th>Avg close</th><th>Median close</th>
                </tr>
              </thead>
              <tbody>
                {[...report.zones, { zone: 'All', ...report.overall }].map((z) => (
                  <tr key={z.zone}>
                    <td><b>{z.zone}</b></td>
                    <td className="mono">{fmtN(z.total)}</td>
                    <td className="mono">{np(z.picked)}</td>
                    <td className="mono">{fmtM(z.avgPickMins)}</td>
                    <td className="mono">{fmtM(z.medianPickMins)}</td>
                    <td className="mono">{np(z.closed)}</td>
                    <td className="mono">{np(z.open)}</td>
                    <td className="mono">{fmtN(z.detail.raised)}</td>
                    <td className="mono">{fmtN(z.detail.picked)}</td>
                    <td className="mono">{fmtN(z.detail.inProgress)}</td>
                    <td className="mono">{fmtH(z.avgCloseHours)}</td>
                    <td className="mono">{fmtH(z.medianCloseHours)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid g2" style={{ marginBottom: 12 }}>
            <div>
              <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Validation-wise data</h2><small>count · percentage of each zone&apos;s issues · set by the named KAM after pick</small></div></div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>Validation</th><th>ISD</th><th>CTG</th><th>OSD</th><th>All</th></tr></thead>
                  <tbody>
                    {report.overall.validation.map((v) => (
                      <tr key={v.label}>
                        <td><b>{v.label}</b></td>
                        {report.zones.map((z) => {
                          const hit = z.validation.find((x) => x.label === v.label);
                          return <td key={z.zone} className="mono">{np(hit)}</td>;
                        })}
                        <td className="mono">{np(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div>
              <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Feedback &amp; validation coverage</h2><small>eligible = picked or later · given = non-empty value</small></div></div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>Zone</th><th>Eligible</th><th>Feedback given</th><th>Validation given</th></tr></thead>
                  <tbody>
                    {[...report.zones, { zone: 'All', coverage: report.overall.coverage }].map((z) => (
                      <tr key={z.zone}>
                        <td><b>{z.zone}</b></td>
                        <td className="mono">{fmtN(z.coverage.eligible)}</td>
                        <td className="mono">{np({ count: z.coverage.feedback.given, pct: z.coverage.feedback.pct })}</td>
                        <td className="mono">{np({ count: z.coverage.validation.given, pct: z.coverage.validation.pct })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="grid g2" style={{ marginBottom: 12 }}>
            <div>
              <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Top 10 best KAMs</h2><small>fastest median time-to-pick · {league.minVolume}+ issues</small></div></div>
              {leagueEmpty ? <div className="empty">No KAM has {league.minVolume}+ issues with a pick time.</div> : (
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead><tr><th>#</th><th>KAM</th><th>Issues</th><th>Picked</th><th>Avg pick</th><th>Median pick</th><th>Closed</th></tr></thead>
                    <tbody>
                      {league.top.map((k, i) => (
                        <tr key={k.kam}>
                          <td className="mono">{i + 1}</td><td><b>{k.kam}</b></td>
                          <td className="mono">{fmtN(k.total)}</td><td className="mono">{np(k.picked)}</td>
                          <td className="mono">{fmtM(k.avgPickMins)}</td><td className="mono">{fmtM(k.medianPickMins)}</td>
                          <td className="mono">{np(k.closed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Top 10 worst KAMs</h2><small>slowest median time-to-pick · {league.minVolume}+ issues</small></div></div>
              {leagueEmpty ? <div className="empty">No KAM qualifies in this range.</div> : (
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead><tr><th>#</th><th>KAM</th><th>Issues</th><th>Picked</th><th>Avg pick</th><th>Median pick</th><th>Closed</th></tr></thead>
                    <tbody>
                      {league.bottom.map((k, i) => (
                        <tr key={k.kam}>
                          <td className="mono">{i + 1}</td><td><b>{k.kam}</b></td>
                          <td className="mono">{fmtN(k.total)}</td><td className="mono">{np(k.picked)}</td>
                          <td className="mono">{fmtM(k.avgPickMins)}</td><td className="mono">{fmtM(k.medianPickMins)}</td>
                          <td className="mono">{np(k.closed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="card-h" style={{ marginBottom: 4 }}><div><h2>KAM scorecard</h2><small>{fmtN(report.kams.length)} KAMs · sorted by volume</small></div></div>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>KAM</th><th>Issues</th><th>Picked</th><th>Avg pick</th><th>Median pick</th>
                  <th>Closed</th><th>Avg close</th><th>Median close</th><th>Open</th>
                  <th>Feedback coverage</th><th>Validation coverage</th>
                </tr>
              </thead>
              <tbody>
                {report.kams.length === 0 && <tr><td colSpan={11}><div className="empty">No OPS-KAM issues in this range.</div></td></tr>}
                {report.kams.map((k) => (
                  <tr key={k.kam}>
                    <td><b>{k.kam}</b></td>
                    <td className="mono">{fmtN(k.total)}</td><td className="mono">{np(k.picked)}</td>
                    <td className="mono">{fmtM(k.avgPickMins)}</td><td className="mono">{fmtM(k.medianPickMins)}</td>
                    <td className="mono">{np(k.closed)}</td>
                    <td className="mono">{fmtH(k.avgCloseHours)}</td><td className="mono">{fmtH(k.medianCloseHours)}</td>
                    <td className="mono">{np(k.open)}</td>
                    <td className="mono">{np({ count: k.coverage.feedback.given, pct: k.coverage.feedback.pct })}</td>
                    <td className="mono">{np({ count: k.coverage.validation.given, pct: k.coverage.validation.pct })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">Pick time = raised → picked (minutes); close time = raised → closed (hours); timestamps decide the times, statuses decide the buckets. Closed = Resolved + Not Resolved. Coverage counts only issues past Raised (pick-first rule). Percentages are of the scope&apos;s issues and round to one decimal. KAMs with a blank name group under &quot;Not set&quot;.</p>
        </div>
      )}
    </div>
  );
}

export default function Admin() {
  const [masters, setMasters] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('hubs');
  const [q, setQ] = useState('');
  const [newHub, setNewHub] = useState(EMPTY_HUB);
  const [addFor, setAddFor] = useState(null); // 'cats' | 'users' | 'sla' | null: which tab's add form is open
  const [newCat, setNewCat] = useState(EMPTY_CAT);
  const [newUser, setNewUser] = useState(EMPTY_USER);
  const [newSetting, setNewSetting] = useState(EMPTY_SETTING);
  const [loadedAt, setLoadedAt] = useState(null);
  const [saving, setSaving] = useState(null); // entity being saved, or null
  const [saveMsg, setSaveMsg] = useState(null); // { entity, kind: 'ok' | 'bad', text }

  // Saves one Add form (super admin). The server validates and audits; the form resets on success.
  async function saveMaster(entity, data, reset) {
    setSaving(entity); setSaveMsg(null);
    try {
      const r = await fetch('/api/masters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entity, data }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setSaveMsg({ entity, kind: 'ok', text: `Saved ${j.entity_key}. The change is in the audit log.` });
      reset();
      load();
    } catch (e) {
      setSaveMsg({ entity, kind: 'bad', text: String(e.message || e) });
    } finally { setSaving(null); }
  }
  const msgFor = (entity) => (saveMsg && saveMsg.entity === entity ? (
    <div className={`box ${saveMsg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={saveMsg.kind === 'ok' ? 'status' : 'alert'}>{saveMsg.text}</div>
  ) : null);

  async function load() {
    try {
      const r = await fetch('/api/masters', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setMasters(j); setError(null); setLoadedAt(new Date().toISOString());
    } catch (e) { setError(String(e.message || e)); }
  }
  useEffect(() => { load(); }, []);

  const hubs = masters?.hubs || [];
  const cats = masters?.categories || [];
  const users = masters?.users || [];
  const config = masters?.config || [];
  const zones = useMemo(() => [...new Set(hubs.map((h) => h.zone).filter(Boolean))].sort(), [hubs]);
  const term = q.trim().toLowerCase();
  const hubRows = hubs.filter((h) => !term || `${h.hub_name} ${h.zone || ''} ${h.regional_lead || ''}`.toLowerCase().includes(term));
  const countOf = { hubs: hubs.length, cats: cats.length, users: users.length, sla: config.length };
  const setHubField = (k, v) => setNewHub((h) => ({ ...h, [k]: v }));
  const activeUsers = users.length;

  return (
    <div>
      <div className="ph">
        <PageTitle icon="layers" tone="slate" kicker="Admin & masters" title="Masters and access" sub="Hubs, categories, users and SLA settings live in the database. Every change is written to the audit log." />
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="chip"><span className="live" aria-hidden="true" />Live · database</span>
          <button type="button" className="btn" onClick={load} aria-label="Refresh">Refresh</button>
        </div>
      </div>

      {error && <div className="box box-bad" role="alert" style={{ marginBottom: 12 }}><b>Could not load masters.</b> {error}</div>}

      <div className="kpis">
        <div className="kpi"><div className="lab"><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-hub" /></svg>Hubs</div><div className="num">{fmtN(hubs.length)}</div><div className="delta muted">{fmtN(zones.length)} zones</div></div>
        <div className="kpi"><div className="lab"><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-category" /></svg>Categories</div><div className="num">{fmtN(cats.length)}</div><div className="delta muted">from the category master</div></div>
        <div className="kpi"><div className="lab"><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-team" /></svg>Active users</div><div className="num">{fmtN(activeUsers)}</div><div className="delta muted">CM · KAM · MX · admin</div></div>
        <div className="kpi"><div className="lab"><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-zone" /></svg>Zones</div><div className="num">{fmtN(zones.length)}</div><div className="delta muted">{zones.join(' · ') || '—'}</div></div>
      </div>

      <div className="card mt">
        <div className="card-h">
          <div role="tablist" aria-label="Admin sections" className="seg" style={{ flexWrap: 'wrap' }}>
            {TABS.map((t) => (
              <span key={t.key} role="tab" tabIndex={0} aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''}
                onClick={() => { setTab(t.key); setQ(''); setAddFor(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTab(t.key); setQ(''); setAddFor(null); } }}>
                {t.label}{countOf[t.key] !== undefined ? ` · ${fmtN(countOf[t.key])}` : ''}
              </span>
            ))}
          </div>
        </div>

        {!masters && !error && <div className="empty">Loading masters…</div>}

        {masters && tab === 'hubs' && <HubHealthPanel hubs={hubs} onPick={setQ} />}
        {masters && tab === 'hubs' && (
          <div className="admin-split">
            <div>
              <div className="search" style={{ maxWidth: 420, marginBottom: 12 }}>
                <input placeholder="Filter hubs by name, zone or regional lead…" aria-label="Filter hubs" value={q} onChange={(e) => setQ(e.target.value)} style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }} />
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>Hub name</th><th>Zone</th><th>Division</th><th>Regional lead</th><th>Status</th></tr></thead>
                  <tbody>
                    {hubRows.length === 0 && <tr><td colSpan={5}><div className="empty">No hubs match this filter.</div></td></tr>}
                    {hubRows.slice(0, 200).map((h) => (
                      <tr key={h.hub_name}>
                        <td><b>{h.hub_name}</b></td>
                        <td><span className="zc" style={{ borderColor: ZONE_COLOR[h.zone] || 'var(--line)' }}>{h.zone || '—'}</span></td>
                        <td>{h.division || '—'}</td>
                        <td>{h.regional_lead || '—'}</td>
                        <td><span className="pill p-ok">Active</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="note">Showing {fmtN(Math.min(200, hubRows.length))} of {fmtN(hubRows.length)} matching hubs. Hub changes are made in the database and shared with the zone sheets.</p>
            </div>

            <aside className="card admin-add" aria-label="Add hub">
              <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Add hub</h2><small>Super admin only · saves to the database</small></div></div>
              <div className="stack" style={{ gap: 12, marginTop: 14 }}>
                <div className="field">
                  <label htmlFor="new-hub-name">Hub name *</label>
                  <div className="fctl"><input id="new-hub-name" value={newHub.hub_name} onChange={(e) => setHubField('hub_name', e.target.value)} placeholder="e.g. Chattogram Central" /></div>
                </div>
                <div className="field">
                  <label htmlFor="new-hub-zone">Zone *</label>
                  <div className="fctl">
                    <select id="new-hub-zone" value={newHub.zone} onChange={(e) => setHubField('zone', e.target.value)}>
                      <option value="">Select zone…</option>
                      {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="new-hub-division">Division</label>
                  <div className="fctl"><input id="new-hub-division" value={newHub.division} onChange={(e) => setHubField('division', e.target.value)} /></div>
                </div>
                <div className="field">
                  <label htmlFor="new-hub-regional">Regional lead</label>
                  <div className="fctl"><input id="new-hub-regional" value={newHub.regional_lead} onChange={(e) => setHubField('regional_lead', e.target.value)} /></div>
                </div>
                <div className="field">
                  <label htmlFor="new-hub-cluster">Cluster lead</label>
                  <div className="fctl"><input id="new-hub-cluster" value={newHub.cluster_lead} onChange={(e) => setHubField('cluster_lead', e.target.value)} /></div>
                </div>
                <p className="note" style={{ margin: 0 }}>Saves to the database only. The hub response sheet is not changed.</p>
                {msgFor('hub')}
                <button type="button" className="btn bee" disabled={saving === 'hub'} onClick={() => saveMaster('hub', newHub, () => setNewHub(EMPTY_HUB))} style={{ justifyContent: 'center' }}>{saving === 'hub' ? 'Saving…' : 'Save hub'}</button>
              </div>
            </aside>
          </div>
        )}

        {masters && tab === 'cats' && (
          <div className={addFor === 'cats' ? 'admin-split' : undefined}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                <span className="muted small">{fmtN(cats.length)} categories</span>
                <button type="button" className="btn bee" aria-expanded={addFor === 'cats'} onClick={() => setAddFor(addFor === 'cats' ? null : 'cats')}>{addFor === 'cats' ? 'Close form' : '+ Add category'}</button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>Issue category</th><th>Sub-category</th><th>Issue type</th><th>Side</th><th>Status</th></tr></thead>
                  <tbody>
                    {cats.length === 0 && <tr><td colSpan={5}><div className="empty">No categories.</div></td></tr>}
                    {cats.map((c) => {
                      const [p, cls] = PRI_BY_TYPE[c.issue_type] || ['—', 'pill p-res'];
                      return (
                        <tr key={`${c.category}|${c.sub_category}`}>
                          <td>{c.category}</td>
                          <td>{c.sub_category}</td>
                          <td><span className={cls}>{c.issue_type ? `${p} · ${c.issue_type}` : '—'}</span></td>
                          <td className="mono">{c.side || '—'}</td>
                          <td><span className="pill p-ok">Active</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {addFor === 'cats' && (
              <aside className="card admin-add" aria-label="Add category">
                <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Add category</h2><small>Super admin only · saves to the category master</small></div></div>
                <div className="stack" style={{ gap: 12, marginTop: 14 }}>
                  <Field id="new-cat-category" label="Issue category" required><input id="new-cat-category" value={newCat.category} onChange={(e) => setNewCat({ ...newCat, category: e.target.value })} placeholder="e.g. Pickup Issue" /></Field>
                  <Field id="new-cat-sub" label="Sub-category" required><input id="new-cat-sub" value={newCat.sub_category} onChange={(e) => setNewCat({ ...newCat, sub_category: e.target.value })} /></Field>
                  <Field id="new-cat-side" label="Side" required>
                    <select id="new-cat-side" value={newCat.side} onChange={(e) => setNewCat({ ...newCat, side: e.target.value })}>
                      {SIDES.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  </Field>
                  <Field id="new-cat-type" label="Issue type">
                    <select id="new-cat-type" value={newCat.issue_type} onChange={(e) => setNewCat({ ...newCat, issue_type: e.target.value })}>
                      <option value="">None</option>
                      {ISSUE_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  </Field>
                  {['sla_isd', 'sla_osd', 'sla_ctg'].map((k, i) => (
                    <Field key={k} id={`new-cat-${k}`} label={`SLA days · ${ZONES_LIST[i]}`}>
                      <input id={`new-cat-${k}`} type="number" min="1" value={newCat[k]} onChange={(e) => setNewCat({ ...newCat, [k]: e.target.value })} />
                    </Field>
                  ))}
                  {msgFor('category')}
                  <button type="button" className="btn bee" disabled={saving === 'category'} onClick={() => saveMaster('category', newCat, () => setNewCat(EMPTY_CAT))} style={{ justifyContent: 'center' }}>{saving === 'category' ? 'Saving…' : 'Save category'}</button>
                </div>
              </aside>
            )}
          </div>
        )}

        {masters && tab === 'users' && (
          <div className={addFor === 'users' ? 'admin-split' : undefined}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                <span className="muted small">{fmtN(users.length)} active users</span>
                <button type="button" className="btn bee" aria-expanded={addFor === 'users'} onClick={() => setAddFor(addFor === 'users' ? null : 'users')}>{addFor === 'users' ? 'Close form' : '+ Add user'}</button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Teams</th><th>Zone</th><th>Status</th></tr></thead>
                  <tbody>
                    {users.length === 0 && <tr><td colSpan={6}><div className="empty">No active users.</div></td></tr>}
                    {users.map((u) => {
                      const ro = ['hub_ops', 'regional_lead'].includes(u.role);
                      return (
                        <tr key={u.email}>
                          <td><b>{u.display_name || u.email}</b></td>
                          <td className="mono">{u.email}</td>
                          <td className="mono">{u.role}</td>
                          <td>{(u.teams || []).join(', ') || '—'}</td>
                          <td>{u.zone || '—'}</td>
                          <td><span className={`pill ${ro ? 'p-wait' : 'p-ok'}`}>{ro ? 'Read-only' : 'Active'}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {addFor === 'users' && (
              <aside className="card admin-add" aria-label="Add user">
                <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Add user</h2><small>Super admin only · the user can sign in with this role once saved</small></div></div>
                <div className="stack" style={{ gap: 12, marginTop: 14 }}>
                  <Field id="new-user-name" label="Name" required><input id="new-user-name" value={newUser.display_name} onChange={(e) => setNewUser({ ...newUser, display_name: e.target.value })} placeholder="e.g. Md. Rahim Uddin" /></Field>
                  <Field id="new-user-email" label="Email" required><input id="new-user-email" type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} placeholder="name@carrybee.com" /></Field>
                  <Field id="new-user-role" label="Role" required>
                    <select id="new-user-role" value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                      {ROLES.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  </Field>
                  <Field id="new-user-teams" label="Teams (comma separated)"><input id="new-user-teams" value={newUser.teams} onChange={(e) => setNewUser({ ...newUser, teams: e.target.value })} placeholder="e.g. KAM, CM" /></Field>
                  <Field id="new-user-zone" label="Zone"><select id="new-user-zone" value={newUser.zone} onChange={(e) => setNewUser({ ...newUser, zone: e.target.value })}><option value="">None</option>{ZONES_LIST.map((x) => <option key={x} value={x}>{x}</option>)}</select></Field>
                  {msgFor('user')}
                  <button type="button" className="btn bee" disabled={saving === 'user'} onClick={() => saveMaster('user', newUser, () => setNewUser(EMPTY_USER))} style={{ justifyContent: 'center' }}>{saving === 'user' ? 'Saving…' : 'Save user'}</button>
                </div>
              </aside>
            )}
          </div>
        )}

        {masters && tab === 'sla' && (
          <>
            <div className={addFor === 'sla' ? 'admin-split' : undefined}>
              <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                <span className="muted small">{fmtN(config.length)} settings</span>
                <button type="button" className="btn bee" aria-expanded={addFor === 'sla'} onClick={() => setAddFor(addFor === 'sla' ? null : 'sla')}>{addFor === 'sla' ? 'Close form' : '+ Add setting'}</button>
              </div>
                {config.length === 0 && <div className="empty">No settings found in app_config.</div>}
                <div className={addFor === 'sla' ? 'stack' : 'grid g3'} style={addFor === 'sla' ? { gap: 12 } : undefined}>
                  {config.map((c) => (
                    <div key={c.key} className="card">
                      <div className="kl">{c.key.replace(/_/g, ' ')}</div>
                      <div className="kv" style={{ fontSize: 20, wordBreak: 'break-word' }}>{typeof c.value === 'object' ? JSON.stringify(c.value) : String(c.value)}</div>
                      {c.description && <div className="ks">{c.description}</div>}
                    </div>
                  ))}
                </div>
              </div>
              {addFor === 'sla' && (
                <aside className="card admin-add" aria-label="Add setting">
                  <div className="card-h" style={{ marginBottom: 4 }}><div><h2>Add setting</h2><small>Super admin only · saves to app settings</small></div></div>
                  <div className="stack" style={{ gap: 12, marginTop: 14 }}>
                    <Field id="new-set-key" label="Setting key" required><input id="new-set-key" value={newSetting.key} onChange={(e) => setNewSetting({ ...newSetting, key: e.target.value })} placeholder="e.g. pick_hours" /></Field>
                    <Field id="new-set-value" label="Value (text or JSON)" required><input id="new-set-value" value={newSetting.value} onChange={(e) => setNewSetting({ ...newSetting, value: e.target.value })} placeholder='e.g. 4 or {"hours": 4}' /></Field>
                    <Field id="new-set-desc" label="Description"><input id="new-set-desc" value={newSetting.description} onChange={(e) => setNewSetting({ ...newSetting, description: e.target.value })} /></Field>
                    {msgFor('setting')}
                    <button type="button" className="btn bee" disabled={saving === 'setting'} onClick={() => saveMaster('setting', newSetting, () => setNewSetting(EMPTY_SETTING))} style={{ justifyContent: 'center' }}>{saving === 'setting' ? 'Saving…' : 'Save setting'}</button>
                  </div>
                </aside>
              )}
            </div>
            <p className="note">Rules in force: first comment within 2 hours of being raised (breach if none), pick within 4 hours, resolution within the category&apos;s SLA days for the issue&apos;s zone (category master, counted from the time raised; 72 hours when a category has no SLA). KAM follow-up at 2.5 hours from raising; CM first follow-up 2.5 hours after pick, then every 2 hours. Edit settings in the app_config table.</p>
            <p className="note">Zone change is an admin action from the issue drawer, and it is audited. The old sheet row is marked MOVED and a new row is appended with the same Issue ID.</p>
          </>
        )}

        {tab === 'kam' && <KamFunnelPanel />}
        {tab === 'report' && <HubReportPanel />}
        {tab === 'opskam' && <OpsKamReportPanel />}
        {tab === 'archive' && <ArchivePanel />}
      </div>
      <p className="note2">Last loaded {loadedAt ? formatDhaka(loadedAt) : '—'} (Dhaka). Refresh to see the latest masters.</p>
    </div>
  );
}

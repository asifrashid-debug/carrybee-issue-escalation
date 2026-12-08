'use client';
import DateRangeFilter from '../components/cw/DateRangeFilter';
import { useDateRange } from '../components/cw/useDateRange';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useVisibleInterval } from '../components/cw/useVisibleInterval';
import { getMe } from '../components/cw/meClient';
import ErrorBoundary from '../components/ErrorBoundary';
const IssueDrawer = dynamic(() => import('../components/IssueDrawer'), { ssr: false });
import CopyButton from '../components/CopyButton';
import EscalateButton from '../components/EscalateButton';
const ReescalateModal = dynamic(() => import('../components/ReescalateModal'), { ssr: false });
import { consignmentView, consignmentMatchesHub } from '../lib/reescalationIdentity.mjs';
import { ESCALATED_VIEW, escalatedLabel, isOnTeamSheet } from '../lib/escalateTo.mjs';
import RetrySheetButton from '../components/RetrySheetButton';
import { isViewOnlyFor } from '../lib/roles';
import HiveStatus from '../components/HiveStatus';
import IssueCard from '../components/IssueCard';
import IssueCardViewToggle, { useIssueCardView } from '../components/IssueCardViewToggle';
import { useAnalytics } from '../components/useAnalytics';
import { fmtN } from '../components/cw/format';
import { pie, stackbar } from '../components/cw/chartlib';
const BRAND = { bee: '#FFCC00', mint: '#00E5A0', flare: '#FF5470', azure: '#37A9FF', violet: '#A78BFA' };
const ZONE_COLOR = { ISD: BRAND.bee, OSD: BRAND.azure, CTG: BRAND.violet };
const PRI_COLOR = { P1: BRAND.flare, P2: BRAND.bee, P3: BRAND.mint, P4: '#A3A1A8' };
import { formatDhaka, hoursSince } from '../lib/time';
import {
  PRI_PILL,
  initials,
  spanText,
  sla,
  pickLine,
  fbText,
  hubText,
  trackerCardNext,
  cardStatus,
  opsResponseSla,
  slaBreachTags,
  feedbackTag,
  feedbackFactTone,
} from '../lib/trackerCard.mjs';

const PAGE = 20;
const ZONES = ['ISD', 'OSD', 'CTG'];
const LIST_VIEWS = ['mine', 'unpicked', 'awaiting', 'resolved_week', 'resolved', 'open', 'breaches', ESCALATED_VIEW];
const OPS_STATUSES = ['New', 'Picked', 'In Progress', 'On Hold', 'Resolved', 'Unresolved'];
// KAM-OPS segment tabs (update: role-based KAM / CM sections). KAM roles see the KAM tab, CM roles
// the CM tab; every other role (MX, ops, leads, admin) sees both. MX members see every issue (view only),
// so they start on All Escalations like admin.
const KAM_ROLES = ['requester', 'team_lead'];
const CM_ROLES = ['cm_member', 'cm_lead'];
const SEG_SUBS = {
  kam: [
    { key: 'mx', label: 'Issues from MX · assigned to KAM' },
    { key: 'mine', label: 'My raised issues' },
  ],
  cm: [
    { key: 'mx_cm', label: 'MX · assigned to CM' },
    { key: 'mx_kam', label: 'MX · assigned to KAM' },
    { key: 'cm_mine', label: 'CM raised issues' },
  ],
};
const SEEN_UPDATES_KEY = 'cb_seen_updates';

// Segment state → query params. MX segments also pin the channel; "raised" sub-tabs filter on the raiser's email.
function segParams(seg, email) {
  if (!seg) return {};
  if (seg.sub === 'mine' || seg.sub === 'cm_mine') return email ? { mine: email } : {};
  if (seg.section === 'kam' && seg.sub === 'mx') return { channel: 'MX', assignee: 'kam' };
  if (seg.section === 'cm' && seg.sub === 'mx_cm') return { channel: 'MX', assignee: 'cm' };
  if (seg.section === 'cm' && seg.sub === 'mx_kam') return { channel: 'MX', assignee: 'kam' };
  return {};
}
const COLUMNS = [
  { key: 'pick', title: 'Needs pick', params: { view: 'unpicked' }, listView: 'unpicked' },
  { key: 'await', title: 'Awaiting first comment', params: { view: 'awaiting' }, listView: 'awaiting' },
  { key: 'prog', title: 'In progress', params: { ops_issue_status: 'In Progress' }, listView: 'all' },
  { key: 'done', title: 'Resolved this week', params: { view: 'resolved_week' }, listView: 'resolved_week' },
];

// Query string for /api/escalations. Filters and view come from state; extra overrides (page, board columns).
function buildQuery(f, extra = {}) {
  const p = new URLSearchParams();
  if (f.zone) p.set('zone', f.zone);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  const listView = LIST_VIEWS.includes(f.view) ? f.view : '';
  const base = {
    view: listView,
    search: f.search,
    priority_scale: f.prio,
    channel: f.channel,
    assignee: f.assignee,
    mine: f.mine,
    issue_status: f.istat,
    ops_issue_status: f.ostat,
    feedback: f.view === 'failures' ? 'failure' : '',
    pick: f.view === 'pick_failures' ? 'failure' : '',
    page: f.page,
    pageSize: PAGE,
  };
  Object.entries({ ...base, ...extra }).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
  return p.toString();
}

// Export helpers. Excel is written as SpreadsheetML (.xml), which Excel opens directly.
function download(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const EXPORT_HEAD = ['Issue ID', 'Timestamp (Dhaka)', 'Channel', 'Zone', 'Concern Hub', 'Consignment ID', 'Merchant', 'Category', 'Issue Status', 'Ops Status', 'Priority', 'Raised by', 'Age (h)', 'SLA'];
function exportRow(e) {
  const consignment = consignmentView(e.consignment_id, e.concern_hub).value || '';
  return [e.issue_id, formatDhaka(e.submitted_at), e.channel || '', e.zone || '', e.concern_hub || '', consignment, e.merchant_name || '', e.issue_category || '', e.issue_status || '', e.ops_issue_status || '', e.priority_scale || '', e.email || '', hoursSince(e.submitted_at).toFixed(1), sla(e).text];
}
function toCsv(rows) {
  return [EXPORT_HEAD, ...rows.map(exportRow)].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}
function toSpreadsheetML(rows) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const cell = (v) => `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`;
  const body = [EXPORT_HEAD, ...rows.map(exportRow)].map((r) => `<Row>${r.map(cell).join('')}</Row>`).join('');
  return `<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Escalations"><Table>${body}</Table></Worksheet></Workbook>`;
}

// Search box owns its keystrokes: typing re-renders only this input, and the
// query lifts to the tracker 350ms after typing stops, so the list, KPIs and
// chips stay still while someone is mid-word on mobile.
function TrackerSearchInput({ onRaw, onQuery }) {
  const [value, setValue] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onChange = (e) => {
    const v = e.target.value;
    setValue(v);
    onRaw(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onQuery(v), 350);
  };
  return (
    <label className="search">
      <span aria-hidden="true">⌕</span>
      <input type="search" placeholder="Search issue ID, consignment or merchant" aria-label="Search issues" value={value} onChange={onChange} style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }} />
    </label>
  );
}

export default function Tracker() {
  // Summary view: the tracker only needs KPI tiles, zone/priority bars and the breach trend (not the full dashboard payload).
  const analytics = useAnalytics('summary');
  const { data: stats } = analytics;
  const [me, setMe] = useState(null);
  const [view, setView] = useState('all');
  const [zone, setZone] = useState('');
  const [search, setSearch] = useState(''); // the query, lifted 350ms after typing stops
  const searchRef = useRef(''); // raw text as typed, so exports never lag the input
  const listRequestRef = useRef(null);
  const [prio, setPrio] = useState('');
  const [channel, setChannel] = useState('');
  const [istat, setIstat] = useState('');
  const [ostat, setOstat] = useState('');
  const { range, ready } = useDateRange();
  const [panel, setPanel] = useState(null); // null | 'filters'
  const [page, setPage] = useState(1);
  const [board, setBoard] = useState(null);
  const [list, setList] = useState({ rows: [], count: 0 });
  const [loaded, setLoaded] = useState(false); // true after the first successful list load
  const [resolvedWeek, setResolvedWeek] = useState(null);
  const [viewCounts, setViewCounts] = useState({});
  const [exportOpen, setExportOpen] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState(null);
  const [updated, setUpdated] = useState(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState(null);
  const [escNotice, setEscNotice] = useState(null); // result of an Escalate to action on a card
  const [reescalateIssue, setReescalateIssue] = useState(null);
  const [review, setReview] = useState(null); // { outcome, will, skipped } from the review step
  const [cardView, setCardView] = useIssueCardView();
  const [seg, setSeg] = useState(null); // { section: 'kam'|'cm', sub } — KAM/CM segment tabs
  const [seenUpdates, setSeenUpdates] = useState({}); // issueId → tracker_update.at already seen in the drawer

  const user = me || { email: '', role: '—' };
  const canSeeFailures = ['team_lead', 'cm_lead', 'admin', 'management'].includes(user.role);
  const canSeePickFailures = ['cm_lead', 'admin', 'management'].includes(user.role);
  const isLead = ['team_lead', 'cm_lead', 'admin'].includes(user.role); // bulk KAM feedback: team leads, CM leads, admin
  const canBulkResolve = ['team_lead', 'admin'].includes(user.role); // bulk resolve: team leads (and admin) only
  const filterCount = [prio, channel, istat, ostat].filter(Boolean).length;
  // Segment tabs per role: KAM roles get the KAM tab only, CM roles the CM tab only, everyone else both.
  const segTabs = !me ? [] : KAM_ROLES.includes(me.role) ? ['kam'] : CM_ROLES.includes(me.role) ? ['cm'] : ['kam', 'cm'];

  const load = useCallback(async () => {
    if (!ready) return;
    const controller = new AbortController();
    listRequestRef.current?.abort();
    listRequestRef.current = controller;
    setLoading(true);
    const sp = segParams(seg, user.email);
    const f = { zone, view, search, prio, channel: sp.channel || channel, assignee: sp.assignee || '', mine: sp.mine || '', istat, ostat, page, from: range.from, to: range.to };
    try {
      if (view === 'board') {
        const res = await Promise.all(COLUMNS.map((c) =>
          fetch(`/api/escalations?${buildQuery({ zone, from: range.from, to: range.to }, { ...c.params, ...sp, pageSize: 6 })}`, { cache: 'no-store', signal: controller.signal }).then((r) => r.json())));
        const failed = res.find((r) => r.error);
        if (failed) throw new Error(failed.error);
        const b = {};
        COLUMNS.forEach((c, i) => { b[c.key] = { count: res[i].count || 0, rows: res[i].data || [] }; });
        setBoard(b);
        setResolvedWeek(b.done?.count ?? null);
      } else {
        const j = await fetch(`/api/escalations?${buildQuery(f)}`, { cache: 'no-store', signal: controller.signal }).then((r) => r.json());
        if (j.error) throw new Error(j.error);
        setList({ rows: j.data || [], count: j.count || 0 });
        // Resolved-this-week count for the KPI card comes back with the list (same scope), one request not two
        if (j.resolved_week != null) setResolvedWeek(j.resolved_week);
      }
      setError(null);
      setUpdated(new Date());
      setLoaded(true);
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e.message || e));
    } finally {
      if (listRequestRef.current === controller) {
        listRequestRef.current = null;
        setLoading(false);
      }
    }
  }, [zone, view, search, prio, channel, istat, ostat, page, ready, range.from, range.to, seg, me]);

  useEffect(() => {
    getMe().then(setMe).catch(() => {});
    const o = new URLSearchParams(window.location.search).get('open');
    if (o) openIssue(o);
    try {
      const seen = JSON.parse(window.localStorage.getItem(SEEN_UPDATES_KEY) || '{}');
      if (seen && typeof seen === 'object') setSeenUpdates(seen);
    } catch { /* no stored seen-state: cards start highlighted as before */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Role → default segment: KAM roles land on their MX tab, CM roles on theirs; others start unsegmented.
  useEffect(() => {
    if (!me) return;
    setSeg((s) => {
      if (s) return s;
      if (KAM_ROLES.includes(me.role)) return { section: 'kam', sub: 'mx' };
      if (CM_ROLES.includes(me.role)) return { section: 'cm', sub: 'mx_cm' };
      return null;
    });
  }, [me]);

  // The drawer can be open before its row exists (deep link ?open=). Re-check once rows arrive so
  // an open issue's glow is marked seen; later refreshes keep it seen for the update on screen.
  useEffect(() => {
    if (openId) markSeen(openId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, list]);

  useEffect(() => {
    load();
    return () => listRequestRef.current?.abort();
  }, [load]);
  // Counts for the My and Feedback failures chips: count-only requests (pageSize 1), same 30s refresh.
  const loadCounts = useCallback(async () => {
    if (!ready) return;
    const want = ['mine', ESCALATED_VIEW, ...(canSeeFailures ? ['failures'] : [])];
    const out = {};
    await Promise.all(want.map(async (v) => {
      try {
        const j = await fetch(`/api/escalations?${buildQuery({ view: v, from: range.from, to: range.to }, { pageSize: 1 })}`, { cache: 'no-store' }).then((r) => r.json());
        if (!j.error) out[v] = j.count || 0;
      } catch { /* chip stays hidden */ }
    }));
    setViewCounts((c) => ({ ...c, ...out }));
  }, [canSeeFailures, ready, range.from, range.to]);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  // One timer for the list (or board) and the chip counts, every 60s while the tab is visible (it was two 30s timers).
  // The tab coming back into view after a long gap still refreshes straight away.
  useVisibleInterval(() => { load(); loadCounts(); }, 60000);
  useEffect(() => { setPage(1); }, [search, prio, channel, istat, ostat, zone, view, seg]);
  useEffect(() => { setSelected(new Set()); setReview(null); }, [zone, view, page, search, prio, channel, istat, ostat, seg]);

  // Views bar: zone chips set the zone; the other views set the view. Zone and view stay in step.
  const views = [
    { key: 'all', label: 'All Escalations' },
    { key: 'mine', label: 'My Escalations' },
    { key: 'unpicked', label: 'Unpicked Queue' },
    { key: 'awaiting', label: 'Awaiting 1st Response' },
    { key: 'resolved_week', label: 'Resolved This Week' },
    ...ZONES.map((z) => ({ key: z, label: `${z} Zone` })),
    { key: 'board', label: 'Board' },
    ...(canSeePickFailures ? [{ key: 'pick_failures', label: 'Pick Failures' }] : []),
    ...(canSeeFailures ? [{ key: 'failures', label: 'Feedback Failures' }] : []),
  ];
  const activeKey = ZONES.includes(zone) ? zone : view;
  function chooseView(key) {
    setSeg(null); // a standard view chip/KPI replaces the KAM/CM segment
    if (ZONES.includes(key)) { setZone(key); setView('all'); return; }
    setZone(''); setView(key);
  }
  // KAM/CM segment tabs. Clicking the active section again clears it (back to the standard views).
  function pickSection(section) {
    setSeg((s) => (s && s.section === section ? null : { section, sub: SEG_SUBS[section][0].key }));
    setZone(''); setView('all'); setPage(1);
  }
  function pickSeg(section, sub) {
    setSeg({ section, sub });
    setZone(''); setView('all'); setPage(1);
  }
  // Opening an issue records the update time that card was showing, so its glow stops once seen —
  // a newer update later highlights it again. Stored per browser.
  function markSeen(id) {
    const boardRows = board ? Object.values(board).flatMap((c) => c.rows || []) : [];
    const row = list.rows.find((r) => r.issue_id === id) || boardRows.find((r) => r.issue_id === id);
    const at = row?.tracker_update?.at;
    if (!at) return;
    setSeenUpdates((prev) => {
      if (prev[id] && prev[id] >= at) return prev;
      const next = { ...prev, [id]: at };
      try { window.localStorage.setItem(SEEN_UPDATES_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }
  function openIssue(id) {
    markSeen(id);
    setOpenId(id);
  }
  function scrollToQueue() {
    const el = document.getElementById('queue');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Export the same rows the list shows (all pages, capped at 1,000).
  async function exportRows() {
    const sp = segParams(seg, user.email);
    const out = [];
    for (let p = 1; p <= 10; p++) {
      const j = await fetch(`/api/escalations?${buildQuery({ zone, view, search: searchRef.current, prio, channel: sp.channel || channel, assignee: sp.assignee || '', mine: sp.mine || '', istat, ostat, page: p, from: range.from, to: range.to }, { pageSize: 100 })}`, { cache: 'no-store' }).then((r) => r.json());
      if (j.error) throw new Error(j.error);
      out.push(...(j.data || []));
      if ((j.data || []).length < 100) break;
    }
    return out;
  }
  async function doExport(kind) {
    setExporting(true);
    try {
      const rows = await exportRows();
      const stamp = new Date().toISOString().slice(0, 10);
      if (kind === 'csv') download(`escalations-${stamp}.csv`, toCsv(rows), 'text/csv');
      else download(`escalations-${stamp}.xml`, toSpreadsheetML(rows), 'application/vnd.ms-excel');
      if (rows.length >= 1000) setError('Export stopped at 1,000 rows. Narrow the filters to get the rest.');
    } catch (e) {
      setError(`Export failed: ${e.message || e}`);
    } finally {
      setExporting(false);
    }
  }

  // Team leads resolve selected issues in bulk (status only) — they leave the active queue at once.
  async function bulkResolve() {
    const ids = [...selected];
    if (!ids.length) return;
    const ok = window.confirm(`Mark ${ids.length} issue${ids.length === 1 ? '' : 's'} as resolved?\n\nThey leave the active queue and appear under the Resolved view.`);
    if (!ok) return;
    setBulkBusy(true);
    setBulkMsg(null);
    try {
      const r = await fetch('/api/escalations/bulk-resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ issue_ids: ids }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Resolve failed.');
      const parts = [`${j.updated.length} resolved`];
      if (j.skipped.length) parts.push(`${j.skipped.length} skipped`);
      if (j.failed.length) parts.push(`${j.failed.length} failed`);
      setBulkMsg(`${parts.join(' · ')}.`);
      setSelected(new Set());
      load();
    } catch (e) {
      setBulkMsg(`Could not resolve: ${e.message}`);
    } finally {
      setBulkBusy(false);
    }
  }

  const pageIds = list.rows.map((r) => r.issue_id);
  const pageAllSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  function toggleSel(id) {
    setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  function togglePage() {
    setSelected((cur) => { const n = new Set(cur); pageIds.forEach((id) => { if (pageAllSelected) n.delete(id); else n.add(id); }); return n; });
  }
  // Step 1 (review): ask the server which selected issues would change. Writes nothing.
  async function reviewBulk(outcome) {
    const ids = [...selected];
    if (!ids.length) return;
    setBulkBusy(true);
    setBulkMsg(null);
    try {
      const r = await fetch('/api/escalations/bulk-feedback/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ issue_ids: ids, outcome }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Review failed');
      setReview({ outcome, will: j.will_resolve, skipped: j.skipped });
    } catch (e) {
      setBulkMsg(`Could not review: ${e.message || e}`);
    } finally {
      setBulkBusy(false);
    }
  }
  // Step 2 (confirm): the server re-checks scope and blocks at write time, then writes.
  async function bulkFeedback(outcome, ids) {
    if (!ids.length) return;
    setBulkBusy(true);
    setBulkMsg(null);
    try {
      const r = await fetch('/api/escalations/bulk-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ issue_ids: ids, outcome }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Bulk update failed');
      const parts = [`${j.updated.length} set to ${outcome}`];
      if (j.skipped.length) parts.push(`${j.skipped.length} skipped`);
      if (j.failed.length) parts.push(`${j.failed.length} failed`);
      setBulkMsg(`${parts.join(' · ')}.`);
      setSelected(new Set());
      setReview(null);
      load();
    } catch (e) {
      setBulkMsg(`Could not update: ${e.message || e}`);
    } finally {
      setBulkBusy(false);
    }
  }

  const k = stats?.kpi;
  const zoneOpen = stats ? stats.zones.map((z) => `${z.zone}: ${fmtN(z.open)}`).join(' · ') : '';
  const lastSynced = updated ? formatDhaka(updated.toISOString()) : '—';
  const showList = ['all', 'mine', 'unpicked', 'awaiting', 'resolved_week', 'resolved', 'open', 'breaches', ESCALATED_VIEW, 'failures', 'pick_failures'].includes(view);
  const total = k?.total || 0;
  const stages = k ? [
    { label: 'Picked', value: k.picked },
    { label: '1st comment', value: k.responded },
    { label: 'Resolved', value: k.resolved },
  ] : [];
  const zoneTotal = (z) => stats?.zones?.find((r) => r.zone === z)?.total;
  const zoneBars = (stats?.zones || []).map((z) => ({ label: z.zone, value: z.open, color: ZONE_COLOR[z.zone] }));
  const zoneBarTotal = zoneBars.reduce((a, b) => a + b.value, 0) || 1;
  const priRows = (stats?.priorities || []).map((p) => ({ label: p.label, open: p.open, color: PRI_COLOR[p.label] }));
  const chipDefs = [
    { key: 'all', label: 'Active issues', n: k?.open },
    { key: 'mine', label: 'My escalations', n: viewCounts.mine },
    { key: 'unpicked', label: 'Unpicked queue', n: k?.unpicked },
    { key: 'awaiting', label: 'Awaiting 1st response', n: k?.awaitingResponse },
    { key: 'resolved', label: 'Resolved', n: k?.resolved },
    { key: 'resolved_week', label: 'Resolved this week', n: resolvedWeek },
    { key: ESCALATED_VIEW, label: 'Escalated', n: viewCounts[ESCALATED_VIEW] },
    { key: 'ISD', label: 'ISD zone', n: zoneTotal('ISD') },
    { key: 'OSD', label: 'OSD zone', n: zoneTotal('OSD') },
    ...(canSeeFailures ? [{ key: 'failures', label: 'Feedback failures', n: viewCounts.failures }] : []),
  ]; // every chip renders from the first paint (fmtN shows '—' until its count arrives)
  const moreOpts = [
    { key: 'open', label: 'Open escalations' },
    { key: 'breaches', label: 'Current SLA overdue' },
    { key: 'CTG', label: 'CTG zone' },
    ...(canSeePickFailures ? [{ key: 'pick_failures', label: 'Pick failures' }] : []),
    { key: 'board', label: 'Board view' },
  ];
  const moreOn = moreOpts.some((o) => o.key === activeKey) ? activeKey : '';
  const pages = Math.max(1, Math.ceil(list.count / PAGE));

  // Past SLA: change vs a week ago and a 14-day spark, from live data (same rules as the breach count).
  const bt = stats?.breachTrend;
  const btDelta = bt ? (bt.delta > 0 ? `+${fmtN(bt.delta)} vs last week` : bt.delta < 0 ? `−${fmtN(-bt.delta)} vs last week` : 'No change vs last week') : null;
  // Each KPI tile opens the matching list view (click or Enter/Space).
  const kpiItems = [
    { label: 'Open escalations', value: fmtN(k?.open), sub: stats ? zoneOpen : '…', icon: 'escalation', view: 'open' },
    { label: 'Awaiting business pick', value: fmtN(k?.unpicked), sub: 'CM-assigned issues waiting for Pick', icon: 'pick', view: 'unpicked' },
    { label: 'Awaiting first response', value: fmtN(k?.awaitingResponse), sub: 'open, no first comment yet', icon: 'sla', view: 'awaiting' },
    { label: 'Current SLA overdue', value: fmtN(k?.breaches), sub: 'comment, pick, resolution, feedback or follow-up', icon: 'breach', good: false, view: 'breaches' },
  ];
  const pieHtml = pie({ segments: priRows.map((p) => ({ value: p.open, color: p.color })), size: 120 });
  const stackHtml = stackbar(zoneBars.map((z) => ({ label: z.label, value: z.value, color: z.color })));

  return (
    <div id="tracker">
      <div className="ph">
        <div>
          <div className="kicker">Tracker · live feed · synced {lastSynced}</div>
          <h1>Needs attention</h1>
          <p className="sub">Triage first. The queue is the main column and charts give context beside it.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <DateRangeFilter />
          <TrackerSearchInput
            onRaw={(v) => { searchRef.current = v; listRequestRef.current?.abort(); }}
            onQuery={setSearch}
          />
          <button type="button" className="btn" aria-expanded={panel === 'filters'} onClick={() => setPanel(panel === 'filters' ? null : 'filters')}>
            Filters{filterCount ? ` (${filterCount})` : ''}
          </button>
          <button type="button" className="btn" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <div style={{ position: 'relative' }}>
            <button type="button" className="btn primary" aria-haspopup="menu" aria-expanded={exportOpen} disabled={exporting} onClick={() => setExportOpen((o) => !o)}>{exporting ? 'Exporting…' : 'Export'}</button>
            {exportOpen && (
              <div role="menu" className="card" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 170, padding: 6 }}>
                <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); doExport('csv'); }}>CSV</button>
                <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); doExport('xls'); }}>Excel (XML)</button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="kpis" role="group" aria-label="Tracker KPIs">
        {kpiItems.map((kpi) => (
          <div
            key={kpi.label}
            className="kpi kpi-click"
            role="button"
            tabIndex={0}
            aria-label={`Show issues: ${kpi.label}`}
            onClick={() => { chooseView(kpi.view); scrollToQueue(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseView(kpi.view); scrollToQueue(); } }}
          >
            <div className="lab">
              <svg className="ic" aria-hidden="true"><use href={`#i-${kpi.icon}`} /></svg>
              {kpi.label}
            </div>
            <div className="num">{kpi.value}</div>
            <div className="delta muted">{kpi.sub}</div>
          </div>
        ))}
      </div>

      {me && segTabs.length > 0 && (
        <div style={{ margin: '16px 0 0' }}>
          <div className="chips" role="tablist" aria-label="Tracker sections">
            {segTabs.map((sec) => (
              <button key={sec} type="button" role="tab" aria-selected={seg?.section === sec} className={`chip${seg?.section === sec ? ' on' : ''}`} onClick={() => pickSection(sec)}>
                {sec === 'kam' ? 'KAM' : 'CM'}
              </button>
            ))}
            {seg && <span className="muted small" style={{ alignSelf: 'center' }}>Segmented view · click the active tab to clear</span>}
          </div>
          {seg && (
            <div className="chips" role="tablist" aria-label="Section views" style={{ marginTop: 8 }}>
              {SEG_SUBS[seg.section].map((sub) => (
                <button key={sub.key} type="button" role="tab" aria-selected={seg.sub === sub.key} className={`chip${seg.sub === sub.key ? ' on' : ''}`} onClick={() => pickSeg(seg.section, sub.key)}>
                  {sub.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!seg && (
        <div style={{ margin: '16px 0' }}>
          <div className="chips" role="group" aria-label="Tracker views">
            {chipDefs.map((c) => (
              <button key={c.key} type="button" className={`chip ${activeKey === c.key ? 'on' : ''}`} aria-pressed={activeKey === c.key} onClick={() => chooseView(c.key)}>
                {c.label} <b>{fmtN(c.n)}</b>
              </button>
            ))}
            <select className="chip" aria-label="More views" value={moreOn} onChange={(e) => { if (e.target.value) chooseView(e.target.value); }} style={{ paddingRight: 12 }}>
              <option value="">More views</option>
              {moreOpts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </div>
        </div>
      )}

      {view !== 'board' && (
        <div className="icard-list-toolbar">
          <span className="muted small">{fmtN(list.count)} issue{list.count === 1 ? '' : 's'} in this view</span>
          <IssueCardViewToggle value={cardView} onChange={setCardView} />
        </div>
      )}

      {error && <div className="box box-bad" role="alert" style={{ marginBottom: 16 }}>Could not load issues: {error}</div>}

      {panel && (
        <div className="card" style={{ marginBottom: 16 }}>
          {panel === 'filters' && (
            <div className="grid g4" role="group" aria-label="Filters">
              <div><label className="flabel">Priority</label><div className="fctl"><select value={prio} onChange={(e) => setPrio(e.target.value)}><option value="">All priorities</option><option value="P1">P1 · Critical</option><option value="P2">P2 · Urgent</option><option value="P3">P3 · Regular</option></select></div></div>
              <div><label className="flabel">Channel</label><div className="fctl"><select value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">All channels</option><option value="KAM">KAM</option><option value="MX">MX</option></select></div></div>
              <div><label className="flabel">Issue status</label><div className="fctl"><select value={istat} onChange={(e) => setIstat(e.target.value)}><option value="">Any</option><option>Open</option><option>Reopened</option><option>Resolved</option><option>Closed</option></select></div></div>
              <div><label className="flabel">Ops status</label><div className="fctl"><select value={ostat} onChange={(e) => setOstat(e.target.value)}><option value="">Any</option>{OPS_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div></div>
              <div style={{ gridColumn: '1 / -1' }}><button type="button" className="btn" onClick={() => { setPrio(''); setChannel(''); setIstat(''); setOstat(''); }}>Clear filters</button></div>
            </div>
          )}
        </div>
      )}

      {view === 'board' ? (
        <div className="grid g4 trk-page">
          {COLUMNS.map((c) => {
            const col = board?.[c.key];
            return (
              <section key={c.key} className="card" aria-label={c.title}>
                <div className="card-h"><h2>{c.title}</h2><span className="zc">{col ? fmtN(col.count) : '…'}</span></div>
                {!col && <div className="muted">Loading…</div>}
                {col && col.rows.length === 0 && <div className="muted">Nothing here right now.</div>}
                {col && col.rows.map((e) => {
                  const s = sla(e);
                  const pl = pickLine(e);
                  const status = cardStatus(e, s);
                  const showStatus = status.kind === 'ops' || status.kind === 'kam' || status.kind === 'feedback';
                  return (
                    <button key={e.issue_id} type="button" className="qi" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', width: '100%', textAlign: 'left', marginBottom: 10, cursor: 'pointer' }} onClick={() => openIssue(e.issue_id)}>
                      <span className="mono">{e.issue_id}</span>
                      <span className="meta">{e.issue_category || 'Uncategorised'}</span>
                      <span className="meta">{e.zone} · {e.concern_hub || '—'}</span>
                      <span className={showStatus ? (status.tone === 'p-breach' ? 'sla-bad' : status.tone === 'p-wait' ? 'sla-warn' : 'sla-ok') : (pl?.cls || (s.state === 'br' ? 'sla-bad' : s.state === 'risk' ? 'sla-warn' : 'sla-ok'))}>{showStatus ? status.label : (pl?.text || s.text)}</span>
                    </button>
                  );
                })}
                {col && col.count > col.rows.length && (
                  <button type="button" className="btn" style={{ marginTop: 10 }} onClick={() => chooseView(c.listView)}>Show all {fmtN(col.count)}</button>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid split">
          <div>
            {view === 'pick_failures' && <div className="box box-bad" style={{ marginBottom: 12 }}>Pick failures: a CM member missed the pick SLA and did not justify it within 24h, twice. Raised to the CM Lead.</div>}
            {view === 'failures' && <div className="box box-bad" style={{ marginBottom: 12 }}>Feedback failures: the KAM or CM owner missed the 24h window after 2 justifications. Raised to the Team Lead to record feedback.</div>}
            {isLead && selected.size > 0 && (
              <div className="bulk-bar" role="region" aria-label="Bulk actions">
                <b>{selected.size} selected</b>
                {canBulkResolve && <button type="button" className="btn bee sm" disabled={bulkBusy} onClick={bulkResolve}>{bulkBusy ? 'Working…' : `Mark resolved (${selected.size})`}</button>}
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => reviewBulk('Resolved')}>{bulkBusy ? 'Checking…' : 'Review: mark Resolved'}</button>
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => reviewBulk('Not Resolved')}>Review: mark Not Resolved</button>
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => { setSelected(new Set()); setReview(null); }}>Clear</button>
                <span className="muted small">Resolve: team leads, admin · Feedback: team leads, CM leads, admin · up to 50 at a time</span>
              </div>
            )}
            {isLead && review && (
              <div className="box" role="region" aria-label="Review bulk KAM feedback" style={{ marginBottom: 12 }}>
                <b>Review: set {review.will.length} to {review.outcome}</b>
                {review.will.length > 0 && (
                  <ul style={{ margin: '6px 0', maxHeight: 180, overflowY: 'auto' }}>
                    {review.will.map((w) => (
                      <li key={w.issue_id}>{w.issue_id} · {w.zone} · {w.concern_hub} · Ops {w.ops_issue_status} · KAM {w.kam_feedback_status}{review.outcome === 'Resolved' && !w.has_hub_response ? ' · no hub response (admin only)' : ''}</li>
                    ))}
                  </ul>
                )}
                {review.skipped.length > 0 && (
                  <>
                    <div style={{ marginTop: 8 }}><b>Skipped: {review.skipped.length}</b></div>
                    <ul style={{ margin: '6px 0', maxHeight: 180, overflowY: 'auto' }}>
                      {review.skipped.map((s) => <li key={s.issue_id}>{s.issue_id} · {s.reason}</li>)}
                    </ul>
                  </>
                )}
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn bee sm" disabled={bulkBusy || review.will.length === 0} onClick={() => bulkFeedback(review.outcome, review.will.map((w) => w.issue_id))}>{bulkBusy ? 'Saving…' : `Confirm: set ${review.will.length} to ${review.outcome}`}</button>
                  <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => setReview(null)}>Cancel</button>
                </div>
              </div>
            )}
            {isLead && bulkMsg && <div className="box" role="status" style={{ marginBottom: 12 }}>{bulkMsg}</div>}
            {escNotice && <div className={`box ${escNotice.error ? 'box-bad' : ''}`} role="status" style={{ marginBottom: 12 }}>{escNotice.text} <button type="button" className="btn sm" style={{ marginLeft: 8 }} onClick={() => setEscNotice(null)}>Dismiss</button></div>}
            {!loaded && !error ? (
              <div className="q icard-list" role="status" aria-label="Loading issues" aria-busy="true">
                {Array.from({ length: 5 }, (_, i) => (
                  <div className="icard sk-icard" key={`sk-${i}`} aria-hidden="true">
                    <div className="icard-leading"><span className="route-skeleton__bar" style={{ width: 17, height: 17, borderRadius: 4 }} /></div>
                    <div className="icard-body" style={{ display: 'grid', gap: 10 }}>
                      <span className="route-skeleton__bar" style={{ width: '46%', height: 14 }} />
                      <span className="route-skeleton__bar" style={{ width: '72%' }} />
                      <span className="route-skeleton__bar" style={{ width: '58%' }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
            <div className="q icard-list" id="queue" aria-label="Escalation queue">
              {list.rows.length === 0 && !loading && (
                <div className="card muted">{view === ESCALATED_VIEW ? 'No escalated issues. Issues escalated to IR, Central Sort or TNL appear here.' : view === 'resolved' ? 'No resolved issues in this view.' : view === 'failures' ? 'No feedback failures. Every owner is within the window or has given feedback.' : view === 'pick_failures' ? 'No pick failures. Every missed pick is justified or within its window.' : view === 'mine' ? 'No escalations are assigned to you.' : 'No issues match these filters.'}</div>
              )}
              {list.rows.map((e) => {
                const s = sla(e);
                const age = hoursSince(e.submitted_at);
                const resDays = e.resolution_days || 3;
                const pct = Math.min(100, Math.max(4, (age / (resDays * 24)) * 100));
                const ops = opsResponseSla(e);
                const status = cardStatus(e, s);
                const feedbackTagInfo = feedbackTag(e);
                const breachTags = slaBreachTags(e, status);
                const col = status.tone === 'p-breach' ? BRAND.flare : status.tone === 'p-wait' ? BRAND.azure : '#00C98D';
                const open = () => openIssue(e.issue_id);
                const viewOnly = isViewOnlyFor(user, e); // MX member on an issue raised by someone else: no action buttons
                const who = initials(e.email); // raiser: initials of the person who raised the issue
                const pl = pickLine(e);
                const fb = fbText(e);
                const next = trackerCardNext(e, s, pl, fb);
                const consignment = consignmentView(e.consignment_id, e.concern_hub);
                const urgency = status.tone === 'p-breach'
                  ? { label: status.label, tone: 'bad' }
                  : next.tone === 'bad'
                    ? { label: 'Needs attention', tone: 'bad' }
                    : status.tone === 'p-wait' || next.tone === 'warn'
                      ? { label: 'Action due', tone: 'warn' }
                      : status.kind === 'resolved'
                        ? { label: 'Resolved', tone: 'good' }
                        : { label: 'On track', tone: 'neutral' };
                const hubValue = ops.breached ? 'Overdue' : ops.responded ? 'Responded' : age > 2 ? 'Overdue' : 'Awaiting';
                const feedbackValue = e.kam_feedback_status || (e.feedback_phase === 'pending' ? 'Due' : e.feedback_phase === 'justification_due' ? 'Justification due' : 'Pending');
                return (
                  <IssueCard
                    key={e.issue_id}
                    issueId={e.issue_id}
                    title={<>{e.merchant_name || '—'}{e.merchant_name && <CopyButton text={e.merchant_name} label="Copy merchant name" />}</>}
                    subtitle={consignment.invalid
                      ? <span style={{ color: '#b45309', fontWeight: 600 }}>Consignment ID needs correction</span>
                      : consignment.value
                        ? <><span className="mono">{consignment.value}</span><CopyButton text={consignment.value} label="Copy consignment ID" /></>
                        : 'No consignment'}
                    meta={<>{e.issue_category || '—'} · {e.zone || '—'}{e.concern_hub ? ` · ${e.concern_hub}` : ''}</>}
                    priority={{ label: e.priority_scale || '—', tone: PRI_PILL[e.priority_scale] || 'p-res' }}
                    status={{ label: status.label, tone: status.tone }}
                    tags={[
                      ...breachTags,
                      ...(feedbackTagInfo ? [feedbackTagInfo] : []),
                      ...(e.channel ? [{ label: e.channel }] : []),
                      ...(e.escalated_to ? [{ label: `Escalated to ${escalatedLabel(e.escalated_to)}`, className: 'pill p-wait' }] : []),
                      ...(e.ops_status === 'Completed' ? [{ label: 'Completed by Ops', className: 'pill p-res' }] : []),
                    ]}
                    urgency={urgency}
                    nextAction={next}
                    facts={[
                      { label: 'Hub response', value: hubValue, tone: hubValue === 'Overdue' ? 'sla-bad' : hubValue === 'Responded' ? 'sla-ok' : '' },
                      { label: 'KAM feedback', value: feedbackValue, tone: feedbackFactTone(e) },
                      { label: 'Ops status', value: e.ops_status || '—', tone: e.ops_status === 'Completed' ? 'sla-ok' : '' },
                    ]}
                    latestUpdate={hubText(e) || null}
                    update={e.tracker_update}
                    seenUpdateAt={seenUpdates[e.issue_id]}
                    owner={{ initials: who, label: 'Raised by', name: e.email || '—' }}
                    ageLabel={spanText(age)}
                    progress={{ pct, color: col }}
                    compact={cardView === 'compact'}
                    onOpen={open}
                    kamFeedbackAction
                    onKamFeedbackChanged={() => { load(); analytics.reload(); }}
                    leading={isLead ? <input type="checkbox" aria-label={`Select ${e.issue_id}`} checked={selected.has(e.issue_id)} onChange={() => toggleSel(e.issue_id)} /> : null}
                    tools={<>
                      <HiveStatus consignmentId={consignment.value} />
                      {!viewOnly && !e.escalated_to && <EscalateButton issueId={e.issue_id} onDone={(r) => { setEscNotice({ text: `${r.issueId} escalated to ${r.team}.${r.warning ? ' ' + r.warning : ''}`, error: !!r.warning }); load(); }} />}
                      {!viewOnly && s.state === 'br' && (
                        <button
                          type="button"
                          className="btn sm"
                          style={{ background: '#FEF3C7', color: '#92400E', borderColor: '#F59E0B', fontWeight: 600 }}
                          onClick={(ev) => { ev.stopPropagation(); setReescalateIssue(e); }}
                        >
                          Need Update
                        </button>
                      )}
                      {!viewOnly && e.escalated_to && !isOnTeamSheet(e) && <RetrySheetButton issueId={e.issue_id} team={escalatedLabel(e.escalated_to)} onDone={(r) => { setEscNotice({ text: `${r.issueId} written to the ${r.team} sheet.${r.warning ? ' ' + r.warning : ''}`, error: !!r.warning }); load(); }} />}
                    </>}
                  />
                );
              })}
            </div>
            )}
            {showList && loaded && (
              <div className="pagebar" style={{ padding: '12px 4px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span aria-live="polite" className="muted small">{list.count ? `Showing ${(page - 1) * PAGE + 1}–${Math.min(list.count, page * PAGE)} of ${fmtN(list.count)} issues` : '0 issues'}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                  <span className="small">Page {page} of {pages}</span>
                  <button type="button" className="btn sm" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
                </div>
              </div>
            )}
          </div>

          <aside className="stack" aria-label="Queue context">
            <div className="card">
              <div className="card-h"><div><h2>At a glance</h2><small>live · this scope</small></div></div>
              <div className="grid g2" style={{ gap: 12 }}>
                <div><div className="muted small">Open</div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em' }}>{fmtN(k?.open)}</div></div>
                <div><div className="muted small">Current SLA overdue</div><div style={{ font: '700 30px var(--font)', letterSpacing: '-.02em', color: 'var(--bad)' }}>{fmtN(k?.breaches)}</div></div>
              </div>
            </div>
            {stats && (
              <div className="card">
                <div className="card-h"><h2>Open by zone</h2><small>{fmtN(k?.open)}</small></div>
                <div dangerouslySetInnerHTML={{ __html: stackHtml }} />
              </div>
            )}
            {stats && (
              <div className="card">
                <div className="card-h"><h2>Priority</h2><small>open</small></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  <div aria-hidden="true" dangerouslySetInnerHTML={{ __html: pieHtml }} />
                  <div className="stack" style={{ gap: 8, flex: 1 }}>
                    {priRows.map((p) => (
                      <div key={p.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <i style={{ width: 9, height: 9, borderRadius: '50%', background: p.color, display: 'inline-block' }} />
                        {p.label}<b style={{ marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>{fmtN(p.open)}</b>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {k && (
        <div className="card mt" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="card-h" style={{ padding: '16px 20px 0' }}><div><h2>Pipeline · cases in scope</h2><small>where cases stall</small></div></div>
          <div className="pipe" style={{ gridTemplateColumns: `repeat(${stages.length}, 1fr)` }}>
            {stages.map((st) => {
              const pct = total ? Math.round((st.value / total) * 100) : 0;
              return (
                <div className="stage" key={st.label}>
                  <div className="muted small">{st.label}</div>
                  <div className="n">{fmtN(st.value)}</div>
                  <div className="muted small">{pct}% of {fmtN(total)}</div>
                  <div className="bar"><i style={{ width: `${pct}%` }} /></div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <p className="note">Paged on the server, 20 per page, newest first. Click a card for the issue detail. Times are Asia/Dhaka. Exports include every row in the current view.</p>

      {openId && <ErrorBoundary><IssueDrawer issueId={openId} user={user} onClose={() => setOpenId(null)} onChanged={() => { load(); analytics.reload(); }} onOpen={openIssue} /></ErrorBoundary>}
      {reescalateIssue && (
        <ReescalateModal
          issue={reescalateIssue}
          onClose={() => setReescalateIssue(null)}
          onSuccess={(res) => {
            setReescalateIssue(null);
            setEscNotice({ text: `Re-escalated as ${res.issue_id} (Ref: ${res.reference_issue_id}, Escalation #${res.times_issue_escalated}).`, error: false });
            load();
          }}
        />
      )}
    </div>
  );
}

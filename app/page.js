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
import { isViewOnlyFor, canPick } from '../lib/roles';
import { canBulkPick, cmPickButtonState } from '../lib/cmPick.mjs';
import CmPickButton from '../components/CmPickButton';
import HiveStatus from '../components/HiveStatus';
import IssueCard from '../components/IssueCard';
import IssueCardViewToggle, { useListLayout } from '../components/IssueCardViewToggle';
import TrackerTable from '../components/TrackerTable';
import KamFeedbackAction from '../components/KamFeedbackAction';
import ViewCards, { FilterChip } from '../components/cw/ViewCards';
import { PageTitle } from '../components/cw/Tile';
import Link from 'next/link';
import { canOpenTab } from '../lib/access';
import { useAnalytics } from '../components/useAnalytics';
import { fmtN } from '../components/cw/format';
const BRAND = { bee: '#FFCC00', mint: '#00E5A0', flare: '#FF5470', azure: '#37A9FF', violet: '#A78BFA' };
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
import { FEEDBACK_OUTCOMES, FEEDBACK_PENDING } from '../lib/feedback';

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
    kam_feedback: f.kfb,
    kam_sla: f.kamSla,
    concern_hub: f.hub,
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
  const [kfb, setKfb] = useState(''); // KAM feedback status
  const [kamSla, setKamSla] = useState(''); // 'breached' = KAM feedback overdue or given late
  const [hub, setHub] = useState(''); // concern hub
  const [hubs, setHubs] = useState([]); // hub master rows ({ hub_name, zone }) for the Hub filter
  const { range, ready } = useDateRange();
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
  const [layout, setLayout] = useListLayout(); // 'table' | 'cards' | 'compact' (phones: never table)
  const [seg, setSeg] = useState(null); // { section: 'kam'|'cm', sub } — KAM/CM segment tabs
  const [seenUpdates, setSeenUpdates] = useState({}); // issueId → tracker_update.at already seen in the drawer

  const user = me || { email: '', role: '—' };
  const canSeeFailures = ['team_lead', 'cm_lead', 'admin', 'management'].includes(user.role);
  const canSeePickFailures = ['cm_lead', 'admin', 'management'].includes(user.role);
  const isLead = ['team_lead', 'cm_lead', 'admin'].includes(user.role); // bulk KAM feedback: team leads, CM leads, admin
  const canBulkResolve = ['team_lead', 'admin'].includes(user.role); // bulk resolve: team leads (and admin) only
  const filterCount = [prio, channel, istat, ostat, kfb, kamSla, hub].filter(Boolean).length;
  // Segment tabs per role: KAM roles get the KAM tab only, CM roles the CM tab only, everyone else both.
  const segTabs = !me ? [] : KAM_ROLES.includes(me.role) ? ['kam'] : CM_ROLES.includes(me.role) ? ['cm'] : ['kam', 'cm'];

  const load = useCallback(async () => {
    if (!ready) return;
    const controller = new AbortController();
    listRequestRef.current?.abort();
    listRequestRef.current = controller;
    setLoading(true);
    const sp = segParams(seg, user.email);
    const f = { zone, view, search, prio, channel: sp.channel || channel, assignee: sp.assignee || '', mine: sp.mine || '', istat, ostat, kfb, kamSla, hub, page, from: range.from, to: range.to };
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
  }, [zone, view, search, prio, channel, istat, ostat, kfb, kamSla, hub, page, ready, range.from, range.to, seg, me]);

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
  useEffect(() => { setPage(1); }, [search, prio, channel, istat, ostat, kfb, kamSla, hub, zone, view, seg]);
  useEffect(() => { setSelected(new Set()); setReview(null); }, [zone, view, page, search, prio, channel, istat, ostat, kfb, kamSla, hub, seg]);
  // Hub list for the Hub filter (hub master, every signed-in role can read it). Loaded once.
  useEffect(() => {
    fetch('/api/masters', { cache: 'no-store' }).then((r) => r.json())
      .then((j) => setHubs((j.hubs || []).map((h) => ({ hub_name: h.hub_name, zone: h.zone })).filter((h) => h.hub_name)))
      .catch(() => {});
  }, []);
  // A hub outside the chosen zone would return nothing: clear it when the zone changes.
  useEffect(() => {
    if (hub && zone && hubs.length && !hubs.some((h) => h.hub_name === hub && h.zone === zone)) setHub('');
  }, [zone, hub, hubs]);

  // A view card or the Queue filter sets the view. Zone is its own filter now, so the two combine
  // (for example Overdue in OSD). A zone key still works here for older links.
  function chooseView(key) {
    setSeg(null); // a standard view replaces the KAM/CM segment
    if (ZONES.includes(key)) { setZone(key); return; }
    setView(key);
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

  // Export the same rows the list shows (all pages, capped at 1,000).
  async function exportRows() {
    const sp = segParams(seg, user.email);
    const out = [];
    for (let p = 1; p <= 10; p++) {
      const j = await fetch(`/api/escalations?${buildQuery({ zone, view, search: searchRef.current, prio, channel: sp.channel || channel, assignee: sp.assignee || '', mine: sp.mine || '', istat, ostat, kfb, kamSla, hub, page: p, from: range.from, to: range.to }, { pageSize: 100 })}`, { cache: 'no-store' }).then((r) => r.json());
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

  // The CM lead (and admin) records "CM picked" on the selected issues. The server checks each one with the
  // single-pick rule (CM-assigned, not picked yet, in scope) and skips the rest.
  async function bulkPick() {
    const ids = [...selected];
    if (!ids.length) return;
    const pickable = list.rows.filter((r) => selected.has(r.issue_id) && canPick(user, r)).length;
    const ok = window.confirm(`Mark ${pickable} of ${ids.length} selected issue${ids.length === 1 ? '' : 's'} as CM picked?\n\nThe pick time is recorded once, as now, under your name. Issues that are not CM-assigned or are already picked are skipped.`);
    if (!ok) return;
    setBulkBusy(true);
    setBulkMsg(null);
    try {
      const r = await fetch('/api/escalations/bulk-pick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ issue_ids: ids }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Pick failed.');
      const parts = [`${j.updated.length} CM picked`];
      if (j.skipped.length) parts.push(`${j.skipped.length} skipped`);
      if (j.failed.length) parts.push(`${j.failed.length} failed`);
      setBulkMsg(`${parts.join(' · ')}.`);
      setSelected(new Set());
      load();
    } catch (e) {
      setBulkMsg(`Could not pick: ${e.message}`);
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
  const lastSynced = updated ? formatDhaka(updated.toISOString()) : '—';
  const showList = ['all', 'mine', 'unpicked', 'awaiting', 'resolved_week', 'resolved', 'open', 'breaches', ESCALATED_VIEW, 'failures', 'pick_failures'].includes(view);
  // View cards (redesign board): each opens its list view through chooseView. Counts come from the
  // summary analytics, the same numbers the old KPI tiles and chips showed.
  const VIEW_CARD_LOOK = {
    all: { icon: 'escalation', tone: 'blue' },
    breaches: { icon: 'sla', tone: 'red', alert: true },
    awaiting: { icon: 'feedback', tone: 'violet' },
    unpicked: { icon: 'pick', tone: 'amber' },
    resolved: { icon: 'resolved', tone: 'green' },
  };
  const viewCards = [
    { key: 'all', label: 'Active issues', n: k?.open },
    { key: 'breaches', label: 'SLA overdue', n: k?.breaches },
    { key: 'awaiting', label: 'No first comment', n: k?.awaitingResponse },
    { key: 'unpicked', label: 'Unpicked', n: k?.unpicked },
    { key: 'resolved', label: 'Resolved', n: k?.resolved },
  ].map((c) => ({ ...c, ...VIEW_CARD_LOOK[c.key] }));
  const cardKey = seg ? '' : view;
  // The other views live in the Queue filter, with their counts where the page has them.
  const withN = (label, n) => (n == null ? label : `${label} · ${fmtN(n)}`);
  const queueOpts = [
    { value: 'mine', label: withN('My escalations', viewCounts.mine) },
    { value: 'resolved_week', label: withN('Resolved this week', resolvedWeek) },
    { value: ESCALATED_VIEW, label: withN('Escalated', viewCounts[ESCALATED_VIEW]) },
    { value: 'open', label: 'Open escalations' },
    ...(canSeeFailures ? [{ value: 'failures', label: withN('Feedback failures', viewCounts.failures) }] : []),
    ...(canSeePickFailures ? [{ value: 'pick_failures', label: 'Pick failures' }] : []),
    { value: 'board', label: 'Board view' },
  ];
  const queueValue = queueOpts.some((o) => o.value === view) ? view : '';
  const pages = Math.max(1, Math.ceil(list.count / PAGE));
  const newIssueHref = !me ? null : canOpenTab(me.role, 'kam_form') ? '/kam/new' : canOpenTab(me.role, 'mx_form') ? '/mx/new' : null;
  function clearFilters() { setZone(''); setPrio(''); setChannel(''); setIstat(''); setOstat(''); setKfb(''); setKamSla(''); setHub(''); }
  const anyFilter = !!(zone || filterCount);

  // Row actions for the table: the same controls the cards carry. The KAM feedback menu is the cards'
  // own control (the row opens the drawer), so the outcomes and justification step stay identical.
  function rowActions(e) {
    const viewOnly = isViewOnlyFor(user, e);
    return (
      <>
        <HiveStatus consignmentId={consignmentView(e.consignment_id, e.concern_hub).value} />
        {!viewOnly && !e.escalated_to && <EscalateButton issueId={e.issue_id} onDone={(r) => { setEscNotice({ text: `${r.issueId} escalated to ${r.team}.${r.warning ? ' ' + r.warning : ''}`, error: !!r.warning }); load(); }} />}
        {!viewOnly && sla(e).state === 'br' && (
          <button type="button" className="btn sm tt-need" onClick={() => setReescalateIssue(e)}>Need Update</button>
        )}
        {!viewOnly && e.escalated_to && !isOnTeamSheet(e) && <RetrySheetButton issueId={e.issue_id} team={escalatedLabel(e.escalated_to)} onDone={(r) => { setEscNotice({ text: `${r.issueId} written to the ${r.team} sheet.${r.warning ? ' ' + r.warning : ''}`, error: !!r.warning }); load(); }} />}
        {cmPickButtonState(user, e) && <CmPickButton key={`pick-${e.issue_id}`} issueId={e.issue_id} picked={cmPickButtonState(user, e) === 'picked'} onDone={load} />}
        <KamFeedbackAction issueId={e.issue_id} onChanged={() => { load(); analytics.reload(); }} />
      </>
    );
  }

  return (
    <div id="tracker" className="trk">
      <div className="ph trk-head">
        <PageTitle icon="target" tone="blue" kicker={`Tracker · live · synced ${lastSynced}`} title="Tracker" sub="KAM-OPS escalations. Overdue and unanswered issues first." />
        <div className="trk-tools">
          <TrackerSearchInput
            onRaw={(v) => { searchRef.current = v; listRequestRef.current?.abort(); }}
            onQuery={setSearch}
          />
          <DateRangeFilter />
          <button type="button" className="btn" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <div style={{ position: 'relative' }}>
            <button type="button" className="btn" aria-haspopup="menu" aria-expanded={exportOpen} disabled={exporting} onClick={() => setExportOpen((o) => !o)}>
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
              {exporting ? 'Exporting…' : 'Export'}
            </button>
            {exportOpen && (
              <div role="menu" className="card" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 170, padding: 6 }}>
                <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); doExport('csv'); }}>CSV</button>
                <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); doExport('xls'); }}>Excel (XML)</button>
              </div>
            )}
          </div>
          {newIssueHref && (
            <Link href={newIssueHref} className="btn bee trk-new">
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              New issue
            </Link>
          )}
        </div>
      </div>

      <ViewCards items={viewCards} value={cardKey} onChange={(key) => chooseView(key)} label="Tracker views" />

      {me && segTabs.length > 0 && (
        <div className="trk-seg">
          <div className="chips" role="tablist" aria-label="Tracker sections">
            {segTabs.map((sec) => (
              <button key={sec} type="button" role="tab" aria-selected={seg?.section === sec} className={`chip${seg?.section === sec ? ' on' : ''}`} onClick={() => pickSection(sec)}>
                {sec === 'kam' ? 'KAM' : 'CM'}
              </button>
            ))}
          </div>
          {seg && (
            <div className="chips" role="tablist" aria-label="Section views">
              {SEG_SUBS[seg.section].map((sub) => (
                <button key={sub.key} type="button" role="tab" aria-selected={seg.sub === sub.key} className={`chip${seg.sub === sub.key ? ' on' : ''}`} onClick={() => pickSeg(seg.section, sub.key)}>
                  {sub.label}
                </button>
              ))}
            </div>
          )}
          {seg && <span className="muted small">Segmented view · click the active tab to clear</span>}
        </div>
      )}

      <div className="trk-filters" role="group" aria-label="Filters">
        <FilterChip icon="team" label="Queue" allLabel="From the cards" value={queueValue} onChange={(v) => chooseView(v || 'all')} options={queueOpts} />
        <FilterChip icon="zone" label="Zone" value={zone} onChange={setZone} options={ZONES.map((z) => ({ value: z, label: z }))} />
        <FilterChip icon="breach" label="Priority" value={prio} onChange={setPrio} options={[{ value: 'P1', label: 'P1 · Critical' }, { value: 'P2', label: 'P2 · Urgent' }, { value: 'P3', label: 'P3 · Regular' }]} />
        <FilterChip icon="feedback" label="Channel" value={channel} onChange={setChannel} options={[{ value: 'KAM', label: 'KAM' }, { value: 'MX', label: 'MX' }]} />
        <FilterChip icon="audit" label="Issue status" allLabel="Any" value={istat} onChange={setIstat} options={['Open', 'Reopened', 'Resolved', 'Closed'].map((s) => ({ value: s, label: s }))} />
        <FilterChip icon="layers" label="Ops status" allLabel="Any" value={ostat} onChange={setOstat} options={OPS_STATUSES.map((s) => ({ value: s, label: s }))} />
        <FilterChip icon="feedback" label="KAM feedback" allLabel="Any" value={kfb} onChange={setKfb} options={[...FEEDBACK_OUTCOMES, FEEDBACK_PENDING].map((s) => ({ value: s, label: s }))} />
        <FilterChip icon="breach" label="KAM SLA" allLabel="Any" value={kamSla} onChange={setKamSla} options={[{ value: 'breached', label: 'Breached (overdue or late)' }]} />
        <FilterChip icon="hub" label="Hub" value={hub} onChange={setHub} options={hubs.filter((h) => !zone || h.zone === zone).map((h) => ({ value: h.hub_name, label: h.hub_name }))} />
        {anyFilter && <button type="button" className="fchip-clear" onClick={clearFilters}>Clear filters</button>}
        {view !== 'board' && (
          <div className="trk-count">
            <span aria-live="polite">Newest first · <b>{fmtN(list.count)}</b> issue{list.count === 1 ? '' : 's'}</span>
            <IssueCardViewToggle value={layout} onChange={setLayout} withTable />
          </div>
        )}
      </div>

      {error && <div className="box box-bad" role="alert" style={{ marginBottom: 16 }}>Could not load issues: {error}</div>}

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
        <div className="trk-main">
          <div>
            {view === 'pick_failures' && <div className="box box-bad" style={{ marginBottom: 12 }}>Pick failures: a CM member missed the pick SLA and did not justify it within 24h, twice. Raised to the CM Lead.</div>}
            {view === 'failures' && <div className="box box-bad" style={{ marginBottom: 12 }}>Feedback failures: the KAM or CM owner missed the 24h window after 2 justifications. Raised to the Team Lead to record feedback.</div>}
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
            ) : list.rows.length === 0 && !loading ? (
              <div className="card muted" id="queue">{view === ESCALATED_VIEW ? 'No escalated issues. Issues escalated to IR, Central Sort or TNL appear here.' : view === 'resolved' ? 'No resolved issues in this view.' : view === 'failures' ? 'No feedback failures. Every owner is within the window or has given feedback.' : view === 'pick_failures' ? 'No pick failures. Every missed pick is justified or within its window.' : view === 'mine' ? 'No escalations are assigned to you.' : 'No issues match these filters.'}</div>
            ) : layout === 'table' ? (
              <TrackerTable
                id="queue"
                rows={list.rows}
                onOpen={openIssue}
                selectable={isLead}
                selected={selected}
                onToggle={toggleSel}
                onTogglePage={togglePage}
                allSelected={pageAllSelected}
                seenUpdates={seenUpdates}
                actions={rowActions}
              />
            ) : (
            <div className="q icard-list" id="queue" aria-label="Escalation queue">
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
                    compact={layout === 'compact'}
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
                      {cmPickButtonState(user, e) && <CmPickButton key={`pick-${e.issue_id}`} issueId={e.issue_id} picked={cmPickButtonState(user, e) === 'picked'} onDone={load} />}
                    </>}
                  />
                );
              })}
            </div>
            )}
            {showList && loaded && (
              <div className="pagebar trk-pager">
                <span aria-live="polite" className="muted small">{list.count ? `Showing ${(page - 1) * PAGE + 1}–${Math.min(list.count, page * PAGE)} of ${fmtN(list.count)} issues` : '0 issues'}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Previous</button>
                  <span className="small">Page {page} of {pages}</span>
                  <button type="button" className="btn sm" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next →</button>
                </div>
              </div>
            )}
            {isLead && selected.size > 0 && (
              <div className="bulk-bar trk-bulk" role="region" aria-label="Bulk actions">
                <span className="trk-bulk-n">{selected.size}</span><b>selected</b>
                <span className="trk-bulk-sep" aria-hidden="true" />
                {canBulkResolve && <button type="button" className="btn bee sm" disabled={bulkBusy} onClick={bulkResolve}>{bulkBusy ? 'Working…' : `Mark resolved (${selected.size})`}</button>}
                {canBulkPick(user) && <button type="button" className="btn y sm" disabled={bulkBusy} onClick={bulkPick}>{bulkBusy ? 'Working…' : `Mark CM picked (${selected.size})`}</button>}
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => reviewBulk('Resolved')}>{bulkBusy ? 'Checking…' : 'Review: mark Resolved'}</button>
                <button type="button" className="btn sm" disabled={bulkBusy} onClick={() => reviewBulk('Not Resolved')}>Review: mark Not Resolved</button>
                <button type="button" className="trk-bulk-x" aria-label="Clear selection" title="Resolve: team leads, admin · CM picked: CM leads, admin · Feedback: team leads, CM leads, admin · up to 50 at a time" disabled={bulkBusy} onClick={() => { setSelected(new Set()); setReview(null); }}>✕</button>
              </div>
            )}
          </div>
        </div>
      )}

      <p className="note">Paged on the server, 20 per page, newest first. Click a row or card for the issue detail. Times are Asia/Dhaka. Exports include every row in the current view.</p>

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

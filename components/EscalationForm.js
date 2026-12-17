'use client';
import { getMe } from './cw/meClient';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import SearchSelect from './SearchSelect';
import Tile, { PageTitle } from './cw/Tile';
import { canOpenTab } from '../lib/access';
import KamBulkUpload from './KamBulkUpload';
import { canBulkUpload } from '../lib/kamBulkUpload.mjs';
import {
  isValidParcelId, matchActiveHub, requestHubLookup, serverHubLookupClient, isMobileAgent,
  COOLDOWN_MS, TIMEOUT_MESSAGE, NO_UNIQUE_MATCH_MESSAGE, NO_HUB_SUGGESTION_MESSAGE,
  DESKTOP_NO_HUB_SUGGESTION_MESSAGE,
} from '../lib/hubLookup.mjs';
import { priorityForIssueType } from '../lib/priority';
import { formatDhaka } from '../lib/time';
import { lockedBox, lookupModeFor, routesForCategory, zoneSlaDays, NO_ROUTES, kamTakesMerchant, kamParcelError } from '../lib/categoryRouting.mjs';
import { consignmentHubError } from '../lib/reescalationIdentity.mjs';

const CM = 'CM';

// How many times the browser asks the server to continue a drain (each call writes up to 10 queued sheet rows).
const DRAIN_CALLS = 5;

// Writes the queued sheet rows after a submit. Runs in the background: the submit answer never waits for the sheet.
// The server answers { busy, more, done, failed }; `more` means the per-call limit was hit, so drain again.
// A busy sheet or a network failure ends the loop: the rows stay queued and the next submit (or /api/sync/drain) picks them up.
async function drainSheets(zone) {
  for (let i = 0; i < DRAIN_CALLS; i++) {
    try {
      const res = await fetch('/api/sync/drain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zone }) });
      if (!res.ok) return;
      const r = await res.json().catch(() => ({}));
      if (!r.more) return;
    } catch { return; }
  }
}

// Routing boxes at the start (and after a submit). MX starts with HUB ticked, which is where MX issues always went before.
const startRoutes = (kam) => ({ hub: !kam, ir: false, central_sort: false, tnl: false });

// KAM and MX intake form (demo layout). Zone comes from the chosen hub. KAM is looked up from the business (MX only).
// Priority comes from the sub category, so requesters never choose it. Server stamps time, email and week.
export default function EscalationForm({ channel }) {
  const isKam = channel === 'KAM';
  const [masters, setMasters] = useState({ hubs: [], categories: [], ir_categories: [] });
  const [me, setMe] = useState(null);
  const [form, setForm] = useState({ email: '', consignment_id: '', merchant_name: '', concern_hub: '', issue_category: '', issue_sub_category: '', issue_details: '', kam_name: '' });
  const [biz, setBiz] = useState(null); // { q, found, business_name, kam_name, input_type } for the merchant box
  const [routes, setRoutes] = useState(() => startRoutes(isKam)); // where the issue goes (HUB / IR / Central Sort / TNL), KAM and MX
  const [mailSubject, setMailSubject] = useState(''); // KAM IR: optional mail subject line
  const [msg, setMsg] = useState(null);
  const [mode, setMode] = useState('single'); // KAM form, team leads and CM leads: 'single' issue or 'bulk' upload
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const categoryDialog = useRef(null);
  // "Find current hub in Hive". state: idle | loading | found | manual | error
  const [hubLookup, setHubLookup] = useState({ state: 'idle', message: '' });
  const [hubAuto, setHubAuto] = useState(null);      // { hub_name } filled from Hive; cleared if the Consignment ID changes
  const [hubInfo, setHubInfo] = useState(null);       // Hive info from a mode-aware lookup (Last Mile / Pickup hub), plain text only
  const hubReq = useRef(null);                        // the only lookup allowed to update the form
  const lastLookup = useRef('');                      // the Consignment ID most recently sent to Hive (each ID is looked up once)
  const consRef = useRef('');
  consRef.current = form.consignment_id.trim();

  useEffect(() => { fetch('/api/masters', { cache: 'no-store' }).then((r) => r.json()).then(setMasters); }, []);
  useEffect(() => {
    getMe().then((m) => {
      setMe(m);
      if (m?.email) setForm((f) => ({ ...f, email: m.email }));
    });
  }, []);

  // The merchant box: always on the MX form; on the KAM form only for the Pickup Request category.
  const showMerchant = !isKam || kamTakesMerchant(form.issue_category);
  // Resolve the business ID or name typed in the merchant box (debounced, stale responses ignored).
  const merchantQ = form.merchant_name.trim();
  useEffect(() => {
    if (!showMerchant || !merchantQ) { setBiz(null); return undefined; }
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/business/lookup?q=${encodeURIComponent(merchantQ)}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (cancelled || !j) return;
          setBiz({ ...j, q: merchantQ });
          // A business ID is replaced by the business name
          if (j.found && j.input_type === 'id' && j.business_name) {
            setForm((f) => (f.merchant_name.trim() === merchantQ ? { ...f, merchant_name: j.business_name } : f));
          }
        })
        .catch(() => {});
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [merchantQ, showMerchant]);

  // One list for every box: the requester list (category_master, 28 Nov Category List).
  const catRows = masters.categories.filter((c) => c.side === 'requester');
  const categoryOptions = useMemo(() => [...new Set(catRows.map((c) => c.category))].sort().map((c) => ({ value: c, label: c })), [masters.categories]); // eslint-disable-line react-hooks/exhaustive-deps
  const subOptions = useMemo(() => catRows.filter((c) => c.category === form.issue_category).map((c) => ({ value: c.sub_category, label: c.sub_category, hint: c.issue_type || '' })), [masters.categories, form.issue_category]); // eslint-disable-line react-hooks/exhaustive-deps
  const subRow = catRows.find((c) => c.category === form.issue_category && c.sub_category === form.issue_sub_category);
  const priority = subRow ? priorityForIssueType(subRow.issue_type) : null;
  // HUB, IR, Central Sort or TNL sub category: that box is ticked and locked. Tech, Accounts, KAM: the responder ticks.
  const lock = subRow ? lockedBox(subRow.routing_sheet) : null;
  // LMH sub category: the extension looks up Last Mile in Hive; FMH: the Pickup hub. The Pickup
  // Request category always uses the Pickup hub. Everything else (including HUB) keeps the plain
  // current-hub lookup.
  const lookupMode = lookupModeFor(subRow?.routing_sheet, form.issue_category);
  const hubOptions = useMemo(() => masters.hubs.map((h) => ({ value: h.hub_name, label: h.hub_name, hint: `${h.zone} · ${h.division || '—'}` })), [masters.hubs]);
  const hub = masters.hubs.find((h) => h.hub_name === form.concern_hub);
  const bizNow = biz && biz.q === merchantQ ? biz : null;
  const kamShown = !isKam && merchantQ ? (bizNow ? (bizNow.found ? bizNow.kam_name : CM) : 'Checking…') : CM;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // Ticking or unticking a box (only for sub categories that are not locked).
  function toggleRoute(k, checked) {
    setRoutes((r) => ({ ...r, [k]: checked }));
  }

  // Choosing a sub category sets the boxes: a locked sub category ticks its own box only.
  // Moving from a locked sub category to a free one clears the boxes so the responder ticks them.
  function chooseSubCategory(v, category = form.issue_category) {
    const dropMerchant = isKam && !kamTakesMerchant(category);
    setForm((f) => ({ ...f, issue_category: category, issue_sub_category: v, ...(dropMerchant ? { merchant_name: '' } : {}) }));
    if (dropMerchant) setBiz(null);
    const row = catRows.find((c) => c.category === category && c.sub_category === v);
    const key = row ? lockedBox(row.routing_sheet) : null;
    // A locked sub category ticks its own box only. Any other sub category (Tech, Accounts, KAM)
    // leaves the boxes empty so the responder ticks them, even if the previous choice was free.
    if (key) setRoutes({ ...NO_ROUTES, [key]: true });
    else setRoutes(NO_ROUTES);
  }

  function chooseCategory(v) {
    // KAM: leaving Pickup Request hides the merchant box, so its value is dropped (never sent hidden).
    const dropMerchant = isKam && !kamTakesMerchant(v);
    setForm((f) => ({ ...f, issue_category: v, issue_sub_category: '', ...(dropMerchant ? { merchant_name: '' } : {}) }));
    if (dropMerchant) setBiz(null);
    if (lock) setRoutes(NO_ROUTES);
  }

  // Short note shown when a hub was filled automatically.
  function hubFoundNote(source, historyAt) {
    if (source === 'hive') return 'Hub filled from Hive.';
    if (source === 'history' && historyAt) return `Hub filled from the last escalation for this Consignment ID on ${formatDhaka(historyAt)}.`;
    return 'Hub filled automatically.';
  }

  // Keys from Hive (snake_case or kebab-case) shown as readable labels.
  function humanKey(k) {
    return String(k).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  // Looks up the hub for one Consignment ID and preselects it. Nothing is submitted here.
  // 1. The CarryBee Hive helper extension (laptops, no change).
  // 2. The tracker server (/api/hub-lookup): Hive when configured, otherwise the last escalation
  //    for the same Consignment ID. This is what makes auto hub-fill work on iPhone and Android.
  async function findHub(parcel) {
    const token = {};
    hubReq.current = token;
    lastLookup.current = parcel;
    setHubLookup({ state: 'loading', message: 'Finding hub…' });
    setHubInfo(null);
    // Mobile browsers cannot use the desktop Chrome extension (including Android Chrome), so skip
    // its ping and go straight to the server-side lookup. Desktop keeps the extension-first flow.
    let r = isMobileAgent(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
      ? { kind: 'missing' }
      : await requestHubLookup(parcel, { win: window, origin: window.location.origin, mode: lookupMode || undefined });
    if (hubReq.current !== token) return; // a newer lookup replaced this one
    if (consRef.current !== parcel) { setHubLookup({ state: 'idle', message: '' }); return; } // the ID changed while waiting
    if (r.kind !== 'hub') {
      // Extension is not there (iPhone) or failed: ask the tracker server. A mode-aware lookup that
      // returned only info keeps its info even when the server finds the hub as well.
      const modeInfo = r.kind === 'info' ? r.info : null;
      const s = await serverHubLookupClient(parcel);
      if (hubReq.current !== token) return;
      if (consRef.current !== parcel) { setHubLookup({ state: 'idle', message: '' }); return; }
      if (s.kind === 'hub') r = modeInfo ? { ...s, info: modeInfo } : s;
      else if (s.kind === 'error' && (r.kind === 'missing' || r.kind === 'timeout')) r = s;
    }
    if (r.kind === 'hub') {
      if (r.info) setHubInfo(r.info);
      // The hub text (Hive, history or server) is only compared with the active list. It is never written into the form as-is.
      const m = matchActiveHub(r.hub, masters.hubs);
      if (m.status === 'unique') {
        set('concern_hub', m.hub.hub_name);
        setHubAuto({ hub_name: m.hub.hub_name });
        setHubLookup({ state: 'found', message: hubFoundNote(r.source, r.history_at) });
      } else {
        setHubLookup({ state: 'manual', message: NO_UNIQUE_MATCH_MESSAGE });
      }
    } else if (r.kind === 'info') {
      // Last Mile / Pickup hub info without a hub name: show the info, the hub stays manual.
      setHubInfo(r.info);
      setHubLookup({ state: 'found', message: 'Hive info found. Select the Concern Hub from the list.' });
    } else if (r.kind === 'missing') {
      // No extension answer and the server found no hub for this ID: nothing to suggest yet.
      const mobile = isMobileAgent(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
      const message = mobile ? NO_HUB_SUGGESTION_MESSAGE : DESKTOP_NO_HUB_SUGGESTION_MESSAGE;
      setHubLookup({ state: 'manual', message });
    } else if (r.kind === 'timeout') {
      setHubLookup({ state: 'manual', message: TIMEOUT_MESSAGE });
    } else {
      setHubLookup({ state: 'error', message: r.message });
    }
  }

  // Automatic: once the Consignment ID is valid and typing has paused for 1 second, look it up.
  // Waits while a lookup is running, then picks up any ID typed in the meantime.
  const hubLoading = hubLookup.state === 'loading';
  useEffect(() => {
    const parcel = consRef.current;
    if (!isValidParcelId(parcel) || hubLoading || masters.hubs.length === 0) return undefined;
    if (parcel === lastLookup.current) return undefined;
    const t = setTimeout(() => findHub(parcel), COOLDOWN_MS);
    return () => clearTimeout(t);
  }, [form.consignment_id, hubLoading, masters.hubs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // A mode-aware lookup (LMH -> Last Mile, FMH -> Pickup hub) needs the extension's other Hive
  // search: re-run once when the chosen sub category switches the mode, for an ID already looked up.
  const prevLookupModeRef = useRef(lookupMode);
  useEffect(() => {
    const prev = prevLookupModeRef.current;
    prevLookupModeRef.current = lookupMode;
    if (prev === lookupMode) return;
    const parcel = consRef.current;
    if (!parcel || !isValidParcelId(parcel) || lastLookup.current !== parcel) return;
    if (isMobileAgent(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)) return;
    // A hub auto-filled for the previous mode (for example the Last Mile hub before Pickup Request
    // was chosen) is dropped, so it cannot be submitted if the new lookup finds no hub.
    if (hubAuto) { set('concern_hub', ''); setHubAuto(null); }
    findHub(parcel);
  }, [lookupMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Changing the Consignment ID drops a hub that was filled for the previous ID, so it cannot be submitted by mistake.
  function onConsignmentChange(value) {
    set('consignment_id', value);
    if (hubAuto) {
      set('concern_hub', '');
      setHubAuto(null);
    }
    if (hubLookup.state !== 'loading') setHubLookup({ state: 'idle', message: '' });
    setHubInfo(null);
  }

  const parcelOk = isValidParcelId(form.consignment_id);
  const findHint = !form.consignment_id.trim()
    ? 'Enter a Consignment ID. The hub is found automatically.'
    : !parcelOk
      ? 'Use only letters, numbers, dashes and underscores (up to 80 characters).'
      : masters.hubs.length === 0 ? 'Loading hubs…' : '';
  const detLen = form.issue_details.trim().length;
  const roleLabel = me?.role ? me.role.replace(/_/g, ' ') : '';

  // After a submit, bring the error or the success note into view (on a phone it can be far from the Raise button).
  useEffect(() => { if (err) document.getElementById('rf-err')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [err]);
  useEffect(() => { if (msg) document.getElementById('rf-msg')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [msg]);

  async function submit(e) {
    e.preventDefault(); setErr(null); setMsg(null);
    if (!routes.hub && !routes.ir && !routes.central_sort && !routes.tnl) { setErr('Tick at least one box: HUB, IR, Central Sort or TNL.'); return; }
    if (!hub) { setErr('Select a Concern Hub from the list.'); return; }
    const identityError = consignmentHubError(form.consignment_id, form.concern_hub);
    if (identityError) { setErr(identityError); return; }
    if (!form.issue_category || !form.issue_sub_category) { setErr('Select an Issue Category and Sub Category.'); return; }
    if (isKam) { const kamErr = kamParcelError(form.issue_category, form.consignment_id, form.merchant_name); if (kamErr) { setErr(kamErr); return; } }
    if (!isKam && !form.consignment_id.trim() && !form.merchant_name.trim()) { setErr('Consignment ID and Merchant name cannot both be empty. Provide at least one.'); return; }
    if (form.issue_details.trim().length < 20) { setErr('Issue Details must be at least 20 characters.'); return; }
    // Zone and KAM are set by the server. The KAM name comes from the signed-in account; MX form sends the merchant only.
    const body = { channel, email: form.email, consignment_id: form.consignment_id, concern_hub: form.concern_hub, issue_category: form.issue_category, issue_sub_category: form.issue_sub_category, issue_details: form.issue_details };
    if (showMerchant) body.merchant_name = form.merchant_name;
    body.route_hub = routes.hub; body.route_ir = routes.ir; body.route_central_sort = routes.central_sort; body.route_tnl = routes.tnl; if (routes.ir) body.mail_subject = mailSubject;
    setBusy(true);
    const res = await fetch('/api/escalations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({})); setBusy(false);
    if (!res.ok) { setErr(j.error || 'Submit failed'); return; }
    setMsg({ id: j.data.issue_id, warn: j.duplicate_warning, kam: j.data.kam_name, zone: j.data.zone, at: j.data.submitted_at });
    drainSheets(j.data.zone);
    setForm((f) => ({ ...f, consignment_id: '', merchant_name: '', concern_hub: '', issue_category: '', issue_sub_category: '', issue_details: '', kam_name: '' }));
    setBiz(null);
    setHubAuto(null); setHubLookup({ state: 'idle', message: '' }); setHubInfo(null);
    lastLookup.current = '';
    setRoutes(startRoutes(isKam)); setMailSubject('');
  }

  // Step strip and summary card (display only; the submit checks are unchanged above).
  const anyRoute = routes.hub || routes.ir || routes.central_sort || routes.tnl;
  const sentTo = ROUTE_CARDS.filter((r) => routes[r.key]).map((r) => r.label).join(', ');
  const slaDays = subRow && hub ? zoneSlaDays(subRow, hub.zone) : null;
  const slaText = subRow && hub ? (slaDays ? `${slaDays} day${slaDays === 1 ? '' : 's'} · ${hub.zone}` : `Default 3 days · ${hub.zone}`) : '';
  const parcelDone = !!hub && (!showMerchant ? parcelOk : (!!form.consignment_id.trim() ? parcelOk : !!merchantQ));
  const steps = [
    { title: 'Parcel', done: parcelDone, note: parcelDone ? form.concern_hub : 'Consignment and hub' },
    { title: 'Route', done: anyRoute, note: lock ? 'Set by sub-category' : anyRoute ? sentTo : 'Tick one or more' },
    { title: 'Issue', done: !!subRow, note: subRow ? (subRow.issue_type || 'Picked') : 'Category and sub-category' },
    { title: 'Details', done: detLen >= 20, note: detLen >= 20 ? 'Done' : `${20 - detLen} more character${20 - detLen === 1 ? '' : 's'}` },
  ];
  const current = steps.findIndex((s) => !s.done);
  const missing = [!hub && 'hub', !anyRoute && 'where it goes', !subRow && 'sub-category', detLen < 20 && 'details'].filter(Boolean);
  const canBoth = !!me?.role && canOpenTab(me.role, 'kam_form') && canOpenTab(me.role, 'mx_form');
  // Bulk upload: KAM form, team leads and CM leads only (the server checks the role again).
  const bulkOn = isKam && canBulkUpload(me?.role);
  const summary = [
    { k: 'Hub', v: form.concern_hub || '—', icon: 'hub', tone: 'blue' },
    { k: 'Zone · Division', v: hub ? `${hub.zone || '—'} · ${hub.division || '—'}` : '—', icon: 'zone', tone: 'violet' },
    { k: 'Regional lead', v: hub?.regional_lead || '—', icon: 'team', tone: 'green' },
    { k: 'Sent to', v: sentTo || '—', icon: 'target', tone: 'slate' },
    { k: 'Resolution SLA', v: slaText || '—', icon: 'sla', tone: 'amber' },
    isKam
      ? { k: 'KAM', v: me?.display_name || me?.email || '—', icon: 'kam', tone: 'blue' }
      : { k: 'Assigned KAM', v: kamShown, icon: 'kam', tone: 'blue' },
  ];

  return (
    <div className="rf">
    <div className="ph rf-head">
      <PageTitle icon="escalation" tone="blue" kicker={`Form · ${channel}`} title="Raise an issue" sub="Four short steps. The tracker fills in zone, priority and SLA for you." />
      {canBoth && (
        <nav className="seg rf-switch" aria-label="Form">
          <Link href="/kam/new" className={isKam ? 'on' : ''} aria-current={isKam ? 'page' : undefined}><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-kam" /></svg>KAM form</Link>
          <Link href="/mx/new" className={!isKam ? 'on' : ''} aria-current={!isKam ? 'page' : undefined}><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-mx" /></svg>MX form</Link>
        </nav>
      )}
      {bulkOn && (
        <nav className="seg rf-switch" aria-label="How to raise">
          <button type="button" className={mode === 'single' ? 'on' : ''} aria-pressed={mode === 'single'} onClick={() => setMode('single')}>Single issue</button>
          <button type="button" className={mode === 'bulk' ? 'on' : ''} aria-pressed={mode === 'bulk'} onClick={() => setMode('bulk')}>Bulk upload</button>
        </nav>
      )}
    </div>

    {bulkOn && mode === 'bulk' ? (
      <KamBulkUpload masters={masters} onRaised={(zones) => zones.forEach((z) => drainSheets(z))} />
    ) : (<>
    <ol className="rf-steps" aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s.title} className={s.done ? 'done' : i === current ? 'now' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="rf-num" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
          <span className="rf-step-txt"><b>{s.title}</b><small>{s.note}</small></span>
        </li>
      ))}
    </ol>

    <div className="rf-layout">
    <div className="card rf-main">
      {msg && (
        <div className="box box-ok" role="status" id="rf-msg">
          Submitted. Issue ID: <b>{msg.id}</b> · Zone <b>{msg.zone}</b>{!isKam && <> · KAM <b>{msg.kam}</b></>}{msg.at ? <> · {formatDhaka(msg.at)}</> : null}.
          {msg.warn && <div style={{ marginTop: 6 }}>⚠ {msg.warn}</div>}
          <div style={{ marginTop: 8 }}><a href="/">Go to Tracker →</a></div>
        </div>
      )}

      {/* data-cb-lookup-mode tells the CarryBee Hive extension which hub to fill (fmh = Pickup hub, lmh = Last Mile). */}
      <form id="escalation-form" onSubmit={submit} noValidate data-cb-lookup-mode={lookupMode || ''}>
        <Section n={1} icon="parcel" tone="amber" title="Parcel" hint={showMerchant ? 'Give a Consignment ID, a merchant, or both.' : null}>
          <div className="rf-grid">
            <div>
              <label className="flabel" htmlFor="consignment-id">Consignment ID {!showMerchant && <i className="rf-req">*</i>}</label>
              <div className={`fctl rf-mono${hubLookup.state === 'found' && hubAuto ? ' rf-ok' : ''}`}><input id="consignment-id" value={form.consignment_id} onChange={(e) => onConsignmentChange(e.target.value)} placeholder="e.g. CB-2026110899" aria-describedby="hub-find-hint" autoComplete="off" /></div>
              <div id="hub-find-hint" className="hint">{findHint || 'Formats: CB-2026110845 or 10948271'}</div>
            </div>
            {showMerchant && (
              <div>
                <label className="flabel" htmlFor="merchant-name">Merchant name or business ID</label>
                <div className="fctl"><input id="merchant-name" value={form.merchant_name} onChange={(e) => set('merchant_name', e.target.value)} placeholder="Type a business ID or name" autoComplete="off" /></div>
                {merchantQ && (
                  <div className="hint">
                    {!bizNow && 'Looking up business…'}
                    {bizNow?.found && <>Business <b style={{ color: 'var(--ink)' }}>{bizNow.business_name}</b> · KAM <b style={{ color: 'var(--ink)' }}>{bizNow.kam_name}</b></>}
                    {bizNow && !bizNow.found && <>No business match{bizNow.input_type === 'ambiguous' ? ' (more than one business has this name)' : ''}. {isKam ? 'The merchant is saved as typed.' : <>The KAM will be <b style={{ color: 'var(--ink)' }}>CM</b>.</>}</>}
                  </div>
                )}
              </div>
            )}
            <SearchSelect label="Concern Hub *" value={form.concern_hub} onChange={(v) => { set('concern_hub', v); setHubAuto(null); setHubLookup({ state: 'idle', message: '' }); setHubInfo(null); }} options={hubOptions} placeholder="Type to search hub…" required emptyText="No hub matches. Try another spelling." />
            <div>
              <label className="flabel" htmlFor="hub-zone">Zone <small>(from the hub)</small></label>
              <div className="fctl lk"><input id="hub-zone" value={hub?.zone || ''} readOnly aria-readonly="true" placeholder="Select a hub first" /></div>
            </div>
          </div>
          {hub && <div className="hint rf-hubline">Regional lead <b>{hub.regional_lead || '—'}</b> · Cluster lead <b>{hub.cluster_lead || '—'}</b> · Division <b>{hub.division || '—'}</b></div>}
          <div aria-live="polite" className="rf-live">
            {hubLookup.state === 'loading' && <div className="hint">Finding hub…</div>}
            {hubLookup.state === 'found' && <div className="box box-ok" role="status">{hubLookup.message}</div>}
            {hubInfo && (
              <div className="box" role="status">
                <div style={{ fontWeight: 700, marginBottom: 4 }}>
                  {lookupMode === 'fmh' ? 'Pickup hub info (Hive)' : lookupMode === 'lmh' ? 'Last Mile info (Hive)' : 'Hive info'}
                </div>
                {typeof hubInfo === 'string' ? (
                  <div style={{ fontSize: 12 }}>{hubInfo}</div>
                ) : (
                  Object.entries(hubInfo)
                    .filter(([, v]) => v !== null && v !== undefined && v !== '')
                    .map(([k, v]) => (
                      <div key={k} style={{ fontSize: 12 }}>
                        <span style={{ color: 'var(--mut)' }}>{humanKey(k)}: </span>
                        <b style={{ color: 'var(--ink)' }}>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</b>
                      </div>
                    ))
                )}
              </div>
            )}
            {['manual', 'missing', 'error'].includes(hubLookup.state) && (
              <div className="box box-warn rf-warn" role="alert">
                <span>{hubLookup.message}</span>
                {parcelOk && <button type="button" className="btn sm" onClick={() => findHub(form.consignment_id.trim())}>Retry hub lookup</button>}
              </div>
            )}
          </div>
        </Section>

        <Section n={2} icon="target" tone="violet" title="Who should fix it?" hint={lock ? `Set by the sub-category: ${subRow.routing_sheet}. This issue goes only there.` : subRow ? `Routed to ${subRow.routing_sheet} for this sub-category. Tick where this issue goes.` : 'Tick one or more. A sub-category with a fixed route sets this for you.'}>
          <div className="rf-routes" role="group" aria-label="Where to send this issue">
            {ROUTE_CARDS.map((r) => (
              <label key={r.key} className={`rf-route${routes[r.key] ? ' on' : ''}${lock ? ' locked' : ''}`}>
                <input type="checkbox" checked={routes[r.key]} disabled={!!lock} onChange={(e) => toggleRoute(r.key, e.target.checked)} />
                <span className="rf-route-top"><Tile icon={r.icon} tone={r.tone} size="sm" /><span className="rf-tick" aria-hidden="true" /></span>
                <b>{r.name}</b>
                <small>{r.key === 'hub' && form.concern_hub ? form.concern_hub : r.desc}</small>
              </label>
            ))}
          </div>
          {routes.ir && (
            <div>
              <label className="flabel" htmlFor="ir-mail-subject">Mail Subject Line <small>(optional)</small></label>
              <div className="fctl"><input id="ir-mail-subject" value={mailSubject} maxLength={200} onChange={(e) => setMailSubject(e.target.value)} placeholder="Subject for the IR mail" /></div>
            </div>
          )}
        </Section>

        <Section n={3} icon="category" tone="red" title="What went wrong?" hint="The sub-category sets priority, route and SLA.">
          <div className="rf-grid">
            <SearchSelect label="Issue Category *" value={form.issue_category} onChange={chooseCategory} options={categoryOptions} placeholder="Select Issue Category…" required emptyText="No category matches." />
            <SearchSelect label="Issue Sub Category *" value={form.issue_sub_category} onChange={chooseSubCategory} options={subOptions} placeholder="Choose sub-category…" required disabled={!form.issue_category} hint="Choose category first" emptyText="No sub category matches." />
          </div>
          {form.issue_category && <div className="hint">{subOptions.length} option{subOptions.length === 1 ? '' : 's'} for {form.issue_category}</div>}
          <button type="button" className="btn sm rf-category-list-button" onClick={() => { setCategorySearch(''); categoryDialog.current?.showModal(); }}>View all categories &amp; sub-categories</button>
          <dialog ref={categoryDialog} className="rf-category-dialog" aria-labelledby="rf-category-dialog-title">
            <div className="rf-category-dialog-head">
              <div><h2 id="rf-category-dialog-title">Categories &amp; sub-categories</h2><p className="hint">Select a sub-category to fill both fields.</p></div>
              <button type="button" className="btn sm" onClick={() => categoryDialog.current?.close()} aria-label="Close category list">Close</button>
            </div>
            <label className="flabel" htmlFor="rf-category-search">Search categories</label>
            <div className="fctl"><input id="rf-category-search" type="search" value={categorySearch} onChange={(e) => setCategorySearch(e.target.value)} placeholder="Search category or sub-category…" /></div>
            <div className="rf-category-groups">
              {categoryOptions.map(({ value: category }) => {
                const query = categorySearch.trim().toLowerCase();
                const rows = catRows.filter((row) => row.category === category && (!query || category.toLowerCase().includes(query) || (row.sub_category || '').toLowerCase().includes(query)));
                if (!rows.length) return null;
                return <section className="rf-category-group" key={category}>
                  <h3>{category}</h3>
                  <ul>{rows.map((row, index) => <li key={`${row.sub_category}-${index}`}><button type="button" onClick={() => { chooseSubCategory(row.sub_category, category); categoryDialog.current?.close(); }}>{row.sub_category}</button></li>)}</ul>
                </section>;
              })}
              {!catRows.some((row) => `${row.category} ${row.sub_category}`.toLowerCase().includes(categorySearch.trim().toLowerCase())) && <p className="hint">No categories or sub-categories found.</p>}
            </div>
          </dialog>
        </Section>

        <Section n={4} icon="feedback" tone="green" title="Details">
          <div>
            <label className="flabel" htmlFor="issue-details">What should the team know? <i className="rf-req">*</i></label>
            <div className="fctl rf-area"><textarea id="issue-details" value={form.issue_details} onChange={(e) => set('issue_details', e.target.value)} rows={4} placeholder="Say what the customer or merchant told you, and what you need done. English or Bangla." /></div>
            <div className="hint rf-count"><span>At least 20 characters</span><span className={detLen >= 20 ? 'ok' : ''}>{detLen} / 20</span></div>
          </div>
        </Section>

        {err && <div className="err on" role="alert" id="rf-err">{err}</div>}
      </form>
    </div>

    <aside className="rf-side" aria-label="Summary">
      <section className="card rf-sum">
        <div className="rf-sum-h">
          <h2>Before you submit</h2>
          {subRow?.issue_type && <span className={`rf-pri rf-pri-${String(subRow.issue_type).toLowerCase()}`}>{subRow.issue_type}{priority ? ` · ${priority}` : ''}</span>}
        </div>
        <ul className="rf-sum-list">
          {summary.map((s) => (
            <li key={s.k}>
              <span className={`rf-sum-ic t-${s.tone}`} aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><use href={`#i-${s.icon}`} /></svg></span>
              <span><small>{s.k}</small><b>{s.v}</b></span>
            </li>
          ))}
        </ul>
        <div className="rf-chain">
          <small>Hub replies come in three layers</small>
          <div><span>HUB Incharge</span><i aria-hidden="true">›</i><span>Cluster Lead</span><i aria-hidden="true">›</i><span>Regional Lead</span></div>
        </div>
        <button type="submit" form="escalation-form" className={'submit rf-submit' + (busy ? ' lg-busy' : '')} disabled={busy}>{busy ? <span className="lg-loading"><svg className="lg-bee-fly" viewBox="0 0 60 40" aria-hidden="true"><ellipse className="lg-wing" cx="26" cy="11" rx="8" ry="6" fill="currentColor" opacity=".85" /><ellipse className="lg-wing lg-wing-b" cx="36" cy="10" rx="8" ry="6" fill="currentColor" opacity=".6" /><path d="M14 22c6-1 12 0 18 2 9 3 14 0 16 4-1 6-12 10-22 8-6-1-10-6-12-14z" fill="currentColor" /><path d="M22 22v9M30 23v8M38 24v6" stroke="var(--bee)" strokeWidth="2.4" strokeLinecap="round" /></svg>Submitting…</span> : <><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-escalation" /></svg>Raise {isKam ? 'KAM' : 'MX'} issue</>}</button>
        <small className="rf-sum-note">{missing.length ? `Still needed: ${missing.join(', ')}.` : 'Ready. Nothing is sent until you press Raise.'}</small>
      </section>

      <section className="card rf-next">
        <h2>What happens next</h2>
        <ol>
          <li><span>1</span>Saved to the database first, with its Issue ID.</li>
          <li><span>2</span>The zone sheet is updated in the background, and the issue shows in the tracker right away.</li>
          <li><span>3</span>You get a notification when the hub replies.</li>
        </ol>
        <p className="rf-acct">Raised by <b>{me?.display_name || me?.email || '—'}</b>{roleLabel && <> · {roleLabel}</>} · time stamped by the server (Asia/Dhaka)</p>
      </section>
    </aside>
    </div>

    {/* Phones: a submit bar that stays above the tab bar, so Raise is always one tap away. */}
    <div className="rf-mobar">
      <small>{missing.length ? `Still needed: ${missing.join(', ')}` : 'Ready to raise'}</small>
      <button type="submit" form="escalation-form" className="submit rf-submit" disabled={busy}>{busy ? 'Submitting…' : `Raise ${isKam ? 'KAM' : 'MX'} issue`}</button>
    </div>
    </>)}
    </div>
  );
}

// Where an issue can go. Ticked boxes become route_hub / route_ir / route_central_sort / route_tnl.
const ROUTE_CARDS = [
  { key: 'hub', label: 'HUB', name: 'Delivery hub', desc: 'The hub you choose above', icon: 'hub', tone: 'blue' },
  { key: 'ir', label: 'IR', name: 'IR', desc: 'Investigation & recovery', icon: 'ir', tone: 'amber' },
  { key: 'central_sort', label: 'Central Sort', name: 'Central Sort', desc: 'Stuck at the sorting centre', icon: 'layers', tone: 'green' },
  { key: 'tnl', label: 'TNL', name: 'TNL', desc: 'Stuck in line-haul', icon: 'truck', tone: 'red' },
];

// One numbered form section. Defined outside the form so inputs keep focus between renders.
function Section({ n, icon, tone, title, hint, children }) {
  return (
    <section className="rf-sec" aria-labelledby={`rf-sec-${n}`}>
      <div className="rf-sec-h">
        <Tile icon={icon} tone={tone} size="sm" />
        <div><h2 id={`rf-sec-${n}`}>{n} · {title}</h2>{hint && <span className="hint">{hint}</span>}</div>
      </div>
      {children}
    </section>
  );
}

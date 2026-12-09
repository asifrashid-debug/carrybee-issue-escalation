'use client';
import { useCallback, useEffect, useState } from 'react';
import { formatDhaka, hoursSince } from '../lib/time';
import { canPick } from '../lib/roles';
import { PICK_JUSTIFICATION_REASONS } from '../lib/pickSla';
import { FEEDBACK_OUTCOMES, isResolvedFeedback } from '../lib/feedback';
import { consignmentView } from '../lib/reescalationIdentity.mjs';
import { getMe } from './cw/meClient';
import { markTrackerSeen } from './useTrackerBadge';
import Tile from './cw/Tile';
import {
  Act,
  Clock,
  CloseButton,
  CopyId,
  NextBanner,
  Panel,
  Person,
  Progress,
  PropRows,
  SpriteIcon,
  TrackerDrawerFrame,
} from './TrackerDrawerUI';

const LAYERS = [
  { key: 'layer1_response', label: 'Layer 1 · HUB Incharge', short: 'Layer 1', hours: 2 },
  { key: 'layer2_response', label: 'Layer 2 · Cluster Lead', short: 'Layer 2', hours: 4 },
  { key: 'layer3_response', label: 'Layer 3 · Regional Lead', short: 'Layer 3', hours: 6 },
];
const FIELD_LABEL = {
  layer1_response: 'Layer 1 response',
  layer2_response: 'Layer 2 response',
  layer3_response: 'Layer 3 response',
  final_response: 'Final Response',
  remarks: 'Remarks',
  ops_issue_status: 'ISSUE STATUS',
  ops_status: 'Ops Status',
  issue_pick_time: 'Issue Pick Time',
  validation: 'Validation',
  regional_lead: 'Regional Lead',
  division: 'Division',
};
const FU_LABEL = { done: 'Done', due: 'Due now', overdue: 'Overdue', waiting: 'Waiting', locked: 'Locked', hidden: 'Hidden' };
const FU_STATE = { done: 'done', due: 'due', overdue: 'late', waiting: 'wait', locked: 'locked', hidden: 'hidden' };
const PRIORITY = { P1: ['P1 · Critical', 'red'], P2: ['P2 · Urgent', 'amber'], P3: ['P3 · Regular', 'blue'], P4: ['P4 · Low', 'slate'] };
const JSON_H = { 'Content-Type': 'application/json' };
const HOUR = 3600000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function kamStatus(kam) {
  if (kam.done) return 'done';
  if (!kam.available) return 'hidden';
  return kam.dueAt && new Date(kam.dueAt) < new Date() ? 'overdue' : 'due';
}

// "08 Dec, 7:56 PM" in Dhaka time (UTC+6, no DST).
function shortDhaka(iso) {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 6 * HOUR);
  if (Number.isNaN(d.getTime())) return '';
  let h = d.getUTCHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}, ${h}:${String(d.getUTCMinutes()).padStart(2, '0')} ${ampm}`;
}

// "1 d 16 h", "16 h 39 m", "5 h", "12 m"
function dur(ms) {
  const m = Math.max(0, Math.round(Math.abs(ms) / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return mm ? `${h} h ${mm} m` : `${h} h`;
  return `${mm} m`;
}

const time = (iso) => (iso ? new Date(iso).getTime() : NaN);

function Justifications({ list }) {
  if (!list?.length) return null;
  return (
    <ul className="td-justs">
      {list.map((j) => (
        <li key={j.round}><b>Justification {j.round}</b> · {j.justification} <span>· {j.submitted_by} · {formatDhaka(j.submitted_at)}</span></li>
      ))}
    </ul>
  );
}

// Issue drawer for the Tracker. Every write still goes through the existing API, which enforces
// roles, set-once rules and audit logging; this file only changes presentation.
export default function IssueDrawer({ issueId, user, onClose, onChanged, onOpen }) {
  const [d, setD] = useState(null);
  const [plan, setPlan] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(null);
  const [tab, setTab] = useState('details');
  const open = !!issueId;
  const hubReadOnly = user?.role === 'hub_ops';
  const isCmFunctionViewer = ['cm_member', 'cm_lead', 'admin'].includes(user?.role);

  const load = useCallback(async () => {
    if (!issueId) return;
    try {
      const [a, b] = await Promise.all([
        fetch(`/api/escalations/${issueId}`, { cache: 'no-store' }),
        fetch(`/api/escalations/${issueId}/followup`, { cache: 'no-store' }),
      ]);
      const ja = await a.json();
      const jb = await b.json().catch(() => ({}));
      if (!a.ok) { setErr(ja.error || 'Could not load this issue'); setD(null); return; }
      setErr(null);
      setD({ data: ja.data, audit: ja.audit || [], feedback: ja.feedback || null, pick: ja.pick || null });
      getMe().then((me) => markTrackerSeen(me?.email, ja.data)).catch(() => {});
      setPlan(b.ok ? jb.plan : null);
    } catch (e) {
      setErr(String(e.message || e));
    }
  }, [issueId]);

  useEffect(() => {
    setD(null); setPlan(null); setMsg(null); setErr(null); setDrafts({}); setTab('details');
    load();
  }, [issueId, load]);

  // The whole drawer panel scrolls (.td-scroll), so jumps scroll that box.
  function jump(id) {
    const el = document.getElementById(id);
    const box = el?.closest('.td-scroll');
    if (!el || !box) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 72;
    box.scrollTo({ top, behavior: 'smooth' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 1400);
  }

  function revealSection(id) {
    setTab('details');
    window.setTimeout(() => jump(id), 0);
  }

  async function run(name, request, okText) {
    setBusy(name); setMsg(null);
    try {
      const r = await request();
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      setMsg({ tone: 'ok', text: okText });
      await load();
      if (onChanged) onChanged();
    } catch (e) {
      setMsg({ tone: 'bad', text: String(e.message || e) });
    } finally {
      setBusy(null);
    }
  }

  const actor = () => ({ actor_email: user.email, actor_role: user.role });
  const pick = () => run('pick', () => fetch(`/api/escalations/${issueId}/pick`, { method: 'POST', headers: JSON_H, body: JSON.stringify({ actor_email: user.email }) }), 'Picked. The pick is recorded once with your name and time.');
  const saveFeedback = () => run('fb', () => fetch(`/api/escalations/${issueId}`, { method: 'PATCH', headers: JSON_H, body: JSON.stringify({ kam_feedback_status: drafts.fb, ...actor() }) }), 'KAM feedback saved to the audit trail.');
  const submitJustification = () => run('just', () => fetch(`/api/escalations/${issueId}/feedback-justification`, { method: 'POST', headers: JSON_H, body: JSON.stringify({ justification: drafts.just || '' }) }), 'Justification recorded. The 24h feedback window has reopened.');
  const submitPickJustification = () => run('pjust', () => fetch(`/api/escalations/${issueId}/pick-justification`, { method: 'POST', headers: JSON_H, body: JSON.stringify({ justification: drafts.pjust || '' }) }), 'Justification recorded for the missed pick.');
  const followup = (level) => run(`fu-${level}`, () => fetch(`/api/escalations/${issueId}/followup`, { method: 'POST', headers: JSON_H, body: JSON.stringify({ level, actor_email: user.email }) }), 'Follow-up recorded in the audit log.');

  const e = d?.data;
  const fb = d?.feedback;
  const pk = d?.pick;
  const audit = d?.audit || [];
  const now = Date.now();
  const age = e ? hoursSince(e.submitted_at) : 0;
  const submittedAt = time(e?.submitted_at);
  const layer1Filled = !!(e?.layer1_response || '').trim();
  const closed = !!e && ['Resolved', 'Closed'].includes(e.issue_status);
  const consignment = consignmentView(e?.consignment_id, e?.concern_hub);
  const feedbackDone = !!fb?.status && fb.status !== 'Pending';
  const [priorityLabel, priorityTone] = PRIORITY[e?.priority_scale] || [e?.priority_scale || 'No priority', 'slate'];

  const layerRows = LAYERS.map((layer, index) => {
    const filled = !!(e?.[layer.key] || '').trim();
    const aboveFilled = LAYERS.slice(0, index).every((item) => !(e?.[item.key] || '').trim());
    const late = !filled && aboveFilled && age > layer.hours;
    // An earlier layer answered (or the issue is closed): this layer is never reached.
    const skipped = !filled && (!aboveFilled || closed);
    return { ...layer, filled, late: late && !skipped, skipped, state: filled ? 'done' : skipped ? 'hidden' : late ? 'late' : 'wait' };
  });

  const aboveAnswered = (key) => layerRows.slice(0, LAYERS.findIndex((l) => l.key === key)).some((l) => l.filled);

  const kamFollowupAvailable = !!(plan?.kam?.available && !plan.kam.done);
  const cmFollowupIndex = plan?.cm?.findIndex((item) => item.unlocked && !item.done) ?? -1;
  const followupLevel = kamFollowupAvailable ? 0 : cmFollowupIndex >= 0 ? cmFollowupIndex + 1 : null;

  // What the viewer should do next. One-click actions run from the banner; actions that need input
  // (a reason, an outcome) jump to their form in the Activity list.
  let next = { tone: 'calm', title: 'No action needed from you yet', detail: 'Waiting on the hub response sheet.' };
  let primary = null;
  if (e && pk?.phase === 'justification_due' && pk.can_justify && !hubReadOnly) {
    next = { tone: 'bad', title: `CM pick was ${pk.picked_at ? 'late' : 'missed'}. Add a justification (${pk.justifications_used + 1} of ${pk.justification_limit})`, detail: pk.justify_due_at ? `Due by ${shortDhaka(pk.justify_due_at)}` : 'Due within 24 h' };
    primary = { label: 'Add justification', onClick: () => revealSection('sec-pick') };
  } else if (e && e.cm_assigned && !e.business_pick_time && !hubReadOnly && canPick(user, e)) {
    next = { tone: 'warn', title: 'CM pick is required', detail: pk?.deadline_at ? `${e.priority_scale || ''} pick due by ${shortDhaka(pk.deadline_at)}. The pick is recorded once.`.trim() : 'This issue is assigned to CM. The pick is recorded once.' };
    primary = { label: busy === 'pick' ? 'Saving…' : 'CM picked', onClick: pick };
  } else if (e && fb?.phase === 'justification_due' && fb.can_justify && !hubReadOnly) {
    next = { tone: 'bad', title: `KAM feedback is overdue. Add a justification (${fb.justifications_used + 1} of ${fb.justification_limit})`, detail: 'A justification reopens the 24 h feedback window.' };
    primary = { label: 'Add justification', onClick: () => revealSection('sec-feedback') };
  } else if (e && fb?.can_respond && fb.phase === 'pending' && !hubReadOnly) {
    next = { tone: 'warn', title: 'Give KAM feedback', detail: fb.due_at ? `Due by ${shortDhaka(fb.due_at)}. Choose an outcome to complete it.` : 'Choose an outcome to complete feedback.' };
    primary = { label: 'Give feedback', onClick: () => revealSection('sec-feedback') };
  } else if (e && !layer1Filled && age > 2) {
    next = { tone: 'bad', title: 'The hub has not answered yet', detail: `Layer 1 was due ${shortDhaka(new Date(submittedAt + 2 * HOUR).toISOString())}. It moves up to the cluster and regional leads.` };
  } else if (e && followupLevel != null && !hubReadOnly) {
    next = { tone: 'warn', title: 'Record the next follow-up', detail: 'A follow-up is available for this issue.' };
    primary = { label: busy?.startsWith('fu-') ? 'Recording…' : 'Record follow-up', onClick: () => followup(followupLevel) };
  } else if (e && closed) {
    next = { tone: 'good', title: `This issue is ${e.issue_status.toLowerCase()}`, detail: 'No further action is needed.' };
  }

  // Progress: Raised → Hub response → KAM feedback → Resolved
  const hubDue = submittedAt + 2 * HOUR;
  const hubState = layer1Filled ? 'done' : now > hubDue ? 'late' : 'current';
  const fbDue = time(fb?.due_at);
  const fbLate = !feedbackDone && fb && (fb.phase === 'justification_due' || fb.phase === 'escalated');
  const steps = [
    { label: 'Raised', meta: shortDhaka(e?.submitted_at), state: 'done', icon: 'escalation' },
    { label: 'Hub response', meta: layer1Filled ? 'Responded' : hubState === 'late' ? `Late by ${dur(now - hubDue)}` : `Due ${shortDhaka(new Date(hubDue || now).toISOString())}`, state: hubState, icon: 'hub' },
    {
      label: 'KAM feedback',
      meta: feedbackDone ? fb.status : fbLate ? (fb.phase_label || 'Overdue') : Number.isFinite(fbDue) ? `Due ${shortDhaka(fb.due_at)}` : 'After the hub response',
      state: feedbackDone || (closed && !fb) ? 'done' : fbLate ? 'late' : layer1Filled ? 'current' : 'upcoming',
      icon: 'feedback',
    },
    { label: 'Resolved', meta: closed ? e.issue_status : e?.resolution_due_at ? `By ${shortDhaka(e.resolution_due_at)}` : '—', state: closed ? 'done' : e?.resolution_breach ? 'late' : 'upcoming', icon: 'resolved' },
  ];

  // SLA clocks
  const clocks = [];
  if (e) {
    clocks.push(layer1Filled
      ? { label: 'Hub response', value: 'Responded', meta: 'Layer 1 answered', frac: 1, tone: 'good' }
      : now > hubDue
        ? { label: 'Hub response', value: `${dur(now - hubDue)} late`, meta: 'Target 2 h · no answer', frac: 1, tone: 'bad' }
        : { label: 'Hub response', value: `${dur(hubDue - now)} left`, meta: 'Target 2 h', frac: (now - submittedAt) / (2 * HOUR), tone: 'warn' });
    if (fb) {
      if (feedbackDone) clocks.push({ label: 'KAM feedback', value: fb.status, meta: fb.given_at ? `Given ${shortDhaka(fb.given_at)}` : 'Recorded', frac: 1, tone: isResolvedFeedback(fb.status) ? 'good' : 'warn' });
      else if (!Number.isFinite(fbDue)) clocks.push({ label: 'KAM feedback', value: 'Not started', meta: 'Starts after the hub response', frac: 0, tone: 'idle' });
      else if (now > fbDue) clocks.push({ label: 'KAM feedback', value: `${dur(now - fbDue)} late`, meta: fb.phase_label || `Was due ${shortDhaka(fb.due_at)}`, frac: 1, tone: 'bad' });
      else clocks.push({ label: 'KAM feedback', value: `${dur(fbDue - now)} left`, meta: `Due ${shortDhaka(fb.due_at)}`, frac: 1 - (fbDue - now) / (24 * HOUR), tone: fbDue - now < 6 * HOUR ? 'warn' : 'info' });
    }
    const resDue = time(e.resolution_due_at);
    if (closed) clocks.push({ label: 'Resolution', value: e.issue_status, meta: 'No further action', frac: 1, tone: 'good' });
    else if (!Number.isFinite(resDue)) clocks.push({ label: 'Resolution', value: '—', meta: 'No target set', frac: 0, tone: 'idle' });
    else if (now > resDue || e.resolution_breach) clocks.push({ label: 'Resolution', value: now > resDue ? `${dur(now - resDue)} late` : 'Breached', meta: `Was due ${shortDhaka(e.resolution_due_at)}`, frac: 1, tone: 'bad' });
    else clocks.push({ label: 'Resolution', value: `${dur(resDue - now)} left`, meta: `Due ${shortDhaka(e.resolution_due_at)}`, frac: (now - submittedAt) / (resDue - submittedAt), tone: 'info' });
  }

  const statusTone = closed ? 'good' : e?.issue_status === 'Open' ? 'info' : e?.issue_status ? 'warn' : 'idle';
  const people = e ? [
    { name: e.kam_name || e.email || 'KAM', role: e.channel === 'MX' ? 'KAM' : 'Raised by', tone: 'violet' },
    ...(e.channel === 'MX' && e.email ? [{ name: e.email, role: 'Raised by (MX form)', tone: 'slate' }] : []),
    ...(e.cm_assigned ? [{ name: e.cm_owner_name || e.cm_owner_email || 'CM queue', role: 'CM owner', tone: 'blue' }] : []),
  ] : [];
  const frFilled = !!(e?.final_response || '').trim();

  return (
    <TrackerDrawerFrame open={open} onClose={onClose} labelledBy="drawer-title">
      <header className="td-head">
        <div className="td-top">
          <CopyId id={issueId} />
          {e && <span className={`td-prio ${priorityTone}`}>{priorityLabel}</span>}
          {e && <span className={`td-status ${statusTone}`}><i aria-hidden="true" />{e.issue_status || 'No status'}</span>}
          {e?.channel && <span className={`td-chan ${e.channel === 'MX' ? 'mx' : 'kam'}`}>{e.channel}</span>}
          <div className="td-top-end"><CloseButton onClose={onClose} /></div>
        </div>

        {e && (
          <>
            <div className="td-hero">
              <span className="td-hero-tile"><Tile icon="category" tone={priorityTone} size="lg" /></span>
              <div className="td-hero-copy">
                <h2>{e.merchant_name || e.issue_category || 'Issue'}</h2>
                <p>{[e.issue_category, e.issue_sub_category, [e.concern_hub, e.zone].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</p>
              </div>
              <span className="td-raised">Raised {shortDhaka(e.submitted_at)}<b>{dur(now - submittedAt)} ago</b></span>
            </div>

            <NextBanner {...next} actionLabel={primary?.label} onAction={primary?.onClick} disabled={!!busy} />
            <Progress steps={steps} />
          </>
        )}
      </header>

      {e && (
        <div className="td-clocks" style={{ '--n': clocks.length }}>
          {clocks.map((c) => <Clock key={c.label} {...c} />)}
        </div>
      )}

      <div className="td-tabs" role="tablist" aria-label="Issue sections">
        <button type="button" role="tab" aria-selected={tab === 'details'} className={tab === 'details' ? 'on' : ''} onClick={() => setTab('details')}>Details</button>
        <button type="button" role="tab" aria-selected={tab === 'audit'} className={tab === 'audit' ? 'on' : ''} onClick={() => setTab('audit')}>Audit log <span>{audit.length + 1}</span></button>
      </div>

      <div className="td-body" role="tabpanel">
        {err && <div className="box box-bad" role="alert">{err}</div>}
        {!d && !err && <div className="td-empty">Loading issue…</div>}
        {e && msg && <div className={`box box-${msg.tone}`} role="status">{msg.text}</div>}

        {e && tab === 'details' && (
          <div className="td-grid">
            <div className="td-col-main">
              {e.duplicate_of && (
                <div className="td-note warn">
                  Possible duplicate of <button type="button" className="linkbtn" onClick={() => onOpen(e.duplicate_of)}>{e.duplicate_of}</button> (same Consignment ID and category).
                </div>
              )}

              <section className="td-panel td-report" id="sec-details">
                <span className="td-report-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 17h3l2-4V7H5v6h3zM14 17h3l2-4V7h-6v6h3z" /></svg></span>
                <div>
                  <h3 className="td-panel-h">What was reported</h3>
                  <p>{e.issue_details || '—'}</p>
                </div>
              </section>

              <Panel title="Activity" id="sec-timeline">
                <ol className="td-acts">
                  <Act state="done" icon="escalation" title="Issue raised" meta={`${shortDhaka(e.submitted_at)} · ${e.channel || '—'} · ${e.kam_name || e.email || '—'}${e.cm_assigned ? ' · assigned to CM' : ''}`} />

                  {e.business_pick_time ? (
                    <Act state="done" icon="pick" title="Business pick" meta={`Picked ${shortDhaka(e.business_pick_time)} · ${e.cm_assigned ? 'CM picked' : 'at raise'}`} tag={pk?.missed ? 'Late' : undefined}>
                      <Justifications list={pk?.justifications} />
                    </Act>
                  ) : hubReadOnly ? (
                    <Act state="wait" icon="pick" title="Business pick" meta="Not picked yet. Picks come from the hub response sheet." />
                  ) : (
                    <Act
                      id="sec-pick"
                      state={pk?.phase === 'escalated' || pk?.phase === 'justification_due' ? 'late' : 'due'}
                      icon="pick"
                      title={pk?.missed ? 'CM pick missed' : 'CM pick'}
                      meta={pk?.applies ? `${pk.priority} target ${pk.minutes_limit} min · due ${shortDhaka(pk.deadline_at)}${pk.phase_label ? ` · ${pk.phase_label}` : ''}` : 'Waiting for CM picked.'}
                      action={canPick(user, e) && !hubReadOnly ? <button type="button" className="btn y sm" disabled={!!busy} onClick={pick}>{busy === 'pick' ? 'Saving…' : 'CM picked'}</button> : null}
                    >
                      {pk?.phase === 'justification_due' && <div className="td-note warn">{pk.missed && pk.picked_at ? 'The pick was late' : 'The pick was missed'}. Select a justification reason ({pk.justifications_used + 1} of {pk.justification_limit}) within 24h.</div>}
                      {pk?.phase === 'escalated' && <div className="td-note bad">Pick failure. The justification window passed. Raised to the CM Lead.</div>}
                      <Justifications list={pk?.justifications} />
                      {pk?.can_justify && !hubReadOnly && (
                        <div className="td-form">
                          <label>Reason for missed pick
                            <select className="inp" value={drafts.pjust ?? ''} onChange={(ev) => setDrafts({ ...drafts, pjust: ev.target.value })}>
                              <option value="">Select a reason</option>
                              {PICK_JUSTIFICATION_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                            </select>
                          </label>
                          <div className="td-form-do">
                            <button type="button" className="td-dark-btn sm" disabled={!!busy || !drafts.pjust} onClick={submitPickJustification}>{busy === 'pjust' ? 'Submitting…' : 'Submit justification'}</button>
                          </div>
                        </div>
                      )}
                    </Act>
                  )}

                  {layerRows.map((layer) => (
                    <Act key={layer.key} state={layer.state} icon="hub" title={layer.label} meta={layer.filled ? 'Responded' : layer.skipped ? (aboveAnswered(layer.key) ? 'Not reached. An earlier layer answered.' : 'Not reached. The issue is closed.') : layer.late ? `No answer · target ${layer.hours} h` : 'Awaiting the hub response sheet'} tag={layer.late ? `Late ${dur(now - (submittedAt + layer.hours * HOUR))}` : undefined}>
                      {layer.filled && <p className="td-quote">{e[layer.key]}</p>}
                    </Act>
                  ))}

                  <Act state={frFilled ? 'done' : 'wait'} icon="resolved" title="Final response" meta={frFilled ? 'Recorded' : 'Awaiting the Final Response in the hub response sheet'}>
                    {frFilled && <p className="td-quote">{e.final_response}</p>}
                  </Act>

                  {fb && (
                    <Act
                      id="sec-feedback"
                      state={feedbackDone ? 'done' : fb.phase === 'justification_due' || fb.phase === 'escalated' ? 'late' : fb.can_respond ? 'due' : 'wait'}
                      icon="feedback"
                      title="KAM feedback"
                      meta={`${fb.status || 'Pending'}${fb.phase_label ? ` · ${fb.phase_label}` : ''}${fb.phase === 'pending' && fb.due_at ? ` · due ${shortDhaka(fb.due_at)}` : ''}`}
                    >
                      {isResolvedFeedback(fb.status) && <div className="td-note good"><b>Closed.</b> KAM feedback is {fb.status}, so this issue is closed.</div>}
                      {fb.status === 'Not executed as requested' && <div className="td-note bad"><b>Not executed as requested.</b> Review the hub response and follow up.</div>}
                      {fb.phase === 'justification_due' && <div className="td-note warn">Feedback was not given within 24h. Give a justification ({fb.justifications_used + 1} of {fb.justification_limit}) to reopen the 24h window.</div>}
                      {fb.phase === 'escalated' && <div className="td-note bad">Raised to the Team Lead as a Feedback failure after {fb.justification_limit} justifications.</div>}
                      <Justifications list={fb.justifications} />
                      {fb.can_justify && !hubReadOnly && (
                        <div className="td-form">
                          <label>Justification
                            <textarea className="inp" rows={3} value={drafts.just ?? ''} onChange={(ev) => setDrafts({ ...drafts, just: ev.target.value })} />
                          </label>
                          <div className="td-form-do">
                            <button type="button" className="td-dark-btn sm" disabled={!!busy || !String(drafts.just || '').trim()} onClick={submitJustification}>{busy === 'just' ? 'Submitting…' : 'Submit justification'}</button>
                          </div>
                        </div>
                      )}
                      {fb.can_respond && fb.phase !== 'justification_due' && !hubReadOnly && (
                        <div className="td-form">
                          <label htmlFor="kam-feedback-outcome">Feedback outcome</label>
                          <select id="kam-feedback-outcome" className="inp" value={drafts.fb ?? ''} onChange={(ev) => setDrafts({ ...drafts, fb: ev.target.value })}>
                            <option value="">Choose outcome…</option>
                            {FEEDBACK_OUTCOMES.map((o) => <option key={o}>{o}</option>)}
                          </select>
                          <div className="td-form-do">
                            <button type="button" className="td-dark-btn sm" disabled={!!busy || !drafts.fb} onClick={saveFeedback}>{busy === 'fb' ? 'Saving…' : 'Save feedback'}</button>
                          </div>
                        </div>
                      )}
                      {!fb.can_respond && !fb.can_justify && fb.status === 'Pending' && <p className="td-muted">Only the KAM or CM owner of this issue can respond.</p>}
                    </Act>
                  )}

                  {plan && (
                    <>
                      <Act
                        id="sec-followups"
                        state={FU_STATE[kamStatus(plan.kam)]}
                        icon="followup"
                        title="KAM follow-up"
                        meta={`${FU_LABEL[kamStatus(plan.kam)]}${plan.kam.dueAt ? ` · due ${shortDhaka(plan.kam.dueAt)}` : ''}${plan.kam.hiddenReason && kamStatus(plan.kam) === 'hidden' ? ` · ${plan.kam.hiddenReason}` : ''}`}
                        action={!hubReadOnly && plan.kam.available && !plan.kam.done ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(0)}>{busy === 'fu-0' ? 'Recording…' : 'Record'}</button> : null}
                      />
                      {isCmFunctionViewer && plan.cm.map((c, i) => (
                        <Act
                          key={i}
                          state={FU_STATE[c.status] || 'wait'}
                          icon="followup"
                          title={`CM ${['1st', '2nd', '3rd'][i]} follow-up`}
                          meta={`${FU_LABEL[c.status] || c.status}${c.dueAt ? ` · due ${shortDhaka(c.dueAt)}` : ''}`}
                          action={!hubReadOnly && c.unlocked && !c.done ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(i + 1)}>{busy === `fu-${i + 1}` ? 'Recording…' : 'Record'}</button> : null}
                        />
                      ))}
                    </>
                  )}
                </ol>
              </Panel>
            </div>

            <div className="td-col-side">
              <Panel title="Parcel">
                <PropRows rows={[
                  { label: 'Consignment', value: consignment.invalid ? 'Consignment ID needs correction' : consignment.value, icon: 'parcel', mono: !consignment.invalid },
                  { label: 'Merchant', value: e.merchant_name, icon: 'merchant' },
                  { label: 'Hub', value: e.concern_hub, icon: 'hub' },
                  { label: 'Zone', value: e.zone, icon: 'zone' },
                  { label: 'Channel', value: e.channel, icon: 'mx' },
                  { label: 'Open for', value: closed ? 'Closed' : dur(now - submittedAt), icon: 'sla' },
                ]} />
              </Panel>
              <Panel title="People">
                <div className="td-people">
                  {people.map((p) => <Person key={`${p.role}-${p.name}`} {...p} />)}
                </div>
              </Panel>
            </div>
          </div>
        )}

        {e && tab === 'audit' && (
          <ol className="td-audit">
            {audit.length === 0 && <li className="td-empty">No changes since the issue was raised.</li>}
            {audit.slice().reverse().map((a, i) => (
              <li className="td-panel" key={i}>
                <span className="td-audit-ic" aria-hidden="true"><SpriteIcon name="audit" /></span>
                <div>
                  <div className="td-audit-h"><b>{FIELD_LABEL[a.field_name] || a.field_name}</b><code>{a.source || 'TRACKER'}</code></div>
                  <p>{a.new_value || '—'}</p>
                  <small>By {a.actor_email || '—'} · {formatDhaka(a.created_at)}</small>
                </div>
              </li>
            ))}
            <li className="td-panel">
              <span className="td-audit-ic" aria-hidden="true"><SpriteIcon name="escalation" /></span>
              <div>
                <div className="td-audit-h"><b>Escalation created</b><code>{e.channel === 'MX' ? 'FORM_MX' : 'FORM_KAM'}</code></div>
                <p>Channel={e.channel || '—'}, Zone={e.zone || '—'}, Hub={e.concern_hub || '—'}, Priority={e.priority_scale || '—'}</p>
                <small>By {e.email || '—'} · {formatDhaka(e.submitted_at)}</small>
              </div>
            </li>
          </ol>
        )}
      </div>
    </TrackerDrawerFrame>
  );
}

'use client';
import { useCallback, useEffect, useState } from 'react';
import { formatDhaka, hoursSince } from '../lib/time';
arena/b0af6070-carrybee-issue-escalation
=======
import { PriPill, SlaPill, StatusPill, Zc } from './TrackerPills';
main
import { canPick } from '../lib/roles';
import { PICK_JUSTIFICATION_REASONS } from '../lib/pickSla';
import { getMe } from './cw/meClient';
import { markTrackerSeen } from './useTrackerBadge';
import {
  ActivityItem,
  Avatar,
  DetailRows,
  DrawerContent,
  DrawerFooter,
  DrawerFrame,
  DrawerHero,
  DrawerStepper,
  DrawerTabs,
  DrawerTopBar,
  InfoCard,
  NextAction,
  SectionTitle,
  SlaStrip,
  StatusPill,
} from './IssueDrawerUI';

const LAYERS = [
  { key: 'layer1_response', label: 'Layer 1 · HUB Incharge', short: 'Layer 1', hours: 2 },
  { key: 'layer2_response', label: 'Layer 2 · Cluster Lead', short: 'Layer 2', hours: 4 },
  { key: 'layer3_response', label: 'Layer 3 · Regional Lead', short: 'Layer 3', hours: 6 },
];
const FB_OUTCOMES = ['Resolved', 'Not Resolved', 'Improper Remarks'];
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
const STATE_LABEL = { done: 'Done', due: 'Due now', late: 'Late', wait: 'Waiting', locked: 'Locked', hidden: 'Not needed' };
const JSON_H = { 'Content-Type': 'application/json' };

function kamStatus(kam) {
  if (kam.done) return 'done';
  if (!kam.available) return 'hidden';
  return kam.dueAt && new Date(kam.dueAt) < new Date() ? 'overdue' : 'due';
}

function TL({ id, state, title, meta, action, children }) {
  return (
    <li id={id} className={`tl ${state}`}>
      <span className="tl-dot" aria-hidden="true" />
      <div className="tl-main">
        <div className="tl-top"><b>{title}</b><span className="tl-state">{STATE_LABEL[state] || ''}</span></div>
        {meta && <div className="tl-meta">{meta}</div>}
        {children}
        {action && <div className="tl-act">{action}</div>}
      </div>
    </li>
  );
}

// Issue drawer. Every write still goes through the existing API, which enforces
// roles, set-once rules and audit logging; this file only changes presentation.
export default function IssueDrawer({ issueId, user, onClose, onChanged, onOpen }) {
  const [d, setD] = useState(null);
  const [plan, setPlan] = useState(null);
  const [planPermissions, setPlanPermissions] = useState({ kam: false, cm: false });
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(null);
  const [tab, setTab] = useState('overview');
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
      setPlanPermissions(b.ok ? (jb.permissions || { kam: false, cm: false }) : { kam: false, cm: false });
    } catch (e) {
      setErr(String(e.message || e));
    }
  }, [issueId]);

  useEffect(() => {
arena/b0af6070-carrybee-issue-escalation
    setD(null); setPlan(null); setMsg(null); setErr(null); setDrafts({}); setTab('overview');
=======
    setD(null); setPlan(null); setPlanPermissions({ kam: false, cm: false }); setMsg(null); setErr(null); setDrafts({}); setTab('case');
main
    load();
  }, [issueId, load]);

  function jump(id) {
    const el = document.getElementById(id);
    const content = el?.closest('.id-content');
    if (!el || !content) return;
    // Normally the content pane scrolls. Phone and zoomed/short-viewport layouts
    // make the drawer itself the scroll container, so jump there instead.
    const contentScrolls = ['auto', 'scroll'].includes(getComputedStyle(content).overflowY);
    const box = contentScrolls ? content : el.closest('.id-drawer');
    if (!box) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 18;
    box.scrollTo({ top, behavior: 'smooth' });
  }

  function revealSection(id) {
    setTab('overview');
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
  const age = e ? hoursSince(e.submitted_at) : 0;
  const layer1Filled = !!(e?.layer1_response || '').trim();
  const closed = !!e && ['Resolved', 'Closed'].includes(e.issue_status);
  const feedbackDone = !!fb?.status && fb.status !== 'Pending';

  const layerRows = LAYERS.map((layer, index) => {
    const filled = !!(e?.[layer.key] || '').trim();
    const aboveFilled = LAYERS.slice(0, index).every((item) => !(e?.[item.key] || '').trim());
    const late = !filled && aboveFilled && age > layer.hours;
    return { ...layer, filled, late, state: filled ? 'done' : late ? 'late' : 'wait' };
  });

  const kamFollowupAvailable = !!(plan?.kam?.available && !plan.kam.done);
  const cmFollowupIndex = plan?.cm?.findIndex((item) => item.unlocked && !item.done) ?? -1;
  const followupLevel = kamFollowupAvailable ? 0 : cmFollowupIndex >= 0 ? cmFollowupIndex + 1 : null;

  let next = { tone: 'calm', title: 'No action needed from you yet', detail: 'Waiting on the hub response sheet.' };
  let primaryAction = null;

  if (e && pk?.phase === 'justification_due' && pk.can_justify && !hubReadOnly) {
    next = { tone: 'warn', title: 'Select a pick justification reason', detail: `Justification ${pk.justifications_used + 1} of ${pk.justification_limit} is due within 24h.` };
    primaryAction = { label: 'Add justification', jumpTarget: 'sec-pick', disabled: !!busy };
  } else if (e && e.cm_assigned && !e.business_pick_time && !hubReadOnly && canPick(user, e)) {
    next = { tone: 'warn', title: 'CM picked is required', detail: 'This issue is assigned to CM. The pick is recorded once.' };
    primaryAction = { label: 'CM picked', jumpTarget: 'sec-pick', onClick: pick, disabled: !!busy };
  } else if (e && fb?.phase === 'justification_due' && fb.can_justify && !hubReadOnly) {
    next = { tone: 'warn', title: 'Add a feedback justification', detail: `Justification ${fb.justifications_used + 1} of ${fb.justification_limit} reopens the 24h feedback window.` };
    primaryAction = { label: 'Add justification', jumpTarget: 'sec-feedback', disabled: !!busy };
  } else if (e && fb?.can_respond && fb.phase === 'pending' && !hubReadOnly) {
    next = { tone: 'warn', title: 'Submit KAM feedback', detail: fb.due_at ? `Feedback is due ${formatDhaka(fb.due_at)}.` : 'Choose an outcome to complete feedback.' };
    primaryAction = { label: 'Save feedback', jumpTarget: 'sec-feedback', onClick: saveFeedback, disabled: !!busy || !drafts.fb };
  } else if (e && !layer1Filled && age > 2) {
    next = { tone: 'bad', title: 'Hub Layer 1 is overdue', detail: 'Waiting on the hub response sheet.' };
  } else if (e && followupLevel != null && !hubReadOnly) {
    next = { tone: 'warn', title: 'Record the next follow-up', detail: 'A follow-up is available for this issue.' };
    primaryAction = { label: 'Record follow-up', jumpTarget: 'sec-followups', onClick: () => followup(followupLevel), disabled: !!busy };
  } else if (e && closed) {
    next = { tone: 'calm', title: 'This issue is closed', detail: 'No further action is required.' };
  }

  const steps = [
    { label: 'Raised', state: 'done' },
    { label: 'Hub L1', state: layer1Filled ? 'done' : 'current' },
    { label: 'KAM feedback', state: feedbackDone ? 'done' : layer1Filled ? 'current' : 'upcoming' },
    { label: 'Closed', state: closed ? 'done' : 'upcoming' },
  ];

  const slaItems = [
    { label: 'Hub Layer 1', value: layer1Filled ? 'Responded' : age > 2 ? 'Overdue' : 'Waiting', tone: layer1Filled ? 'good' : age > 2 ? 'bad' : '' },
    { label: 'KAM feedback', value: fb?.status || 'Pending', tone: feedbackDone ? 'good' : fb?.can_respond ? 'warn' : '' },
    { label: 'Resolution', value: e?.resolution_due_at ? formatDhaka(e.resolution_due_at) : '—', tone: e?.resolution_breach ? 'bad' : '' },
  ];

  const timelineItems = [
    { title: 'Escalation created', meta: `${e?.channel || '—'} · ${e?.kam_name || e?.email || '—'}`, time: e ? formatDhaka(e.submitted_at) : '', tone: 'done' },
    ...(e?.business_pick_time ? [{ title: 'Business pick recorded', meta: e.cm_assigned ? 'CM picked' : 'Picked at raise', time: formatDhaka(e.business_pick_time), tone: 'good' }] : []),
    ...layerRows.map((layer) => ({
      title: layer.label,
      meta: layer.filled ? String(e[layer.key]) : layer.late ? `Overdue · past ${layer.hours}h` : 'Awaiting hub response sheet',
      time: '',
      tone: layer.state,
    })),
    ...(e?.final_response ? [{ title: 'Final response recorded', meta: e.final_response, time: '', tone: 'done' }] : []),
    ...(fb ? [{ title: 'KAM feedback', meta: `${fb.status || 'Pending'}${fb.phase_label ? ` · ${fb.phase_label}` : ''}`, time: fb.due_at ? `Due ${formatDhaka(fb.due_at)}` : '', tone: feedbackDone ? 'good' : fb.can_respond ? 'warn' : 'neutral' }] : []),
  ];

  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'timeline', label: 'Timeline' },
    { key: 'audit', label: 'Audit', count: audit.length + 1 },
  ];

  return (
    <DrawerFrame open={open} onClose={onClose} labelledBy="drawer-title">
      <div className="id-drawer-head">
        <DrawerTopBar issueId={issueId} onClose={onClose}>
          {e && <StatusPill tone="neutral">{e.zone} · {e.concern_hub || '—'}</StatusPill>}
          {e && <StatusPill tone="warn">{e.priority_scale || '—'}</StatusPill>}
          {e && <StatusPill tone={closed ? 'good' : e.issue_status === 'Open' ? 'info' : 'neutral'}>{e.issue_status || 'No status'}</StatusPill>}
        </DrawerTopBar>
        {e && (
          <DrawerHero
            title={e.merchant_name || e.issue_category || 'Issue'}
            subtitle={[e.issue_category, e.issue_sub_category].filter(Boolean).join(' · ')}
            meta={`${e.consignment_id || 'No consignment'} · ${e.concern_hub || 'No hub'} · Raised by ${e.kam_name || e.email || '—'}`}
          >
            <DrawerStepper steps={steps} />
            <SlaStrip items={slaItems} />
            <NextAction
              {...next}
              actionLabel={primaryAction ? 'View details' : undefined}
              onAction={primaryAction?.jumpTarget ? () => revealSection(primaryAction.jumpTarget) : undefined}
              helperLabel={primaryAction ? undefined : 'Live status'}
            />
          </DrawerHero>
        )}
        <DrawerTabs tabs={tabs} active={tab} onChange={setTab} aside="Live data" />
      </div>

      <DrawerContent tabKey={tab}>
        {err && <div className="box box-bad" role="alert">{err}</div>}
        {!d && !err && <div className="id-empty">Loading issue…</div>}
        {e && msg && <div className={`box box-${msg.tone}`} role="status">{msg.text}</div>}

        {e && tab === 'overview' && (
          <div className="id-layout">
            <div className="id-main-col">
              <nav className="jumpnav" aria-label="Jump to section">
                <button type="button" onClick={() => jump('sec-details')}>Details</button>
                <button type="button" onClick={() => jump('sec-timeline')}>Timeline</button>
                {fb && <button type="button" onClick={() => jump('sec-feedback')}>KAM feedback</button>}
                {plan && <button type="button" onClick={() => jump('sec-followups')}>Follow-ups</button>}
              </nav>

              {e.duplicate_of && (
                <div className="id-inline-note warn">
                  Possible duplicate of <button type="button" className="linkbtn" onClick={() => onOpen(e.duplicate_of)}>{e.duplicate_of}</button> (same Consignment ID and category).
                </div>
              )}

              <section className="id-section" id="sec-details">
                <SectionTitle>Issue summary</SectionTitle>
                <div className="id-section-body">{e.issue_details || '—'}</div>
              </section>

              <section className="id-section" id="sec-timeline">
                <SectionTitle>Timeline</SectionTitle>
                <ol className="tl-list">
                  <TL state="done" title="Escalation created" meta={`${formatDhaka(e.submitted_at)} · ${e.channel || '—'} · ${e.kam_name || '—'}`} />

                  {e.business_pick_time ? (
                    <TL state="done" title="Business Pick timing" meta={`Picked ${formatDhaka(e.business_pick_time)} · ${e.cm_assigned ? 'CM picked' : 'at raise'}`}>
                      {pk?.justifications?.length > 0 && (
                        <ul className="audit">
                          {pk.justifications.map((j) => (
                            <li key={j.round}><b>Justification {j.round}</b> · {j.justification} <span className="muted">· {j.submitted_by} · {formatDhaka(j.submitted_at)}</span></li>
                          ))}
                        </ul>
                      )}
                    </TL>
                  ) : hubReadOnly ? (
                    <TL state="wait" title="Business Pick timing" meta="Not picked yet. Picks come from the hub response sheet." />
                  ) : (
                    <TL
                      id="sec-pick"
                      state={pk?.phase === 'escalated' || pk?.phase === 'justification_due' ? 'late' : 'due'}
                      title="Business Pick timing"
                      meta={pk?.applies ? `${pk.priority} within ${pk.minutes_limit} min · due by ${formatDhaka(pk.deadline_at)} · ${pk.phase_label || ''}` : 'Waiting for CM picked.'}
                      action={canPick(user, e) && !hubReadOnly ? <button type="button" className="btn y sm" disabled={!!busy} onClick={pick}>{busy === 'pick' ? 'Saving…' : 'CM picked'}</button> : null}
                    >
                      {pk?.phase === 'justification_due' && <div className="id-inline-note warn">{pk.missed && pk.picked_at ? 'The pick was late' : 'The pick was missed'}. Select a justification reason ({pk.justifications_used + 1} of {pk.justification_limit}) within 24h.</div>}
                      {pk?.phase === 'escalated' && <div className="id-inline-note bad">Pick failure. The justification window passed. Raised to the CM Lead.</div>}
                      {pk?.justifications?.length > 0 && (
                        <ul className="audit">
                          {pk.justifications.map((j) => (
                            <li key={j.round}><b>Justification {j.round}</b> · {j.justification} <span className="muted">· {j.submitted_by} · {formatDhaka(j.submitted_at)}</span></li>
                          ))}
                        </ul>
                      )}
                      {pk?.can_justify && !hubReadOnly && (
                        <div className="fgrid" style={{ marginTop: 10 }}>
                          <label className="field full" style={{ display: 'grid', gap: 6, fontSize: 12.5, fontWeight: 700 }}>Reason for missed pick
                            <select className="inp" value={drafts.pjust ?? ''} onChange={(ev) => setDrafts({ ...drafts, pjust: ev.target.value })}>
                              <option value="">Select a reason</option>
                              {PICK_JUSTIFICATION_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                            </select>
                          </label>
                          <div className="full" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button type="button" className="btn y sm" disabled={!!busy || !drafts.pjust} onClick={submitPickJustification}>{busy === 'pjust' ? 'Submitting…' : 'Submit justification'}</button>
                          </div>
                        </div>
                      )}
                    </TL>
                  )}

                  {layerRows.map((layer) => (
                    <TL key={layer.key} state={layer.state} title={layer.label} meta={layer.filled ? 'Responded' : layer.late ? `Overdue · past ${layer.hours}h` : 'Awaiting hub response sheet'}>
                      {layer.filled && <p className="tl-body">{e[layer.key]}</p>}
                    </TL>
                  ))}

                  {(() => {
                    const frFilled = !!(e.final_response || '').trim();
                    return (
                      <TL state={frFilled ? 'done' : 'wait'} title="Final Response" meta={frFilled ? 'Recorded' : 'Awaiting Final Response in hub response sheet'}>
                        {frFilled && <p className="tl-body">{e.final_response}</p>}
                      </TL>
                    );
                  })()}

                  {fb && (
                    <TL
                      id="sec-feedback"
                      state={feedbackDone ? 'done' : fb.phase === 'justification_due' || fb.phase === 'escalated' ? 'late' : fb.can_respond ? 'due' : 'wait'}
                      title="KAM feedback"
                      meta={`${fb.status || 'Pending'} · ${fb.phase_label || ''}${fb.phase === 'pending' && fb.due_at ? ` · due ${formatDhaka(fb.due_at)}` : ''}`}
                    >
                      {fb.status === 'Resolved' && <div className="id-inline-note good"><b>Closed.</b> KAM feedback is Resolved, so this issue is closed.</div>}
                      {fb.phase === 'justification_due' && <div className="id-inline-note warn">Feedback was not given within 24h. Give a justification ({fb.justifications_used + 1} of {fb.justification_limit}) to reopen the 24h window.</div>}
                      {fb.phase === 'escalated' && <div className="id-inline-note bad">Raised to the Team Lead as a Feedback failure after {fb.justification_limit} justifications.</div>}
                      {fb.justifications.length > 0 && (
                        <ul className="audit">
                          {fb.justifications.map((j) => (
                            <li key={j.round}><b>Justification {j.round}</b> · {j.justification} <span className="muted">· {j.submitted_by} · {formatDhaka(j.submitted_at)}</span></li>
                          ))}
                        </ul>
                      )}
                      {fb.can_justify && !hubReadOnly && (
                        <div className="fgrid" style={{ marginTop: 10 }}>
                          <label className="field full" style={{ display: 'grid', gap: 6, fontSize: 12.5, fontWeight: 700 }}>Justification (at least 20 characters)
                            <textarea className="inp" rows={3} value={drafts.just ?? ''} onChange={(ev) => setDrafts({ ...drafts, just: ev.target.value })} />
                          </label>
                          <div className="full" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button type="button" className="btn y sm" disabled={!!busy} onClick={submitJustification}>{busy === 'just' ? 'Submitting…' : 'Submit justification'}</button>
                          </div>
                        </div>
                      )}
                      {fb.can_respond && fb.phase !== 'justification_due' && !hubReadOnly && (
                        <div className="id-form-card" style={{ marginTop: 10 }}>
                          <div className="id-field">
                            <label htmlFor="kam-feedback-outcome">Feedback outcome</label>
                            <select id="kam-feedback-outcome" className="inp" value={drafts.fb ?? ''} onChange={(ev) => setDrafts({ ...drafts, fb: ev.target.value })}>
                              <option value="">Choose outcome…</option>
                              {FB_OUTCOMES.map((o) => <option key={o}>{o}</option>)}
                            </select>
                          </div>
                          <div className="id-form-actions">
                            <button type="button" className="id-btn id-btn-bee" disabled={!!busy || !drafts.fb} onClick={saveFeedback}>{busy === 'fb' ? 'Saving…' : 'Save feedback'}</button>
                          </div>
                        </div>
                      )}
                      {!fb.can_respond && !fb.can_justify && fb.status === 'Pending' && <div className="muted" style={{ fontSize: 12.5 }}>Only the KAM or CM owner of this issue can respond.</div>}
                    </TL>
                  )}

                  {plan && (
                    <>
                      <TL
                        id="sec-followups"
                        state={FU_STATE[kamStatus(plan.kam)]}
                        title="KAM follow-up"
                        meta={`${FU_LABEL[kamStatus(plan.kam)]}${plan.kam.dueAt ? ` · due ${formatDhaka(plan.kam.dueAt)}` : ''}${plan.kam.hiddenReason && kamStatus(plan.kam) === 'hidden' ? ` · ${plan.kam.hiddenReason}` : ''}`}
                        action={!hubReadOnly && plan.kam.available && !plan.kam.done ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(0)}>{busy === 'fu-0' ? 'Recording…' : 'Record'}</button> : null}
                      />
                      {isCmFunctionViewer && plan.cm.map((c, i) => (
                        <TL
arena/b0af6070-carrybee-issue-escalation
                          key={i}
                          state={FU_STATE[c.status] || 'wait'}
                          title={`CM ${['1st', '2nd', '3rd'][i]} follow-up`}
                          meta={`${FU_LABEL[c.status] || c.status}${c.dueAt ? ` · due ${formatDhaka(c.dueAt)}` : ''}`}
                          action={!hubReadOnly && c.unlocked && !c.done ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(i + 1)}>{busy === `fu-${i + 1}` ? 'Recording…' : 'Record'}</button> : null}
                        />
                      ))}
                    </>
                  )}
                </ol>
              </section>
            </div>

            <aside className="id-side-col">
              <InfoCard title="Case details">
                <DetailRows rows={[
                  { label: 'Consignment', value: e.consignment_id },
                  { label: 'Merchant', value: e.merchant_name },
                  { label: 'Hub', value: e.concern_hub },
                  { label: 'Zone', value: e.zone },
                  { label: 'Channel', value: e.channel },
                  { label: 'Priority', value: e.priority_scale },
                  { label: 'Open for', value: `${Math.round(age)}h` },
                ]} />
              </InfoCard>
=======
                          id="sec-followups"
                          state={FU_STATE[kamStatus(plan.kam)]}
                          title="KAM follow-up"
                          meta={`${FU_LABEL[kamStatus(plan.kam)]}${plan.kam.dueAt ? ` · due ${formatDhaka(plan.kam.dueAt)}` : ''}${plan.kam.hiddenReason && kamStatus(plan.kam) === 'hidden' ? ` · ${plan.kam.hiddenReason}` : ''}`}
                          action={!hubReadOnly && planPermissions.kam && plan.kam.available && !plan.kam.done
                            ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(0)}>{busy === 'fu-0' ? 'Recording…' : 'Record'}</button>
                            : null}
                        />
                        {isCmFunctionViewer && plan.cm.map((c, i) => (
                          <TL
                            key={i}
                            state={FU_STATE[c.status] || 'wait'}
                            title={`CM ${['1st', '2nd', '3rd'][i]} follow-up`}
                            meta={`${FU_LABEL[c.status] || c.status}${c.dueAt ? ` · due ${formatDhaka(c.dueAt)}` : ''}`}
                            action={!hubReadOnly && planPermissions.cm && c.unlocked && !c.done
                              ? <button type="button" className="btn y sm" disabled={!!busy} onClick={() => followup(i + 1)}>{busy === `fu-${i + 1}` ? 'Recording…' : 'Record'}</button>
                              : null}
                          />
                        ))}
                      </>
                    )}
                  </ol>
                </>
              )}
main

              <InfoCard title="Escalation layers">
                <ul className="id-activity-list">
                  {layerRows.map((layer) => (
                    <ActivityItem key={layer.key} title={layer.short} meta={layer.filled ? 'Responded' : layer.late ? 'Overdue' : 'Waiting'} tone={layer.state} />
                  ))}
                </ul>
              </InfoCard>

              <InfoCard title="People">
                <div className="id-people">
                  <div className="id-person"><Avatar name={e.kam_name || e.email} /><span><strong>{e.kam_name || 'KAM'}</strong><small>Requester</small></span></div>
                  {e.cm_assigned && <div className="id-person"><Avatar name={e.cm_owner_name || e.cm_owner_email} tone="neutral" /><span><strong>{e.cm_owner_name || 'CM owner'}</strong><small>CM</small></span></div>}
                </div>
              </InfoCard>
            </aside>
          </div>
        )}

        {e && tab === 'timeline' && (
          <div>
            <SectionTitle>Case timeline</SectionTitle>
            <ul className="id-activity-list">
              {timelineItems.map((item, index) => <ActivityItem key={`${item.title}-${index}`} {...item} />)}
            </ul>
          </div>
        )}

        {e && tab === 'audit' && (
          <div className="id-audit-list">
            <div className="id-audit-entry">
              <div className="id-audit-entry-head"><strong>Escalation Created</strong><span>{e.channel === 'MX' ? 'FORM_MX' : 'FORM_KAM'}</span></div>
              <p>Channel={e.channel || '—'}, Zone={e.zone || '—'}, Hub={e.concern_hub || '—'}, Priority={e.priority_scale || '—'}</p>
              <small>By {e.email || '—'} · {formatDhaka(e.submitted_at)}</small>
            </div>
            {audit.length === 0 && <div className="id-empty">No changes yet.</div>}
            {audit.slice().reverse().map((a, i) => (
              <div className="id-audit-entry" key={i}>
                <div className="id-audit-entry-head"><strong>{FIELD_LABEL[a.field_name] || a.field_name}</strong><span>{a.source || 'TRACKER'}</span></div>
                <p>{a.new_value || '—'}</p>
                <small>By {a.actor_email || '—'} · {formatDhaka(a.created_at)}</small>
              </div>
            ))}
          </div>
        )}
      </DrawerContent>

      {e && (
        <DrawerFooter note={<><span>All changes are recorded in the audit log.</span><span>Last synced just now</span></>}>
          <button type="button" className="id-btn" onClick={() => setTab('audit')}>View audit</button>
          {primaryAction ? (
            <button
              type="button"
              className="id-btn id-btn-primary"
              onClick={primaryAction.onClick || (primaryAction.jumpTarget ? () => revealSection(primaryAction.jumpTarget) : undefined)}
              disabled={primaryAction.disabled}
            >
              {busy && primaryAction.label === 'Save feedback' ? 'Saving…' : primaryAction.label}
            </button>
          ) : (
            <button type="button" className="id-btn id-btn-primary" onClick={onClose}>Close</button>
          )}
        </DrawerFooter>
      )}
    </DrawerFrame>
  );
}

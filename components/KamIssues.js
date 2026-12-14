'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CopyButton from './CopyButton';
import IssueCard from './IssueCard';
import IssueCardViewToggle, { useListLayout } from './IssueCardViewToggle';
import OpsKamTable from './OpsKamTable';
import OpsKamBulkBar from './OpsKamBulkBar';
import { OPS_BULK_MAX, bulkEligible, bulkSelectable, bulkSummary, reasonSummary } from '../lib/opsBulk.mjs';
import DateRangeFilter from './cw/DateRangeFilter';
import { useDateRange } from './cw/useDateRange';
import { fmtN } from './cw/format';
import Tile, { PageTitle } from './cw/Tile';
import KamInsights from './KamInsights';
import { formatDhaka, hoursSince } from '../lib/time';
import { VALIDATIONS, CLOSED_STATUSES, PICK_REQUIRED_FEEDBACK_ERROR, applyAction, canManageOpsLifecycle, canProvideOpsFeedback, dueState } from '../lib/opsLifecycle.mjs';
import ErrorBoundary from './ErrorBoundary';
import { markOpsIssuesSeen, readOpsSeen } from './useOpsBadge';
import { OPS_SOURCE_TABS, OPS_SORT_OPTIONS, KAM_FEEDBACK_QUICK_REPLIES, KAM_FEEDBACK_MAX } from '../lib/opsIssues.mjs';
import { isOverdue, LIST_PAGE_MAX } from '../lib/opsListView.mjs';
import { useVisibleInterval } from './cw/useVisibleInterval';
import { unseenCount } from '../lib/opsBadge.mjs';
import { consignmentView } from '../lib/reescalationIdentity.mjs';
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
  TrackerDrawerFrame,
  dur,
  shortDhaka,
  windowClock,
} from './TrackerDrawerUI';

// KAM Feedback tab. Lists only the Ops Issues named to the signed-in KAM (see lib/opsIssues.mjs).
// Uses the tracker's classes (ph, kpis, chips, qi cards, drawer), so it looks like the rest of the app.
// Lifecycle: Raised (automatic) -> Picked -> In Progress -> Resolved or Not Resolved.
// Pick within 1 office hour of Raised; KAM feedback within 1 office hour of the pick (12:00-20:00 Dhaka, every day;
// after 20:00 the clock starts at 12:00 next day). Close (Resolved or Not Resolved) within 24 hours of Raised.
// Late is flagged, not blocked.
// Validation (Valid, Invalid, Duplicate, No proper info) and KAM Feedback (free text, with quick replies) can be set by the named KAM.

const STATUS_PILL = { Raised: 'p-urg', Picked: 'p-wait', 'In Progress': 'p-wait', Resolved: 'p-ok', 'Not Resolved': 'p-crit' };
const VALIDATION_PILL = { Valid: 'p-ok', Invalid: 'p-urg', Duplicate: 'p-crit', 'No proper info': 'p-crit' };
const NEXT_ACTIONS = {
  Raised: [{ action: 'pick', label: 'Pick issue' }],
  Picked: [{ action: 'start', label: 'Mark In Progress' }],
  'In Progress': [{ action: 'resolve', label: 'Mark Resolved' }, { action: 'not_resolved', label: 'Mark Not Resolved' }],
};
const STEPS = ['Raised', 'Picked', 'In Progress', 'Closed'];
const HOUR = 3600000;
const OPS_PAGE_SIZE = 100;
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'pick', label: 'To pick' },
  { key: 'open', label: 'Picked / in progress' },
  { key: 'closed', label: 'Closed' },
  { key: 'overdue', label: 'Overdue' },
];

// CSV download for the current source/filter/search view (capped at LIST_PAGE_MAX = 500 rows).
const OPS_CSV_HEAD = ['Issue ID', 'Raised (Dhaka)', 'Source', 'Consignment', 'Merchant', 'Category', 'Sub-category', 'Hub', 'KAM', 'Issue status', 'Validation', 'Picked (Dhaka)', 'Resolved (Dhaka)', 'Hub feedback', 'KAM feedback'];
function opsExportRow(i) {
  const src = OPS_SOURCE_TABS.find((t) => t.key === i.source)?.label || i.source || '';
  return [i.issue_id, formatDhaka(i.raised_at), src, i.consignment_id || '', i.merchant_name || '', i.issue_category || '', i.issue_sub_category || '', i.hub_name || '', i.kam_name || '', i.issue_status || '', i.validation || '', formatDhaka(i.picked_at), formatDhaka(i.resolved_at), i.hub_feedback || '', i.kam_feedback || ''];
}
function opsToCsv(rows) {
  return [OPS_CSV_HEAD, ...rows.map(opsExportRow)].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}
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

// Owner avatar: initials only, never the full name.
function initials(n) {
  const p = String(n || '').split(/[\s@._-]+/).filter(Boolean).slice(0, 2);
  return p.map((x) => x[0].toUpperCase()).join('') || '?';
}

function stepIndex(status) {
  if (CLOSED_STATUSES.includes(status)) return 3;
  return Math.max(0, ['Raised', 'Picked', 'In Progress'].indexOf(status));
}

function spanText(hours) {
  const value = Math.max(0, Math.round(hours || 0));
  return value >= 24 ? `${Math.floor(value / 24)}d ${value % 24}h` : `${value}h`;
}

const mins = (m) => dur(m * 60000);
const NO_DUE = { pick: 'n/a', feedback: 'n/a', resolve: 'n/a', minutesToPick: null, minutesToFeedback: null, hoursToResolve: null, overdue: false };

// Pick, Close and KAM feedback for the cards, the table and the drawer. Pick and feedback are 1 office hour each.
function opsCardFacts(issue, due) {
  const pick = due.pick === 'picked_on_time'
    ? { value: 'Met', tone: 'sla-ok' }
    : due.pick === 'picked_late'
      ? { value: 'Picked late', tone: 'sla-bad' }
      : due.pick === 'pick_due'
        ? { value: `${mins(due.minutesToPick)} left`, tone: due.minutesToPick <= 10 ? 'sla-warn' : '' }
        : due.pick === 'pick_overdue'
          ? { value: `${mins(due.minutesToPick)} overdue`, tone: 'sla-bad' }
          : { value: '—', tone: '' };
  const close = due.resolve === 'closed_on_time'
    ? { value: 'Closed on time', tone: 'sla-ok' }
    : due.resolve === 'closed_late'
      ? { value: 'Closed late', tone: 'sla-bad' }
      : due.resolve === 'resolve_due'
        ? { value: `${Math.abs(due.hoursToResolve)}h left`, tone: due.hoursToResolve <= 4 ? 'sla-warn' : '' }
        : due.resolve === 'resolve_overdue'
          ? { value: 'Overdue', tone: 'sla-bad' }
          : { value: '—', tone: '' };
  const feedback = due.feedback === 'feedback_saved' || issue.kam_feedback
    ? { value: 'Saved', tone: 'sla-ok' }
    : !canProvideOpsFeedback(issue)
      ? { value: 'Pick first', tone: '' }
      : due.feedback === 'feedback_overdue'
        ? { value: `${mins(due.minutesToFeedback)} overdue`, tone: 'sla-bad' }
        : due.feedback === 'feedback_due'
          ? { value: `${mins(due.minutesToFeedback)} left`, tone: 'sla-warn' }
          : { value: 'Pending', tone: '' };
  return [
    { label: 'Pick SLA', ...pick },
    { label: 'Close SLA', ...close },
    { label: 'KAM feedback', ...feedback },
  ];
}

function opsCardNext(issue, due, facts) {
  if (CLOSED_STATUSES.includes(issue.issue_status)) {
    return { tone: 'good', label: 'Closed', title: `Issue ${issue.issue_status.toLowerCase()}`, detail: issue.closed_at ? `Closed ${formatDhaka(issue.closed_at)}` : 'No further lifecycle action is required.' };
  }
  if (issue.can_manage && issue.issue_status === 'Raised') {
    return { tone: due.pick === 'pick_overdue' ? 'bad' : 'warn', label: 'Next action', title: 'Pick issue', detail: facts[0].value === '—' ? 'Assign this issue to the Ops queue.' : `Pick SLA · ${facts[0].value}` };
  }
  if (issue.can_manage && issue.issue_status === 'Picked') {
    return { tone: due.resolve === 'resolve_overdue' ? 'bad' : 'warn', label: 'Next action', title: 'Mark In Progress', detail: `Close SLA · ${facts[1].value}` };
  }
  if (issue.can_manage && issue.issue_status === 'In Progress') {
    return { tone: due.resolve === 'resolve_overdue' ? 'bad' : 'warn', label: 'Next action', title: 'Choose resolution', detail: `Close SLA · ${facts[1].value}` };
  }
  if (issue.can_edit && !issue.kam_feedback) {
    return { tone: 'warn', label: 'Next action', title: 'Add KAM feedback', detail: 'Record the outcome or customer update.' };
  }
  return { tone: 'neutral', label: 'In progress', title: issue.kam_feedback ? 'Feedback saved' : 'Waiting for KAM feedback', detail: issue.hub_feedback || 'Open the issue to review the latest lifecycle update.' };
}

function DetailPanel({ issue, now, viewer, onClose, onChange }) {
  const [text, setText] = useState(issue.kam_feedback || '');
  const [quickReply, setQuickReply] = useState('');
  const [validation, setValidation] = useState(issue.validation || '');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [msg, setMsg] = useState(null);
  const [tab, setTab] = useState('overview');
  const feedbackDirty = text.trim() !== (issue.kam_feedback || '').trim();
  const validationDirty = validation !== (issue.validation || '');
  const detailsDirty = feedbackDirty || validationDirty;
  const validationReady = !validationDirty || !!validation;
  const next = NEXT_ACTIONS[issue.issue_status] || [];
  const current = stepIndex(issue.issue_status);
  const due = now ? dueState(issue, now) : NO_DUE;
  const closed = CLOSED_STATUSES.includes(issue.issue_status);
  const isMx = String(issue.channel || '').trim().toUpperCase() === 'MX';
  const raisedBy = issue.routing?.raisedBy || (issue.raised_by ? {
    name: issue.raised_by,
    email: issue.raised_by_email || null,
    label: isMx ? 'MX Team' : 'Reporter',
    role: isMx ? 'MX' : null,
  } : null);
  const assignedTo = issue.routing?.assignedTo || (issue.assigned_to ? {
    name: issue.assigned_to,
    email: issue.assigned_to_email || null,
    role: issue.assigned_to_role || null,
    label: issue.assigned_to_role === 'CM'
      ? (issue.assigned_to_email ? 'CM owner' : 'CM queue')
      : 'KAM owner',
  } : null);

  async function send(body, done, optimistic = null) {
    // State updates are batched, so a ref is needed to stop a double click from
    // sending two guarded writes before the buttons re-render as disabled.
    if (busyRef.current) return;
    if (Object.prototype.hasOwnProperty.call(body, 'validation') || Object.prototype.hasOwnProperty.call(body, 'kam_feedback')) {
      if (!canProvideOpsFeedback(issue)) {
        setMsg({ tone: 'bad', text: PICK_REQUIRED_FEEDBACK_ERROR });
        return;
      }
    }
    busyRef.current = true;
    setBusy(true);
    setMsg(null);
    onChange(issue.issue_id, optimistic?.patch ?? null, { refresh: false, mutation: 'start' });
    try {
      const r = await fetch(`/api/ops-issues/${encodeURIComponent(issue.issue_id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Save failed (${r.status})`);
      const patch = { ...d };
      delete patch.issue_id;
      onChange(issue.issue_id, patch, { refresh: true, mutation: 'end' });
      setMsg({ tone: 'ok', text: done });
    } catch (e) {
      onChange(issue.issue_id, optimistic?.rollback ?? null, { refresh: true, mutation: 'end' });
      setMsg({ tone: 'bad', text: e.message });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function chooseQuickReply(value) {
    setQuickReply(value);
    setText(value);
  }

  // Validation and KAM feedback share one save action. Only changed fields are
  // sent, so a feedback-only edit does not rewrite validation (and vice versa).
  function saveDetails() {
    if (!detailsDirty || !validationReady) return;
    const body = {};
    if (validationDirty) body.validation = validation;
    if (feedbackDirty) body.kam_feedback = text;
    const base = validationDirty && feedbackDirty
      ? 'Validation and KAM feedback saved'
      : validationDirty ? 'Validation saved' : 'Feedback saved';
    // Same rule as the API: a content save on a Picked issue moves it to In Progress.
    const hasContent = (validationDirty && validation.trim() !== '') || (feedbackDirty && text.trim() !== '');
    const willStart = issue.issue_status === 'Picked' && hasContent;
    send(body, willStart ? `${base} · status set to In Progress` : base);
  }

  function runAction(action) {
    const plan = applyAction(issue, action, viewer || '', new Date());
    if (plan.error) {
      setMsg({ tone: 'bad', text: plan.error });
      return;
    }
    const rollback = Object.fromEntries(Object.keys(plan.patch).map((key) => [key, issue[key] ?? null]));
    const statusLabel = { pick: 'Picked', start: 'In Progress', resolve: 'Resolved', not_resolved: 'Not Resolved' }[action] || action;
    send({ action }, `Status set to ${statusLabel}`, { patch: plan.patch, rollback });
  }

  const [pickSla, closeSla] = opsCardFacts(issue, due);

  const nowMs = now ? now.getTime() : Date.now();
  const raisedMs = issue.raised_at ? new Date(issue.raised_at).getTime() : NaN;
  const pickLate = due.pick === 'pick_overdue';
  const closeLate = due.resolve === 'resolve_overdue';

  // Progress: Raised → Picked → In Progress → Resolved / Not Resolved
  const stepMeta = [
    shortDhaka(issue.raised_at),
    issue.picked_at ? shortDhaka(issue.picked_at) : pickLate ? `Late by ${dur(nowMs - new Date(issue.pick_due_at).getTime())}` : issue.pick_due_at ? `Due ${shortDhaka(issue.pick_due_at)}` : '—',
    issue.in_progress_at ? shortDhaka(issue.in_progress_at) : '—',
    issue.closed_at ? shortDhaka(issue.closed_at) : issue.resolve_due_at ? `By ${shortDhaka(issue.resolve_due_at)}` : '—',
  ];
  // A step is done once the status has reached it; the step after it is the one being worked on.
  const steps = STEPS.map((label, index) => {
    let state = index <= current ? 'done' : index === current + 1 ? 'current' : 'upcoming';
    if (state === 'current' && ((index === 1 && pickLate) || (index > 1 && closeLate))) state = 'late';
    if (index === 3 && closed && issue.issue_status !== 'Resolved') state = 'late';
    return { label: index === 3 && closed ? issue.issue_status : label, meta: stepMeta[index], state, icon: ['escalation', 'pick', 'sla', 'resolved'][index] };
  });

  let nextCopy = { tone: 'calm', title: 'No action needed from you yet', detail: 'Waiting for the next lifecycle update.' };
  if (closed) {
    nextCopy = { tone: issue.issue_status === 'Resolved' ? 'good' : 'bad', title: `This issue is closed as ${issue.issue_status}`, detail: `Closed ${issue.closed_at ? shortDhaka(issue.closed_at) : ''}${issue.closed_by ? ` by ${issue.closed_by}` : ''}`.trim() };
  } else if (issue.can_manage && next.length) {
    nextCopy = {
      tone: due.overdue ? 'bad' : 'warn',
      title: next[0].label,
      detail: issue.issue_status === 'Raised'
        ? `Pick SLA ${pickSla.value.toLowerCase()}.`
        : issue.issue_status === 'Picked'
          ? `Close SLA ${closeSla.value.toLowerCase()}.`
          : 'Choose the outcome that reflects the current result.',
    };
  } else if (issue.can_edit && !issue.kam_feedback) {
    nextCopy = { tone: 'warn', title: 'Add KAM feedback', detail: 'Feedback helps close the loop on this issue.' };
  }

  // The banner keeps the lifecycle action. Validation and KAM feedback have
  // their own single combined save button beside the fields.
  const primary = issue.can_manage && next.length
    ? { label: next[0].label, action: next[0].action, disabled: busy }
    : null;

  function jumpToFeedback() {
    setTab('overview');
    window.setTimeout(() => {
      const el = document.getElementById('sec-ops-feedback');
      const box = el?.closest('.td-scroll');
      if (!el || !box) return;
      box.scrollTo({ top: el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 72, behavior: 'smooth' });
      el.classList.add('flash');
      window.setTimeout(() => el.classList.remove('flash'), 1400);
    }, 0);
  }

  const clocks = [
    windowClock('Pick SLA', { start: issue.raised_at, due: issue.pick_due_at, doneAt: issue.picked_at, met: 'Picked on time', late: 'Picked late', now: nowMs, warnWithin: 10 * 60000 }),
    windowClock('Close SLA', { start: issue.raised_at, due: issue.resolve_due_at, doneAt: issue.closed_at, met: 'Closed on time', late: 'Closed late', now: nowMs, warnWithin: 4 * HOUR }),
    issue.kam_feedback
      ? { label: 'KAM feedback', value: 'Saved', meta: issue.validation ? `Validation: ${issue.validation}` : 'Feedback recorded', frac: 1, tone: 'good' }
      : !canProvideOpsFeedback(issue)
        ? { label: 'KAM feedback', value: 'Pick first', meta: 'Opens after the pick', frac: 0, tone: 'idle' }
        : windowClock('KAM feedback', { start: issue.picked_at, due: issue.feedback_due_at, now: nowMs, warnWithin: 10 * 60000 }),
  ];

  const activity = [
    { title: 'Issue raised', meta: `${shortDhaka(issue.raised_at)} · ${raisedBy?.name || 'Ops sheet'}`, state: 'done', icon: 'escalation' },
    issue.picked_at
      ? { title: 'Picked by Ops', meta: `${shortDhaka(issue.picked_at)} · ${issue.picked_by || 'Ops queue'}`, state: 'done', icon: 'pick', tag: due.pick === 'picked_late' ? 'Late' : 'On time' }
      : { title: 'Pick', meta: issue.pick_due_at ? `Target 1 office hour · due ${shortDhaka(issue.pick_due_at)}` : 'Waiting for the Ops pick', state: pickLate ? 'late' : 'due', icon: 'pick' },
    ...(issue.picked_at && !issue.kam_feedback ? [{ title: 'KAM feedback', meta: `Target 1 office hour · due ${shortDhaka(issue.feedback_due_at)}`, state: due.feedback === 'feedback_overdue' ? 'late' : 'due', icon: 'feedback' }] : []),
    issue.in_progress_at
      ? { title: 'Moved to In Progress', meta: shortDhaka(issue.in_progress_at), state: 'done', icon: 'sla' }
      : { title: 'In Progress', meta: closed ? 'Skipped' : 'After the pick', state: closed ? 'hidden' : 'wait', icon: 'sla' },
    ...(issue.validated_at ? [{ title: `Validation: ${issue.validation || 'Updated'}`, meta: `${shortDhaka(issue.validated_at)} · ${issue.validated_by || 'KAM'}`, state: 'done', icon: 'audit' }] : []),
    issue.closed_at
      ? { title: `Closed as ${issue.issue_status}`, meta: `${shortDhaka(issue.closed_at)} · ${issue.closed_by || 'Ops queue'}`, state: issue.issue_status === 'Resolved' ? 'done' : 'late', icon: 'resolved', tag: due.resolve === 'closed_late' ? 'Late' : issue.issue_status }
      : { title: 'Close', meta: issue.resolve_due_at ? `Target 24 h · due ${shortDhaka(issue.resolve_due_at)}` : 'Resolved or Not Resolved', state: closeLate ? 'late' : 'wait', icon: 'resolved' },
  ];

  const statusTone = closed ? (issue.issue_status === 'Resolved' ? 'good' : 'bad') : issue.issue_status === 'Raised' ? 'info' : 'warn';
  const sourceLabel = OPS_SOURCE_TABS.find((t) => t.key === issue.source)?.label;
  const consignment = consignmentView(issue.consignment_id, issue.hub_name);

  return (
    <TrackerDrawerFrame open onClose={onClose} labelledBy="drawer-title">
      <header className="td-head">
        <div className="td-top">
          <CopyId id={issue.issue_id} />
          <span className={`td-status ${statusTone}`}><i aria-hidden="true" />{issue.issue_status || 'No status'}</span>
          <span className={`td-status ${issue.validation === 'Valid' ? 'good' : issue.validation ? 'bad' : 'idle'}`}><i aria-hidden="true" />{issue.validation || 'Validation pending'}</span>
          {(isMx || sourceLabel) && <span className={`td-chan ${isMx ? 'mx' : 'kam'}`}>{isMx ? 'MX' : sourceLabel}</span>}
          <div className="td-top-end"><CloseButton onClose={onClose} /></div>
        </div>

        <div className="td-hero">
          <span className="td-hero-tile"><Tile icon="shield" tone={closed ? (issue.issue_status === 'Resolved' ? 'green' : 'red') : due.overdue ? 'red' : 'violet'} size="lg" /></span>
          <div className="td-hero-copy">
            <h2>{issue.merchant_name || 'Merchant to be confirmed'}</h2>
            <p>{[[issue.issue_category, issue.issue_sub_category].filter(Boolean).join(' · ') || 'Category to be uploaded', [issue.hub_name, issue.zone].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</p>
            <p className="td-hero-meta">{[
              consignment.invalid ? 'Consignment ID needs correction' : consignment.value || 'No consignment',
              raisedBy ? `Raised by ${raisedBy.name}${raisedBy.role === 'MX' ? ' (MX)' : ''}` : null,
            ].filter(Boolean).join(' · ')}</p>
          </div>
          {issue.raised_at && <span className="td-raised">Raised {shortDhaka(issue.raised_at)}<b>{dur(nowMs - raisedMs)} ago</b></span>}
        </div>

        {primary ? (
          <NextBanner {...nextCopy} actionLabel={busy ? 'Saving…' : primary.label} disabled={primary.disabled} onClick={() => runAction(primary.action)} />
        ) : (
          <NextBanner {...nextCopy} actionLabel={issue.can_edit && !issue.kam_feedback && canProvideOpsFeedback(issue) ? 'Add feedback' : undefined} onClick={jumpToFeedback} />
        )}
        <Progress steps={steps} />
      </header>

      <div className="td-clocks" style={{ '--n': clocks.length }}>
        {clocks.map((c) => <Clock key={c.label} {...c} />)}
      </div>

      <div className="td-tabs" role="tablist" aria-label="Issue sections">
        <button type="button" role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>Details</button>
        <button type="button" role="tab" aria-selected={tab === 'activity'} className={tab === 'activity' ? 'on' : ''} onClick={() => setTab('activity')}>Activity <span>{activity.length}</span></button>
      </div>

      <div className="td-body" role="tabpanel">
        {msg && <div className={`box box-${msg.tone}`} role="status">{msg.text}</div>}

        {tab === 'overview' && (
          <div className="td-grid">
            <div className="td-col-main">
              <section className="td-panel td-report">
                <span className="td-report-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 17h3l2-4V7H5v6h3zM14 17h3l2-4V7h-6v6h3z" /></svg></span>
                <div>
                  <h3 className="td-panel-h">HUB feedback · {issue.hub_name || 'HUB'}</h3>
                  <p>{issue.hub_feedback || 'Awaiting HUB feedback.'}</p>
                  {issue.raised_at && <p className="td-muted">Raised {shortDhaka(issue.raised_at)} · {dur(nowMs - raisedMs)} ago</p>}
                </div>
              </section>

              <Panel title="Validation & KAM feedback" id="sec-ops-feedback" className="td-ops-form">
                {issue.can_edit && !canProvideOpsFeedback(issue) && (
                  <div className="td-note"><b>Pick the issue first.</b> Validation, feedback and quick responses are available after the issue is picked.</div>
                )}
                {issue.can_edit ? (
                  <div className="td-form">
                    <label htmlFor="kam-validation">Validation outcome</label>
                    <select id="kam-validation" className="inp" value={validation} onChange={(e) => setValidation(e.target.value)} disabled={busy || !canProvideOpsFeedback(issue)}>
                      <option value="">Not validated</option>
                      {VALIDATIONS.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                    <label htmlFor="kam-feedback-quick-reply">Quick response</label>
                    <select
                      id="kam-feedback-quick-reply"
                      className="inp"
                      value={quickReply}
                      onChange={(e) => chooseQuickReply(e.target.value)}
                      disabled={busy || !canProvideOpsFeedback(issue)}
                    >
                      <option value="">Choose a quick response or write your own</option>
                      {KAM_FEEDBACK_QUICK_REPLIES.map((reply) => <option key={reply} value={reply}>{reply}</option>)}
                    </select>
                    <label htmlFor="kam-feedback">Feedback</label>
                    <textarea
                      id="kam-feedback"
                      className="inp"
                      rows={5}
                      maxLength={KAM_FEEDBACK_MAX}
                      value={text}
                      onChange={(e) => { setText(e.target.value); setQuickReply(''); }}
                      disabled={busy || !canProvideOpsFeedback(issue)}
                      placeholder="Choose a quick response above, or add the outcome, customer update, or next step…"
                    />
                    <div className="td-form-do">
                      <button type="button" className="td-dark-btn sm" onClick={saveDetails} disabled={busy || !canProvideOpsFeedback(issue) || !detailsDirty || !validationReady}>{busy ? 'Saving…' : 'Save validation & feedback'}</button>
                    </div>
                  </div>
                ) : (
                  <dl className="td-readonly">
                    <div><dt>Validation</dt><dd>{issue.validation || '—'}</dd></div>
                    <div><dt>KAM feedback</dt><dd>{issue.kam_feedback || '—'}</dd></div>
                  </dl>
                )}
              </Panel>

              {issue.can_manage && next.length > 1 && (
                <Panel title="Other actions">
                  <div className="td-actions">
                    {next.slice(1).map((action) => (
                      <button key={action.action} type="button" className="td-soft-btn" disabled={busy} onClick={() => runAction(action.action)}>
                        {busy ? 'Saving…' : action.label}
                      </button>
                    ))}
                  </div>
                </Panel>
              )}
            </div>

            <div className="td-col-side">
              <Panel title="Parcel">
                <PropRows rows={[
                  { label: 'Consignment', value: consignment.invalid ? 'Consignment ID needs correction' : consignment.value, icon: 'parcel', mono: !consignment.invalid },
                  { label: 'Merchant', value: issue.merchant_name, icon: 'merchant' },
                  { label: 'Hub', value: issue.hub_name, icon: 'hub' },
                  { label: 'Zone', value: issue.zone, icon: 'zone' },
                  { label: 'Picked', value: issue.picked_at ? shortDhaka(issue.picked_at) : null, icon: 'pick' },
                  { label: 'Closed', value: issue.closed_at ? shortDhaka(issue.closed_at) : null, icon: 'resolved' },
                ]} />
              </Panel>
              <Panel title="People">
                <div className="td-people">
                  {raisedBy && <Person name={raisedBy.name} title={raisedBy.email} tone="violet" role={<>Raised by{raisedBy.label ? ` · ${raisedBy.label}` : ''}</>} />}
                  {assignedTo && <Person name={assignedTo.name} title={assignedTo.email} tone="blue" role={<>Assigned to{assignedTo.label ? ` · ${assignedTo.label}` : ''}</>} />}
                  {issue.picked_by && <Person name={issue.picked_by} tone="slate" role="Picked by" />}
                </div>
                {issue.routing && <p className="td-muted">Raised by is the MX reporter. Assigned to is the KAM or CM owner responsible for the next action.</p>}
              </Panel>
            </div>
          </div>
        )}

        {tab === 'activity' && (
          <Panel title="Lifecycle activity">
            <ol className="td-acts">
              {activity.map((item, index) => <Act key={`${item.title}-${index}`} {...item} />)}
            </ol>
          </Panel>
        )}
      </div>
    </TrackerDrawerFrame>
  );
}

// Search box owns its keystrokes: typing re-renders only this input, and the
// query lifts 250ms after typing stops, so the KPIs and card list stay still.
function KamSearchInput({ onQuery }) {
  const [value, setValue] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onChange = (e) => {
    const v = e.target.value;
    setValue(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onQuery(v), 250);
  };
  return (
    <input
      type="search"
      placeholder="Search ID, consignment or merchant"
      aria-label="Search issues"
      value={value}
      onChange={onChange}
      style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }}
    />
  );
}

export default function KamIssues() {
  // The page of issues, the counts for every tab, and the Raised references, all from the server.
  const [view, setView] = useState(null);
  const [openRow, setOpenRow] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [source, setSource] = useState('all');
  const [sortOrder, setSortOrder] = useState('newest');
  const [cardView, setCardView] = useListLayout('cb-ops-layout'); // 'table' | 'cards' | 'compact' (phones: never table)
  const { range } = useDateRange(); // raised date, Dhaka days; shared with the other tabs
  // Pages shown so far. Each page is OPS_PAGE_SIZE issues. Only one page is ever rendered or sent over the network.
  const [pages, setPages] = useState(1);
  const shownCount = pages * OPS_PAGE_SIZE;
  const [qd, setQd] = useState('');
  const [viewer, setViewer] = useState('');
  const [seen, setSeen] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(null);
  const [cardBusy, setCardBusy] = useState(null);
  const [cardError, setCardError] = useState('');
  const [exporting, setExporting] = useState(false);
  // Bulk actions: the selected issue IDs (only rows a bulk action could apply to), and the last result line.
  const [selected, setSelected] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState(null);
  const loadSeq = useRef(0);
  const mutationRef = useRef(false);
  const cardBusyRef = useRef(false);
  const queryStringRef = useRef('');

  // The countdowns refresh every 30 seconds while the tab is visible. The first value is set after mount, so server and browser render the same.
  useEffect(() => { setNow(new Date()); }, []);
  useVisibleInterval(() => setNow(new Date()), 30000, true, { slowWhenIdle: false }); // local countdowns, no request

  // A change of view starts again at the first page.
  const pickSource = (k) => { setSource(k); setPages(1); };
  const pickFilter = (k) => { setFilter(k); setPages(1); };
  const pickSort = (k) => { setSortOrder(k); setPages(1); };

  const queryString = useMemo(
    () => new URLSearchParams({ source, filter, sort: sortOrder, q: qd, size: String(shownCount), from: range.from, to: range.to }).toString(),
    [source, filter, sortOrder, qd, shownCount, range.from, range.to],
  );
  queryStringRef.current = queryString;

  const load = useCallback(async ({ fresh = false } = {}) => {
    // Do not let a poll overwrite an optimistic lifecycle update while its
    // PATCH is in flight. Completed mutations always request a fresh read.
    if (mutationRef.current) return;
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams(queryStringRef.current);
      if (fresh) params.set('fresh', '1');
      const r = await fetch(`/api/ops-issues?${params.toString()}`, { cache: 'no-store' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Load failed (${r.status})`);
      if (seq !== loadSeq.current) return;
      setView({ issues: d.issues || [], total: d.total || 0, counts: d.counts || {}, raised: d.raised || [] });
      setViewer(d.viewer || '');
      setSeen(readOpsSeen(d.viewer));
    } catch (e) {
      if (seq === loadSeq.current) setError(e.message);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [queryString]);

  useEffect(() => { load(); }, [load]);
  // A new source, filter, sort, search or date range starts a new selection.
  useEffect(() => { setSelected(new Set()); }, [source, filter, sortOrder, qd, range.from, range.to]);
  // Counts, overdue and badges move with time, so the list refreshes every minute while the tab is visible.
  useVisibleInterval(() => { load(); }, 60000);

  // Downloads the current view as CSV: same source, filter, search and sort as the list, up to LIST_PAGE_MAX rows.
  async function doExportCsv() {
    setExporting(true);
    setError('');
    try {
      const p = new URLSearchParams({ source, filter, sort: sortOrder, q: qd, size: String(LIST_PAGE_MAX), from: range.from, to: range.to });
      const r = await fetch(`/api/ops-issues?${p.toString()}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Export failed (${r.status})`);
      const rows = j.issues || [];
      if (!rows.length) throw new Error('Nothing to export in this view.');
      const stamp = new Date().toISOString().slice(0, 10);
      download(`ops-kam-${stamp}.csv`, opsToCsv(rows), 'text/csv');
      if (rows.length < (j.total || 0)) setError(`CSV includes the first ${rows.length} of ${j.total} rows. Narrow the filters to get the rest.`);
    } catch (e) {
      setError(e.message || 'Export failed.');
    } finally {
      setExporting(false);
    }
  }

  // Opening a source tab marks its Raised issues as seen, so that tab's badge clears. The All tab marks nothing.
  useEffect(() => {
    if (!view || !viewer || source === 'all') return;
    const tabRaised = view.raised.filter((r) => r.source === source);
    setSeen(markOpsIssuesSeen(viewer, view.raised, tabRaised));
  }, [view, viewer, source]);

  // Edits update the page and open row immediately. Lifecycle actions do this
  // optimistically, then reload without the server's short-lived list cache.
  function onChange(id, patch, { refresh = true, mutation } = {}) {
    if (mutation === 'start') {
      mutationRef.current = true;
      loadSeq.current += 1;
      setLoading(false);
    }
    if (patch) {
      setView((v) => (v ? { ...v, issues: v.issues.map((i) => (i.issue_id === id ? { ...i, ...patch } : i)) } : v));
      setOpenRow((r) => (r && r.issue_id === id ? { ...r, ...patch } : r));
    }
    if (mutation === 'end') mutationRef.current = false;
    if (refresh) load({ fresh: true });
  }

  const raisedIn = (tab) => (view?.raised || []).filter((r) => tab === 'all' || r.source === tab);
  const unseenIn = (tab) => (seen && view ? unseenCount(raisedIn(tab), seen) : 0);
  const counts = view?.counts?.[source] || { named: 0, toPick: 0, overdue: 0 };
  const allNamed = view?.counts?.all?.named || 0;
  const overdueOf = (i) => isOverdue(i, now);

  async function pickFromCard(issue) {
    if (cardBusyRef.current) return;
    const plan = applyAction(issue, 'pick', viewer || '', new Date());
    if (plan.error) {
      setCardError(plan.error);
      return;
    }
    const rollback = Object.fromEntries(Object.keys(plan.patch).map((key) => [key, issue[key] ?? null]));
    cardBusyRef.current = true;
    setCardBusy(issue.issue_id);
    setCardError('');
    onChange(issue.issue_id, plan.patch, { refresh: false, mutation: 'start' });
    try {
      const r = await fetch(`/api/ops-issues/${encodeURIComponent(issue.issue_id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pick' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Pick failed (${r.status})`);
      const patch = { ...d };
      delete patch.issue_id;
      onChange(issue.issue_id, patch, { refresh: true, mutation: 'end' });
    } catch (e) {
      onChange(issue.issue_id, rollback, { refresh: true, mutation: 'end' });
      setCardError(e.message);
    } finally {
      cardBusyRef.current = false;
      setCardBusy(null);
    }
  }

  // Bulk selection. Only rows a bulk action could apply to get a checkbox, up to OPS_BULK_MAX at a time.
  const pageRows = view?.issues || [];
  const selectableIds = pageRows.filter(bulkSelectable).map((i) => i.issue_id);
  const selectedRows = pageRows.filter((i) => selected.has(i.issue_id));
  const pageAllSelected = selectableIds.length > 0 && selectableIds.slice(0, OPS_BULK_MAX).every((id) => selected.has(id));
  function toggleSel(id) {
    if (!selected.has(id) && selected.size >= OPS_BULK_MAX) {
      setBulkMsg({ tone: 'bad', text: `Select up to ${OPS_BULK_MAX} issues at a time.` });
      return;
    }
    setBulkMsg(null);
    setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  function togglePage() {
    setBulkMsg(null);
    setSelected(pageAllSelected ? new Set() : new Set(selectableIds.slice(0, OPS_BULK_MAX)));
    if (!pageAllSelected && selectableIds.length > OPS_BULK_MAX) setBulkMsg({ tone: 'warn', text: `Selected the first ${OPS_BULK_MAX} issues. Bulk actions work on up to ${OPS_BULK_MAX} at a time.` });
  }

  // Runs one bulk action on the selected issues it applies to. Returns true when the server answered.
  async function runBulk(kind, value) {
    const ids = selectedRows.filter((i) => bulkEligible(i, kind)).map((i) => i.issue_id);
    if (!ids.length || bulkBusy) return false;
    const body = kind === 'pick' || kind === 'resolve' ? { issue_ids: ids, action: kind } : { issue_ids: ids, [kind]: value };
    setBulkBusy(true);
    setBulkMsg(null);
    mutationRef.current = true;
    loadSeq.current += 1;
    setLoading(false);
    try {
      const r = await fetch('/api/ops-issues/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Bulk action failed (${r.status})`);
      const patches = new Map((j.updated || []).map((u) => [u.issue_id, u.patch]));
      setView((v) => (v ? { ...v, issues: v.issues.map((i) => (patches.has(i.issue_id) ? { ...i, ...patches.get(i.issue_id) } : i)) } : v));
      const lines = [`${bulkSummary(kind, j)}.`];
      if (j.skipped?.length) lines.push(`Skipped: ${reasonSummary(j.skipped)}.`);
      if (j.failed?.length) lines.push(`Failed: ${reasonSummary(j.failed)}.`);
      setBulkMsg({ tone: j.failed?.length ? 'bad' : j.skipped?.length ? 'warn' : 'ok', text: lines.join(' ') });
      // The selection stays, so the same issues can go straight on to the next step (Pick -> feedback -> Resolve).
      return true;
    } catch (e) {
      setBulkMsg({ tone: 'bad', text: e.message });
      return false;
    } finally {
      mutationRef.current = false;
      setBulkBusy(false);
      load({ fresh: true });
    }
  }

  // Opening an issue marks it as seen, so it stops counting in the sidebar and tab badges.
  function openIssue(i) {
    setOpenRow(i);
    setOpenId(i.issue_id);
    if (viewer && view) setSeen(markOpsIssuesSeen(viewer, view.raised, [i]));
  }
  const open = openId ? (view?.issues.find((i) => i.issue_id === openId) || (openRow?.issue_id === openId ? openRow : null)) : null;

  // Source tabs, stage strip and view switch (redesign board). Counts come from the list response.
  const SOURCE_LOOK = { all: ['layers', 'blue'], hub: ['hub', 'violet'], ir: ['ir', 'amber'], sort: ['layers', 'green'], tnl: ['truck', 'red'] };
  const pctOf = (n) => (counts.named ? `${((n / counts.named) * 100).toFixed(1)}% of all` : '—');
  const stages = [
    { key: 'raised', label: 'Raised', n: counts.toPick, note: 'Waiting for a KAM', tone: 'red', icon: 'escalation', filter: 'pick' },
    { key: 'picked', label: 'Picked', n: counts.picked, note: 'KAM has it', tone: 'blue', icon: 'pick', filter: 'open' },
    { key: 'progress', label: 'In progress', n: counts.inProgress, note: 'Work under way', tone: 'violet', icon: 'sla', filter: 'open' },
    { key: 'resolved', label: 'Resolved', n: counts.resolved, note: pctOf(counts.resolved || 0), tone: 'green', icon: 'resolved', filter: 'closed' },
    { key: 'not', label: 'Not resolved', n: counts.notResolved, note: pctOf(counts.notResolved || 0), tone: 'slate', icon: 'breach', filter: 'closed' },
  ];
  const filterN = {
    all: counts.named,
    pick: counts.toPick,
    open: counts.picked == null ? null : counts.picked + counts.inProgress,
    closed: counts.resolved == null ? null : counts.resolved + counts.notResolved,
    overdue: counts.overdue,
  };

  return (
    <div id="kam-issues" className="okam">
      <div className="ph trk-head">
        <PageTitle icon="shield" tone="amber" kicker="Ops-KAM · Ops Issues · pick and KAM feedback within 1 office hour (12:00–20:00) · close within 24 h" title="Ops-KAM" sub="Ops Issues named to you. Pick each one, move it through to closed, validate it, and add your feedback." />
        <div className="trk-tools">
          <label className="search kam-search">
            <span aria-hidden="true">⌕</span>
            <KamSearchInput onQuery={(v) => { setQd(v); setPages(1); }} />
          </label>
          <DateRangeFilter />
          <button type="button" className="btn" onClick={() => load()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <button type="button" className="btn" onClick={() => doExportCsv()} disabled={exporting}>
            <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
            {exporting ? 'Preparing…' : 'Download CSV'}
          </button>
        </div>
      </div>

      {error && <div className="card" role="alert">{error}</div>}
      {cardError && <div className="card" role="alert">{cardError}</div>}

      {view && (
        <>
          <div className="ok-src" role="tablist" aria-label="Issue sources">
            {OPS_SOURCE_TABS.map((t) => {
              const n = unseenIn(t.key);
              const on = source === t.key;
              const [icon, tone] = SOURCE_LOOK[t.key] || ['layers', 'blue'];
              return (
                <button key={t.key} type="button" role="tab" aria-selected={on} className={`ok-src-b${on ? ' on' : ''}`} onClick={() => pickSource(t.key)}>
                  <span className={`ok-src-i tone-${tone}`} aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><use href={`#i-${icon}`} /></svg></span>
                  {t.key === 'all' ? 'All sources' : t.label.replace(' Issues', '')}
                  <span className="ok-src-n">{fmtN(view.counts?.[t.key]?.named)}</span>
                  {n > 0 && <span className="tab-badge" aria-label={`${n} new`}>{n > 99 ? '99+' : n} new</span>}
                </button>
              );
            })}
          </div>

          <section className="card ok-stages" aria-label="Where the issues are">
            {stages.map((g, idx) => (
              <div className="ok-stage-w" key={g.key}>
                <button type="button" className={`ok-stage st-${g.tone}${filter === g.filter ? ' on' : ''}`} onClick={() => pickFilter(filter === g.filter ? 'all' : g.filter)} aria-pressed={filter === g.filter}>
                  <Tile icon={g.icon} tone={g.tone} size="md" />
                  <span className="ok-stage-t">
                    <b>{fmtN(g.n)}</b>
                    <span>{g.label}</span>
                    <small>{g.note}</small>
                  </span>
                </button>
                {idx < stages.length - 1 && <svg className="ok-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>}
              </div>
            ))}
          </section>

          <div className="ok-layout">
            <section className="ok-main" aria-label="Ops issues">
              <div className="ok-bar">
                <div className="chips" role="group" aria-label="KAM views">
                  {FILTERS.map((f) => (
                    <button key={f.key} type="button" className={`chip${filter === f.key ? ' on' : ''}${f.key === 'overdue' && filterN.overdue ? ' warn' : ''}`} aria-pressed={filter === f.key} onClick={() => pickFilter(f.key)}>
                      {f.label}{filterN[f.key] != null && <span className="chip-n">{fmtN(filterN[f.key])}</span>}
                    </button>
                  ))}
                </div>
                <div className="ok-bar-r">
                  <IssueCardViewToggle value={cardView} onChange={setCardView} withTable />
                  <label className="ok-sort">
                    Sort
                    <select aria-label="Sort issues" value={sortOrder} onChange={(e) => pickSort(e.target.value)}>
                      {OPS_SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                    </select>
                  </label>
                </div>
              </div>

              {view && view.total === 0 && (
                <div className="card muted">{allNamed === 0 ? 'No Ops Issues are named to you.' : counts.named === 0 ? 'No issues from this source are named to you.' : 'Nothing matches this view.'}</div>
              )}

              {/* Select all: one click ticks every issue on this page that a bulk action can apply to.
                  Pick a filter first (e.g. "To pick") to select just those. */}
              {selectableIds.length > 0 && (
                <div className={`ok-selrow${selectedRows.length ? ' on' : ''}`}>
                  <label className="ok-selall">
                    <input
                      type="checkbox"
                      checked={pageAllSelected}
                      ref={(el) => { if (el) el.indeterminate = selectedRows.length > 0 && !pageAllSelected; }}
                      onChange={togglePage}
                      disabled={bulkBusy}
                    />
                    {pageAllSelected
                      ? `All ${fmtN(selectedRows.length)} selected`
                      : `Select all ${fmtN(Math.min(selectableIds.length, OPS_BULK_MAX))}${selectableIds.length > OPS_BULK_MAX ? ` (first ${OPS_BULK_MAX})` : ''}`}
                  </label>
                  <span className="ok-selrow-note">
                    {selectedRows.length && !pageAllSelected
                      ? `${fmtN(selectedRows.length)} selected`
                      : filter === 'all' ? 'Tip: choose "To pick" or "Picked / in progress" first to select just those.' : 'Selects the issues in this view.'}
                  </span>
                  {selectedRows.length > 0 && (
                    <button type="button" className="btn sm" onClick={() => { setSelected(new Set()); setBulkMsg(null); }} disabled={bulkBusy}>Clear</button>
                  )}
                </div>
              )}

              {cardView === 'table' ? (
                <OpsKamTable
                  rows={(view?.issues || []).map((i) => ({
                    issue: i,
                    facts: opsCardFacts(i, now ? dueState(i, now) : NO_DUE),
                    late: overdueOf(i),
                    consignment: consignmentView(i.consignment_id, i.hub_name),
                  }))}
                  onOpen={openIssue}
                  statusPill={STATUS_PILL}
                  cardBusy={cardBusy}
                  onPick={pickFromCard}
                  selected={selected}
                  onToggle={toggleSel}
                  canSelect={bulkSelectable}
                  allSelected={pageAllSelected}
                  someSelected={selectedRows.length > 0 && !pageAllSelected}
                  onTogglePage={togglePage}
                />
              ) : (
              <div className="icard-list">
                {(view?.issues || []).map((i) => {
                  const due = now ? dueState(i, now) : NO_DUE;
                  const facts = opsCardFacts(i, due);
                  const next = opsCardNext(i, due, facts);
                  const closed = CLOSED_STATUSES.includes(i.issue_status);
                  const urgency = overdueOf(i)
                    ? { label: 'Overdue', tone: 'bad' }
                    : closed
                      ? { label: 'Closed', tone: 'good' }
                      : next.tone === 'bad'
                        ? { label: 'Needs attention', tone: 'bad' }
                        : next.tone === 'warn'
                          ? { label: 'Action needed', tone: 'warn' }
                          : { label: 'On track', tone: 'neutral' };
                  const consignment = consignmentView(i.consignment_id, i.hub_name);
                  return (
                    <IssueCard
                      key={i.issue_id}
                      issueId={i.issue_id}
                      title={<>{i.merchant_name || '—'}{i.merchant_name && <CopyButton text={i.merchant_name} label="Copy merchant name" />}</>}
                      subtitle={consignment.invalid
                        ? <span style={{ color: '#b45309', fontWeight: 600 }}>Consignment ID needs correction</span>
                        : consignment.value
                          ? <><span className="mono">{consignment.value}</span><CopyButton text={consignment.value} label="Copy consignment ID" /></>
                          : 'No consignment'}
                      meta={<>{i.issue_category || 'Category to be uploaded'}{i.issue_sub_category ? ` · ${i.issue_sub_category}` : ''} · {i.hub_name || 'Hub not set'} · {i.zone || '—'}</>}
                      status={{ label: i.issue_status || 'No status', tone: STATUS_PILL[i.issue_status] || 'p-res' }}
                      tags={[
                        { label: i.validation || 'Validation pending', className: `pill ${VALIDATION_PILL[i.validation] || 'p-res'}` },
                        ...(i.kam_feedback ? [{ label: 'Feedback added', className: 'pill p-ok' }] : i.can_edit ? [{ label: 'Feedback needed', className: 'pill p-urg' }] : []),
                        ...(i.can_manage && !CLOSED_STATUSES.includes(i.issue_status) ? [{ label: i.issue_status === 'Raised' ? 'Pick available' : 'Lifecycle action available', className: 'pill p-wait' }] : []),
                      ]}
                      urgency={urgency}
                      nextAction={next}
                      facts={facts}
                      latestUpdate={i.hub_feedback || null}
                      routing={i.routing}
                      owner={i.routing ? undefined : { initials: initials(i.assigned_to || i.kam_name), label: 'Assigned to', name: i.assigned_to || i.kam_name || '—' }}
                      ageLabel={i.raised_at ? spanText(hoursSince(i.raised_at)) : ''}
                      compact={cardView === 'compact'}
                      onOpen={() => openIssue(i)}
                      leading={bulkSelectable(i) ? <input type="checkbox" aria-label={`Select ${i.issue_id}`} checked={selected.has(i.issue_id)} onChange={() => toggleSel(i.issue_id)} disabled={bulkBusy} /> : null}
                      cardAction={i.can_manage && i.issue_status === 'Raised' ? (
                        <button
                          type="button"
                          className="btn primary icard-open"
                          disabled={cardBusy === i.issue_id}
                          onClick={() => pickFromCard(i)}
                        >
                          {cardBusy === i.issue_id ? 'Picking…' : 'Pick issue'}
                        </button>
                      ) : null}
                    />
                  );
                })}
              </div>
              )}
              {view && view.total > view.issues.length && (
                <div className="card muted ok-more">
                  <span>Showing {view.issues.length.toLocaleString()} of {view.total.toLocaleString()}</span>
                  <button type="button" className="btn" onClick={() => setPages((p) => p + 1)}>Show {Math.min(OPS_PAGE_SIZE, view.total - view.issues.length).toLocaleString()} more</button>
                </div>
              )}
              <OpsKamBulkBar
                selectedRows={selectedRows}
                selectedCount={selectedRows.length}
                busy={bulkBusy}
                msg={bulkMsg}
                selectableCount={Math.min(selectableIds.length, OPS_BULK_MAX)}
                onSelectAll={pageAllSelected ? null : togglePage}
                onRun={runBulk}
                onClear={() => { setSelected(new Set()); setBulkMsg(null); }}
              />
            </section>

            <aside className="ok-aside" aria-label="Ops-KAM insights">
              <KamInsights source={source} />
            </aside>
          </div>
        </>
      )}

      {open && <ErrorBoundary><DetailPanel key={open.issue_id} issue={open} now={now} viewer={viewer} onClose={() => setOpenId(null)} onChange={onChange} /></ErrorBoundary>}
    </div>
  );
}

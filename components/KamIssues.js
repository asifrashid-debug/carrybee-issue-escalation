'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CopyButton from './CopyButton';
import IssueCard from './IssueCard';
import IssueCardViewToggle, { useIssueCardView } from './IssueCardViewToggle';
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

// KAM Feedback tab. Lists only the Ops Issues named to the signed-in KAM (see lib/opsIssues.mjs).
// Uses the tracker's classes (ph, kpis, chips, qi cards, drawer), so it looks like the rest of the app.
// Lifecycle: Raised (automatic) -> Picked -> In Progress -> Resolved or Not Resolved.
// Pick within 30 minutes of Raised. Close (Resolved or Not Resolved) within 24 hours of Raised. Late is flagged, not blocked.
// Validation (Valid, Invalid, Duplicate, No proper info) and KAM Feedback (free text, with quick replies) can be set by the named KAM.

const STATUS_PILL = { Raised: 'p-urg', Picked: 'p-wait', 'In Progress': 'p-wait', Resolved: 'p-ok', 'Not Resolved': 'p-crit' };
const VALIDATION_PILL = { Valid: 'p-ok', Invalid: 'p-urg', Duplicate: 'p-crit', 'No proper info': 'p-crit' };
const NEXT_ACTIONS = {
  Raised: [{ action: 'pick', label: 'Pick issue' }],
  Picked: [{ action: 'start', label: 'Mark In Progress' }],
  'In Progress': [{ action: 'resolve', label: 'Mark Resolved' }, { action: 'not_resolved', label: 'Mark Not Resolved' }],
};
const STEPS = ['Raised', 'Picked', 'In Progress', 'Closed'];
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

function feedbackLine(i) {
  if (i.kam_feedback) return { cls: 'sla-ok', text: 'KAM feedback saved' };
  if (!canProvideOpsFeedback(i)) return { cls: 'muted small', text: 'Pick the issue before adding feedback' };
  if (i.can_edit) return { cls: 'sla-bad', text: 'KAM feedback needed' };
  return { cls: 'muted small', text: 'No KAM feedback yet' };
}

// The deadline lines for an issue, from the due state at time now.
function dueLines(i, now) {
  if (!now) return [];
  const d = dueState(i, now);
  const out = [];
  if (d.pick === 'pick_due') out.push({ cls: 'muted small', text: `Pick by ${formatDhaka(i.pick_due_at)} · ${d.minutesToPick} min left` });
  if (d.pick === 'pick_overdue') out.push({ cls: 'sla-bad', text: `Pick overdue by ${-d.minutesToPick} min (was due ${formatDhaka(i.pick_due_at)})` });
  if (d.pick === 'picked_on_time') out.push({ cls: 'sla-ok', text: 'Picked on time' });
  if (d.pick === 'picked_late') out.push({ cls: 'sla-bad', text: 'Picked late' });
  if (d.resolve === 'resolve_due') out.push({ cls: 'muted small', text: `Close by ${formatDhaka(i.resolve_due_at)} · ${Math.abs(d.hoursToResolve)} h left` });
  if (d.resolve === 'resolve_overdue') out.push({ cls: 'sla-bad', text: `Close overdue (was due ${formatDhaka(i.resolve_due_at)})` });
  if (d.resolve === 'closed_on_time') out.push({ cls: 'sla-ok', text: 'Closed on time' });
  if (d.resolve === 'closed_late') out.push({ cls: 'sla-bad', text: 'Closed late' });
  return out;
}

function stepIndex(status) {
  if (CLOSED_STATUSES.includes(status)) return 3;
  return Math.max(0, ['Raised', 'Picked', 'In Progress'].indexOf(status));
}

function spanText(hours) {
  const value = Math.max(0, Math.round(hours || 0));
  return value >= 24 ? `${Math.floor(value / 24)}d ${value % 24}h` : `${value}h`;
}

function opsCardFacts(issue, due) {
  const pick = due.pick === 'picked_on_time'
    ? { value: 'Met', tone: 'sla-ok' }
    : due.pick === 'picked_late'
      ? { value: 'Picked late', tone: 'sla-bad' }
      : due.pick === 'pick_due'
        ? { value: `${due.minutesToPick} min left`, tone: due.minutesToPick <= 10 ? 'sla-warn' : '' }
        : due.pick === 'pick_overdue'
          ? { value: `${Math.abs(due.minutesToPick)} min overdue`, tone: 'sla-bad' }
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
  const feedback = issue.kam_feedback
    ? { value: 'Saved', tone: 'sla-ok' }
    : !canProvideOpsFeedback(issue)
      ? { value: 'Pick first', tone: '' }
      : issue.can_edit
        ? { value: 'Needed', tone: 'sla-warn' }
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
  const due = now ? dueState(issue, now) : { pick: 'n/a', resolve: 'n/a', minutesToPick: null, hoursToResolve: null, overdue: false };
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

  const pickSla = due.pick === 'picked_on_time'
    ? { value: 'Met', tone: 'good' }
    : due.pick === 'picked_late'
      ? { value: 'Picked late', tone: 'bad' }
      : due.pick === 'pick_due'
        ? { value: `${due.minutesToPick} min left`, tone: due.minutesToPick <= 10 ? 'warn' : '' }
        : due.pick === 'pick_overdue'
          ? { value: `${Math.abs(due.minutesToPick)} min overdue`, tone: 'bad' }
          : { value: '—', tone: '' };

  const closeSla = due.resolve === 'closed_on_time'
    ? { value: 'Closed on time', tone: 'good' }
    : due.resolve === 'closed_late'
      ? { value: 'Closed late', tone: 'bad' }
      : due.resolve === 'resolve_due'
        ? { value: `${Math.abs(due.hoursToResolve)} h left`, tone: due.hoursToResolve <= 4 ? 'warn' : '' }
        : due.resolve === 'resolve_overdue'
          ? { value: 'Overdue', tone: 'bad' }
          : { value: '—', tone: '' };

  const feedbackSla = issue.kam_feedback
    ? { value: 'Saved', tone: 'good' }
    : !canProvideOpsFeedback(issue)
      ? { value: 'Pick first', tone: '' }
      : issue.can_edit
        ? { value: 'Needed', tone: 'warn' }
        : { value: 'Pending', tone: '' };

  const steps = STEPS.map((label, index) => ({
    label: index === 3 && closed ? issue.issue_status : label,
    state: index < current ? 'done' : index === current ? 'current' : 'upcoming',
  }));

  let nextCopy = { tone: 'calm', title: 'No action needed from you yet', detail: 'Waiting for the next lifecycle update.' };
  if (closed) {
    nextCopy = { tone: 'calm', title: 'This issue is closed', detail: `Closed ${issue.closed_at ? formatDhaka(issue.closed_at) : ''}`.trim() };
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

  // The footer keeps the lifecycle action. Validation and KAM feedback have
  // their own single combined save button beside the fields.
  const primary = issue.can_manage && next.length
    ? { label: next[0].label, action: next[0].action, disabled: busy }
    : null;

  const activity = [
    { title: 'Issue raised', meta: raisedBy?.name || 'Ops sheet', time: issue.raised_at ? formatDhaka(issue.raised_at) : '', tone: 'done' },
    ...(issue.picked_at ? [{ title: 'Picked by Ops', meta: issue.picked_by || 'Ops queue', time: formatDhaka(issue.picked_at), tone: due.pick === 'picked_late' ? 'bad' : 'good' }] : []),
    ...(issue.in_progress_at ? [{ title: 'Moved to In Progress', meta: 'Lifecycle updated', time: formatDhaka(issue.in_progress_at), tone: 'done' }] : []),
    ...(issue.validated_at ? [{ title: `Validation: ${issue.validation || 'Updated'}`, meta: issue.validated_by || 'KAM', time: formatDhaka(issue.validated_at), tone: 'good' }] : []),
    ...(issue.closed_at ? [{ title: `Closed as ${issue.issue_status}`, meta: issue.closed_by || 'Ops queue', time: formatDhaka(issue.closed_at), tone: due.resolve === 'closed_late' ? 'bad' : 'good' }] : []),
  ];

  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'activity', label: 'Activity', count: activity.length },
  ];

  return (
    <DrawerFrame open onClose={onClose} labelledBy="drawer-title">
      <div className="id-drawer-head">
        <DrawerTopBar issueId={issue.issue_id} onClose={onClose}>
          <StatusPill tone="neutral">{issue.zone} · {issue.hub_name || '—'}</StatusPill>
          <StatusPill tone={closed ? 'good' : issue.issue_status === 'Raised' ? 'bad' : 'warn'}>{issue.issue_status || 'No status'}</StatusPill>
          <StatusPill tone={issue.validation === 'Valid' ? 'good' : issue.validation ? 'bad' : 'neutral'}>{issue.validation || 'Validation pending'}</StatusPill>
        </DrawerTopBar>
        <DrawerHero
          title={issue.merchant_name || 'Merchant to be confirmed'}
          subtitle={[issue.issue_category, issue.issue_sub_category].filter(Boolean).join(' · ') || 'Category to be uploaded'}
          meta={[
            issue.consignment_id || 'No consignment',
            issue.hub_name || 'No hub',
            raisedBy ? `Raised by ${raisedBy.name}${raisedBy.role === 'MX' ? ' (MX)' : ''}` : null,
          ].filter(Boolean).join(' · ')}
        >
          <DrawerStepper steps={steps} />
          <SlaStrip items={[
            { label: 'Pick SLA', ...pickSla },
            { label: 'Close SLA', ...closeSla },
            { label: 'KAM feedback', ...feedbackSla },
          ]} />
          <NextAction {...nextCopy} helperLabel={primary ? undefined : 'Live status'} />
        </DrawerHero>
        <DrawerTabs tabs={tabs} active={tab} onChange={setTab} aside="Live data" />
      </div>

      <DrawerContent tabKey={tab}>
        {msg && <div className={`box box-${msg.tone}`} role="status">{msg.text}</div>}

        {tab === 'overview' && (
          <div className="id-layout">
            <div className="id-main-col">
              <section className="id-section">
                <SectionTitle>Issue summary</SectionTitle>
                <div className="id-section-body">
                  <strong>{issue.issue_category || 'Category to be uploaded'}</strong>
                  {issue.issue_sub_category ? ` · ${issue.issue_sub_category}` : ''}
                  {'\n'}Consignment {issue.consignment_id || '—'} · {issue.hub_name || 'Hub not set'}
                </div>
              </section>

              <section className="id-section">
                <SectionTitle>HUB feedback</SectionTitle>
                <div className="id-quote">
                  <div className="id-quote-head"><strong>{issue.hub_name || 'HUB'}</strong><time>{issue.raised_at ? formatDhaka(issue.raised_at) : ''}</time></div>
                  {issue.hub_feedback || 'Awaiting HUB feedback.'}
                </div>
              </section>

              <section className="id-section">
                <SectionTitle>Validation</SectionTitle>
                {issue.can_edit && !canProvideOpsFeedback(issue) && (
                  <div className="id-inline-note"><b>Pick the issue first.</b> Validation can be submitted after the issue is picked.</div>
                )}
                {issue.can_edit ? (
                  <div className="id-form-card">
                    <div className="id-field">
                      <label htmlFor="kam-validation">Validation outcome</label>
                      <select id="kam-validation" className="inp" value={validation} onChange={(e) => setValidation(e.target.value)} disabled={busy || !canProvideOpsFeedback(issue)}>
                        <option value="">Not validated</option>
                        {VALIDATIONS.map((v) => <option key={v} value={v}>{v}</option>)}
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="id-section-body">{issue.validation || '—'}</div>
                )}
              </section>

              <section className="id-section">
                <SectionTitle>KAM feedback</SectionTitle>
                {issue.can_edit && !canProvideOpsFeedback(issue) && (
                  <div className="id-inline-note"><b>Pick the issue first.</b> Feedback and quick responses are available after the issue is picked.</div>
                )}
                {issue.can_edit ? (
                  <div className="id-form-card">
                    <div className="id-field">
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
                    </div>
                    <div className="id-field">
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
                    </div>
                    <div className="id-form-actions">
                      <button type="button" className="id-btn id-btn-bee" onClick={saveDetails} disabled={busy || !canProvideOpsFeedback(issue) || !detailsDirty || !validationReady}>{busy ? 'Saving…' : 'Save validation & feedback'}</button>
                    </div>
                  </div>
                ) : (
                  <div className="id-section-body">{issue.kam_feedback || '—'}</div>
                )}
              </section>

              {issue.can_manage && next.length > 1 && (
                <section className="id-section">
                  <SectionTitle>Other actions</SectionTitle>
                  <div className="id-form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                    {next.slice(1).map((action) => (
                      <button key={action.action} type="button" className="id-btn" disabled={busy} onClick={() => runAction(action.action)}>
                        {busy ? 'Saving…' : action.label}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <aside className="id-side-col">
              <InfoCard title="Case details">
                <DetailRows rows={[
                  { label: 'Consignment', value: issue.consignment_id },
                  { label: 'Hub', value: issue.hub_name },
                  { label: 'Zone', value: issue.zone },
                  { label: 'Raised', value: issue.raised_at ? formatDhaka(issue.raised_at) : null },
                  { label: 'Picked', value: issue.picked_at ? formatDhaka(issue.picked_at) : null },
                  { label: 'Closed', value: issue.closed_at ? formatDhaka(issue.closed_at) : null },
                ]} />
              </InfoCard>

              <InfoCard title="SLA health">
                <DetailRows rows={[
                  { label: 'Pick', value: pickSla.value, tone: pickSla.tone },
                  { label: 'Close', value: closeSla.value, tone: closeSla.tone },
                  { label: 'Feedback', value: feedbackSla.value, tone: feedbackSla.tone },
                ]} />
              </InfoCard>

              <InfoCard title="People">
                <div className="id-people">
                  {raisedBy && <div className="id-person"><Avatar name={raisedBy.name} /><span><strong title={raisedBy.email || undefined}>{raisedBy.name}</strong><small>Raised by{raisedBy.label ? ` · ${raisedBy.label}` : ''}</small></span></div>}
                  {assignedTo && <div className="id-person"><Avatar name={assignedTo.name} tone="neutral" /><span><strong title={assignedTo.email || undefined}>{assignedTo.name}</strong><small>Assigned to{assignedTo.label ? ` · ${assignedTo.label}` : ''}</small></span></div>}
                  {issue.picked_by && <div className="id-person"><Avatar name={issue.picked_by} tone="neutral" /><span><strong>{issue.picked_by}</strong><small>Picked by</small></span></div>}
                </div>
                {issue.routing && <div className="people-note">Raised by is the MX reporter. Assigned to is the KAM or CM owner responsible for the next action.</div>}
              </InfoCard>
            </aside>
          </div>
        )}

        {tab === 'activity' && (
          <div>
            <SectionTitle>Lifecycle activity</SectionTitle>
            <ul className="id-activity-list">
              {activity.map((item, index) => <ActivityItem key={`${item.title}-${index}`} {...item} />)}
            </ul>
          </div>
        )}
      </DrawerContent>

      <DrawerFooter note={<><span>All changes are recorded in the audit log.</span><span>Last synced just now</span></>}>
        <button type="button" className="id-btn" onClick={() => setTab('activity')}>View activity</button>
        {primary ? (
          <button
            type="button"
            className="id-btn id-btn-primary"
            disabled={primary.disabled}
            onClick={() => runAction(primary.action)}
          >
            {busy ? 'Saving…' : primary.label}
          </button>
        ) : (
          <button type="button" className="id-btn id-btn-primary" onClick={onClose} disabled={busy}>{busy ? 'Saving…' : 'Close'}</button>
        )}
      </DrawerFooter>
    </DrawerFrame>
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
  const [cardView, setCardView] = useIssueCardView();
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
    () => new URLSearchParams({ source, filter, sort: sortOrder, q: qd, size: String(shownCount) }).toString(),
    [source, filter, sortOrder, qd, shownCount],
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
  // Counts, overdue and badges move with time, so the list refreshes every minute while the tab is visible.
  useVisibleInterval(() => { load(); }, 60000);

  // Downloads the current view as CSV: same source, filter, search and sort as the list, up to LIST_PAGE_MAX rows.
  async function doExportCsv() {
    setExporting(true);
    setError('');
    try {
      const p = new URLSearchParams({ source, filter, sort: sortOrder, q: qd, size: String(LIST_PAGE_MAX) });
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

  function openIssue(i) { setOpenRow(i); setOpenId(i.issue_id); }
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
        <PageTitle icon="shield" tone="amber" kicker="Ops-KAM · Ops Issues · pick within 30 min · close within 24 h" title="Ops-KAM" sub="Ops Issues named to you. Pick each one, move it through to closed, validate it, and add your feedback." />
        <div className="trk-tools">
          <label className="search kam-search">
            <span aria-hidden="true">⌕</span>
            <KamSearchInput onQuery={(v) => { setQd(v); setPages(1); }} />
          </label>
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
                  <IssueCardViewToggle value={cardView} onChange={setCardView} />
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

              <div className="icard-list">
                {(view?.issues || []).map((i) => {
                  const due = now ? dueState(i, now) : { pick: 'n/a', resolve: 'n/a', minutesToPick: null, hoursToResolve: null, overdue: false };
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
              {view && view.total > view.issues.length && (
                <div className="card muted ok-more">
                  <span>Showing {view.issues.length.toLocaleString()} of {view.total.toLocaleString()}</span>
                  <button type="button" className="btn" onClick={() => setPages((p) => p + 1)}>Show {Math.min(OPS_PAGE_SIZE, view.total - view.issues.length).toLocaleString()} more</button>
                </div>
              )}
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

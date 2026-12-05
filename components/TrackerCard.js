'use client';
import CopyButton from './CopyButton';
import HiveStatus from './HiveStatus';
import IssueCard from './IssueCard';
import { hoursSince } from '../lib/time';
import { escalatedLabel } from '../lib/escalateTo.mjs';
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
import { consignmentView } from '../lib/reescalationIdentity.mjs';

const BRAND = { flare: '#FF5470', azure: '#37A9FF' };

// IR, Central Sort and TNL use the same operational card as KAM-ops and Ops-KAM.
// extraLines and footer preserve route-specific details and attachment links.
export default function TrackerCard({ e, onOpen, onKamFeedbackChanged, extraLines = [], footer = null, compact = false }) {
  const s = sla(e);
  const age = hoursSince(e.submitted_at) || 0;
  const resDays = e.resolution_days || 3;
  const pct = Math.min(100, Math.max(4, (age / (resDays * 24)) * 100));
  const pl = pickLine(e);
  const fb = fbText(e);
  const ops = opsResponseSla(e);
  const status = cardStatus(e, s);
  const col = status.tone === 'p-breach' ? BRAND.flare : status.tone === 'p-wait' ? BRAND.azure : '#00C98D';
  const feedbackTagInfo = feedbackTag(e);
  const breachTags = slaBreachTags(e, status);
  const next = trackerCardNext(e, s, pl, fb);
  const hubValue = ops.breached ? 'Overdue' : ops.responded ? 'Responded' : age > 2 ? 'Overdue' : 'Awaiting';
  const consignment = consignmentView(e.consignment_id, e.concern_hub);
  const feedbackValue = e.kam_feedback_status || (e.feedback_phase === 'pending' ? 'Due' : e.feedback_phase === 'justification_due' ? 'Justification due' : 'Pending');
  const urgency = status.tone === 'p-breach'
    ? { label: status.label, tone: 'bad' }
    : next.tone === 'bad'
      ? { label: 'Needs attention', tone: 'bad' }
      : status.tone === 'p-wait' || next.tone === 'warn'
        ? { label: 'Action due', tone: 'warn' }
        : status.kind === 'resolved'
          ? { label: 'Resolved', tone: 'good' }
          : { label: 'On track', tone: 'neutral' };

  return (
    <IssueCard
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
        ...(e.ops_status === 'Completed' ? [{ label: 'Completed by Ops', className: 'pill p-res' }] : []),
        ...(e.channel ? [{ label: e.channel }] : []),
        ...(e.escalated_to ? [{ label: `Escalated to ${escalatedLabel(e.escalated_to)}`, className: 'pill p-wait' }] : []),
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
      extraLines={extraLines}
      footer={footer}
      owner={{ initials: initials(e.email), label: 'Raised by', name: e.email || '—' }}
      ageLabel={spanText(age)}
      progress={{ pct, color: col }}
      compact={compact}
      onOpen={onOpen}
      kamFeedbackAction
      onKamFeedbackChanged={onKamFeedbackChanged}
      tools={<HiveStatus consignmentId={consignment.value} />}
    />
  );
}

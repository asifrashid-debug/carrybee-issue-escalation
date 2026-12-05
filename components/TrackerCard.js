'use client';
import CopyButton from './CopyButton';
import HiveStatus from './HiveStatus';
import IssueCard from './IssueCard';
import { hoursSince } from '../lib/time';
import { escalatedLabel } from '../lib/escalateTo.mjs';
import { PRI_PILL, initials, spanText, sla, pickLine, fbText, hubText } from '../lib/trackerCard.mjs';
import { consignmentView } from '../lib/reescalationIdentity.mjs';

const BRAND = { flare: '#FF5470', azure: '#37A9FF' };

// IR, Central Sort and TNL use the same operational card as KAM-ops and Ops-KAM.
// extraLines and footer preserve route-specific details and attachment links.
export default function TrackerCard({ e, onOpen, extraLines = [], footer = null, compact = false }) {
  const s = sla(e);
  const age = hoursSince(e.submitted_at) || 0;
  const resDays = e.resolution_days || 3;
  const pct = Math.min(100, Math.max(4, (age / (resDays * 24)) * 100));
  const col = s.state === 'br' ? BRAND.flare : s.state === 'risk' ? BRAND.azure : '#00C98D';
  const stCls = s.text === 'Resolved' ? 'p-res' : s.state === 'br' ? 'p-breach' : s.state === 'risk' ? 'p-wait' : 'p-ok';
  const pl = pickLine(e);
  const fb = fbText(e);
  const hubValue = e.issue_response_datetime ? 'Responded' : age > 2 ? 'Overdue' : 'Awaiting';
  const consignment = consignmentView(e.consignment_id, e.concern_hub);
  const feedbackValue = e.kam_feedback_status || (e.feedback_phase === 'pending' ? 'Due' : e.feedback_phase === 'justification_due' ? 'Justification due' : 'Pending');
  const urgency = s.state === 'br'
    ? { label: 'SLA breached', tone: 'bad' }
    : pl?.cls === 'sla-bad' || fb.cls === 'sla-bad'
      ? { label: 'Needs attention', tone: 'bad' }
      : s.state === 'risk' || pl?.cls === 'sla-warn' || fb.cls === 'sla-warn'
        ? { label: 'Action due', tone: 'warn' }
        : s.text === 'Resolved'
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
      status={{ label: s.state === 'br' ? 'SLA breach' : s.state === 'risk' ? 'Due soon' : s.text === 'Resolved' ? 'Resolved' : 'On track', tone: stCls }}
      tags={[
        ...(e.kam_feedback_status === 'Resolved' ? [{ label: 'Closed from KAM', className: 'pill p-res' }] : []),
        ...(e.ops_status === 'Completed' ? [{ label: 'Completed by Ops', className: 'pill p-res' }] : []),
        ...(e.channel ? [{ label: e.channel }] : []),
        ...(e.escalated_to ? [{ label: `Escalated to ${escalatedLabel(e.escalated_to)}`, className: 'pill p-wait' }] : []),
      ]}
      urgency={urgency}
      nextAction={{ label: 'SLA / follow-up', title: s.text, detail: [pl?.text, fb.text].filter(Boolean).join(' · '), tone: s.state === 'br' ? 'bad' : s.state === 'risk' ? 'warn' : 'neutral' }}
      facts={[
        { label: 'Hub response', value: hubValue, tone: hubValue === 'Overdue' ? 'sla-bad' : hubValue === 'Responded' ? 'sla-ok' : '' },
        { label: 'KAM feedback', value: feedbackValue, tone: e.feedback_phase === 'justification_due' || e.feedback_phase === 'escalated' ? 'sla-bad' : e.feedback_phase === 'pending' ? 'sla-warn' : e.kam_feedback_status ? 'sla-ok' : '' },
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
      tools={<HiveStatus consignmentId={consignment.value} />}
    />
  );
}

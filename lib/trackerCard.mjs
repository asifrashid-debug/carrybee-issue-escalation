// Pure helpers for the tracker issue card. Shared by the main tracker (app/page.js)
// and the KAM-OPS team tabs (IR Issues, Central Sort, TNL), so every list shows
// the same operational state. No React, no network. Inputs are escalation rows
// from GET /api/escalations.
import { businessPickAt } from './analyticsRules.js';
import { isResolutionComplete } from './categorySla.js';
import { escalatedLabel } from './escalateTo.mjs';
import { formatDhaka } from './time.js';

const fmt = (v) => Number(v).toLocaleString('en-US');
const HOUR = 3600e3;

export const PRI_PILL = { P1: 'p-urg', P2: 'p-crit', P3: 'p-reg', P4: 'p-res' };
export const SLA_OPS_LABEL = 'SLA Breached (ops)';
export const SLA_KAM_LABEL = 'SLA Breached (KAM)';

// The hub's response layers. Layer 1 is due first; if no layer responds, the
// active response window moves to Layer 2 and then Layer 3.
export const RESPONSE_LAYER_SLA = [
  { key: 'layer1_response', short: 'Layer 1', hours: 2 },
  { key: 'layer2_response', short: 'Layer 2', hours: 4 },
  { key: 'layer3_response', short: 'Layer 3', hours: 6 },
];

const text = (value) => String(value ?? '').trim();
const ts = (value) => {
  if (value == null || value === '') return null;
  const n = new Date(value).getTime();
  return Number.isFinite(n) ? n : null;
};

// Owner avatar: initials only, never the full name.
export function initials(n) {
  const p = String(n || '').split(/[\s@._-]+/).filter(Boolean).slice(0, 2);
  return p.map((x) => x[0].toUpperCase()).join('') || '?';
}

// Hours as "3d 2h" for longer spans, "5h" for short ones.
export function spanText(h) {
  const x = Math.max(0, Math.round(h));
  return x >= 24 ? `${Math.floor(x / 24)}d ${x % 24}h` : `${x}h`;
}

// Current Ops response SLA. A layer is overdue when it is blank, every earlier
// layer is blank too, and its 2h/4h/6h window has passed. This mirrors the
// drawer: once Layer 1 responds, Layers 2/3 are no longer separate overdue
// requirements; if Layer 2 responds while Layer 1 is blank, Layer 1 stays late.
// Older rows with only the mirrored first-response timestamp count as answered.
export function opsResponseSla(e, now = new Date()) {
  const raised = ts(e?.submitted_at);
  if (raised == null) return { breached: false, responded: false, layer: null, dueAt: null };
  const age = (now.getTime() - raised) / HOUR;
  const filled = RESPONSE_LAYER_SLA.map((layer) => text(e?.[layer.key]));
  const anyLayerText = filled.some(Boolean);
  const responded = anyLayerText || ts(e?.issue_response_datetime) != null;
  if (isResolutionComplete(e)) return { breached: false, responded, complete: true, layer: null, dueAt: null };
  if (!anyLayerText && ts(e?.issue_response_datetime) != null) {
    return { breached: false, responded: true, layer: null, dueAt: null };
  }

  const late = RESPONSE_LAYER_SLA.map((layer, index) => {
    const earlierBlank = filled.slice(0, index).every((value) => !value);
    return !filled[index] && earlierBlank && age > layer.hours ? layer : null;
  }).filter(Boolean);
  const current = age > 6 ? RESPONSE_LAYER_SLA[2] : age > 4 ? RESPONSE_LAYER_SLA[1] : RESPONSE_LAYER_SLA[0];
  const dueAt = new Date(raised + current.hours * HOUR).toISOString();
  if (!late.length) {
    return { breached: false, responded, layer: current.short, hours: current.hours, dueAt };
  }
  const firstLate = late[0];
  const overdueH = age - firstLate.hours;
  return {
    breached: true,
    responded,
    layer: firstLate.short,
    lateLayers: late.map((layer) => layer.short),
    hours: firstLate.hours,
    dueAt,
    overdueH,
    label: SLA_OPS_LABEL,
    text: `${firstLate.short} response overdue · ${spanText(overdueH)}`,
  };
}

// Current KAM feedback SLA. Pending feedback past feedback_due_at is a KAM
// breach, including after the window has been escalated to a Team Lead. A
// justification moves the due time, so a reopened window is not a current breach.
export function kamFeedbackSla(e, now = new Date()) {
  const status = text(e?.kam_feedback_status);
  if (status && status !== 'Pending') return { breached: false, provided: true, outcome: status };
  const raised = ts(e?.submitted_at);
  const due = ts(e?.feedback_due_at) ?? (raised == null ? null : raised + 24 * HOUR);
  if (due == null) return { breached: false, provided: false, dueAt: null };
  if (now.getTime() <= due) {
    return { breached: false, provided: false, phase: 'pending', dueAt: new Date(due).toISOString() };
  }
  const justifications = Number(e?.feedback_justifications || 0);
  const phase = justifications < 2 ? 'justification_due' : 'escalated';
  const overdueH = (now.getTime() - due) / HOUR;
  return {
    breached: true,
    provided: false,
    phase,
    dueAt: new Date(due).toISOString(),
    overdueH,
    label: SLA_KAM_LABEL,
    text: `KAM feedback overdue · ${spanText(overdueH)}`,
  };
}

// The exact badge text requested for each SLA owner. Both labels can be present
// on the same card; cardStatus picks the primary one and slaBreachTags keeps the
// other visible next to it.
export function slaBreaches(e, now = new Date()) {
  const ops = opsResponseSla(e, now);
  const kam = kamFeedbackSla(e, now);
  return { ops, kam, any: ops.breached || kam.breached };
}

export function slaBreachTags(e, status = null, now = new Date()) {
  const { ops, kam } = slaBreaches(e, now);
  const tags = [];
  if (ops.breached && status?.label !== SLA_OPS_LABEL) tags.push({ label: SLA_OPS_LABEL, className: 'pill p-breach' });
  if (kam.breached && status?.label !== SLA_KAM_LABEL) tags.push({ label: SLA_KAM_LABEL, className: 'pill p-breach' });
  return tags;
}

// KAM's chosen outcome. Not Resolved and Improper Remarks must be as visible as
// Resolved in both comfortable and compact cards.
export function feedbackOutcome(e) {
  const status = text(e?.kam_feedback_status);
  if (status === 'Resolved') {
    return {
      status,
      tone: 'good',
      fbCls: 'sla-ok',
      fbText: 'Closed · KAM feedback Resolved',
      tag: { label: 'Closed from KAM', className: 'pill p-res' },
      next: { tone: 'good', label: 'Closed', title: 'Issue resolved', detail: 'KAM feedback is complete. No further action is required.' },
    };
  }
  if (status === 'Auto Resolved (HUB No Response)') {
    return {
      status,
      tone: 'good',
      fbCls: 'sla-ok',
      fbText: 'Closed · KAM feedback Auto Resolved (HUB No Response)',
      tag: { label: 'Auto Resolved (HUB No Response)', className: 'pill p-res' },
      next: { tone: 'good', label: 'Closed', title: 'Auto Resolved · HUB No Response', detail: 'KAM marked this issue auto resolved because the hub did not respond.' },
    };
  }
  if (status === 'Not Resolved') {
    return {
      status,
      tone: 'bad',
      fbCls: 'sla-bad',
      fbText: 'Feedback: Not Resolved',
      tag: { label: 'KAM: Not Resolved', className: 'pill p-breach' },
      next: { tone: 'bad', label: 'KAM feedback', title: 'KAM: Not Resolved', detail: 'KAM did not confirm resolution. Review the hub response and follow up.' },
    };
  }
  if (status === 'Improper Remarks') {
    return {
      status,
      tone: 'warn',
      fbCls: 'sla-warn',
      fbText: 'Feedback: Improper Remarks',
      tag: { label: 'KAM: Improper Remarks', className: 'pill p-wait' },
      next: { tone: 'warn', label: 'KAM feedback', title: 'KAM: Improper Remarks', detail: 'KAM marked the remarks as improper. Review the response and correct the remarks.' },
    };
  }
  if (status === 'Not executed as requested') {
    return {
      status,
      tone: 'bad',
      fbCls: 'sla-bad',
      fbText: 'Feedback: Not executed as requested',
      tag: { label: 'KAM: Not executed as requested', className: 'pill p-breach' },
      next: { tone: 'bad', label: 'KAM feedback', title: 'KAM: Not executed as requested', detail: 'KAM marked that the requested work was not executed. Review the hub response and follow up.' },
    };
  }
  return null;
}

export function feedbackTag(e) {
  return feedbackOutcome(e)?.tag || null;
}

// One status pill for every tracker card. Ops/KAM SLA labels take priority over
// the generic resolution/pick SLA state; feedback outcomes remain visible in
// tags and the next-action area.
export function cardStatus(e, s = null, now = new Date()) {
  const { ops, kam } = slaBreaches(e, now);
  const outcome = feedbackOutcome(e);
  if (ops.breached) return { label: SLA_OPS_LABEL, tone: 'p-breach', kind: 'ops' };
  if (kam.breached) return { label: SLA_KAM_LABEL, tone: 'p-breach', kind: 'kam' };
  if (s?.state === 'br') return { label: 'SLA breach', tone: 'p-breach', kind: 'other' };
  if (outcome?.status === 'Not Resolved') return { label: 'Not Resolved', tone: 'p-breach', kind: 'feedback' };
  if (outcome?.status === 'Improper Remarks') return { label: 'Improper Remarks', tone: 'p-wait', kind: 'feedback' };
  if (outcome?.status === 'Not executed as requested') return { label: 'Not executed as requested', tone: 'p-breach', kind: 'feedback' };
  if (s?.state === 'risk') return { label: 'Due soon', tone: 'p-wait', kind: 'sla' };
  if (outcome?.status === 'Auto Resolved (HUB No Response)') return { label: 'Auto Resolved (HUB No Response)', tone: 'p-res', kind: 'resolved' };
  if (outcome?.status === 'Resolved' || s?.text === 'Resolved') return { label: 'Resolved', tone: 'p-res', kind: 'resolved' };
  return { label: 'On track', tone: 'p-ok', kind: 'ok' };
}

export function feedbackFactTone(e) {
  if (e?.feedback_phase === 'justification_due' || e?.feedback_phase === 'escalated') return 'sla-bad';
  const outcome = feedbackOutcome(e);
  if (outcome) return outcome.fbCls;
  if (e?.feedback_phase === 'pending') return 'sla-warn';
  return '';
}

// SLA state per row. Breach rules: no first comment more than 2h after being raised;
// unpicked past 4h; open past the category resolution SLA (days per zone, from the API).
export function sla(e, now = new Date()) {
  const age = e.submitted_at ? (now.getTime() - new Date(e.submitted_at).getTime()) / HOUR : 0;
  if (isResolutionComplete(e)) return { state: 'ok', text: 'Resolved' };
  // A layer response is a hub response even when an older/mirrored row has no
  // issue_response_datetime value.
  const hasResponse = Boolean(e.issue_response_datetime) || RESPONSE_LAYER_SLA.some((layer) => text(e?.[layer.key]));
  if (!hasResponse && age > 2) return { state: 'br', text: `No comment · ${fmt(Math.round(age - 2))}h over` };
  if (!businessPickAt(e) && age > 4) return { state: 'br', text: `Unpicked · ${Math.round(age)}h` };
  if (!hasResponse) return { state: 'risk', text: `${Math.max(0, 2 - age).toFixed(1)}h to limit` };
  const limitH = (e.resolution_days || 3) * 24;
  if (e.resolution_breach) return { state: 'br', text: `Resolution overdue · ${spanText(age - limitH)}` };
  const left = limitH - age;
  return { state: left < limitH * 0.2 ? 'risk' : 'ok', text: `Resolve in ${spanText(left)} · ${e.resolution_days || 3}d SLA` };
}

// CM pick SLA line (only CM-assigned MX issues). Deadline is pick_due_at from the API.
export function pickLine(e, now = new Date()) {
  if (!e.cm_assigned) return null;
  if (e.business_pick_time) {
    return e.pick_missed ? { cls: 'sla-bad', text: 'Picked late · justification' } : { cls: 'sla-ok', text: 'Picked on time' };
  }
  const left = (new Date(e.pick_due_at).getTime() - now.getTime()) / 60e3;
  if (left > 0) return { cls: 'sla-warn', text: `Pick due in ${Math.ceil(left)} min` };
  if (e.pick_phase === 'escalated') return { cls: 'sla-bad', text: 'Pick failure · CM Lead' };
  return { cls: 'sla-bad', text: `Pick overdue · ${Math.round(-left)} min` };
}

// KAM feedback line per row (phase comes from the API).
export function fbText(e, now = new Date()) {
  if (e.feedback_phase === 'escalated') return { cls: 'sla-bad', text: 'Feedback failure · Team Lead' };
  if (e.feedback_phase === 'justification_due') return { cls: 'sla-bad', text: 'Feedback overdue · justification due' };
  if (e.feedback_phase === 'pending') {
    const left = Math.max(0, (new Date(e.feedback_due_at).getTime() - now.getTime()) / HOUR);
    return { cls: 'sla-warn', text: `Feedback due in ${left.toFixed(1)}h` };
  }
  const outcome = feedbackOutcome(e);
  if (outcome) return { cls: outcome.fbCls, text: outcome.fbText };
  return { cls: 'sla-ok', text: `Feedback: ${e.kam_feedback_status}` };
}

// First hub layer response, shortened for the card.
export function hubText(e) {
  const t = [e.layer1_response, e.layer2_response, e.layer3_response].map((v) => text(v)).find(Boolean) || '';
  return t.length > 90 ? `${t.slice(0, 87)}...` : t;
}

// The card leads with the most useful next step rather than repeating every SLA line.
export function trackerCardNext(e, s, pl, fb, now = new Date()) {
  if (e.escalated_to) {
    return { tone: 'neutral', label: 'Escalated', title: `Tracking in ${escalatedLabel(e.escalated_to)}`, detail: 'Open the issue to review the handoff and latest updates.' };
  }

  const { ops, kam } = slaBreaches(e, now);
  const outcome = feedbackOutcome(e);

  if (e.feedback_phase === 'escalated' || (kam.breached && kam.phase === 'escalated')) {
    return { tone: 'bad', label: 'KAM feedback', title: SLA_KAM_LABEL, detail: 'KAM feedback is overdue and has been raised to the Team Lead.' };
  }
  if (e.feedback_phase === 'justification_due' || (kam.breached && kam.phase === 'justification_due')) {
    return { tone: 'bad', label: 'KAM feedback', title: SLA_KAM_LABEL, detail: 'KAM feedback is overdue. Submit a justification to reopen the 24h window.' };
  }
  if (kam.breached) {
    return { tone: 'bad', label: 'KAM feedback', title: SLA_KAM_LABEL, detail: 'KAM has not provided feedback within the allocated time.' };
  }
  if (e.feedback_phase === 'pending') {
    return { tone: 'warn', label: 'Next action', title: 'Submit KAM feedback', detail: e.feedback_due_at ? `Due ${formatDhaka(e.feedback_due_at)}` : fb.text };
  }
  if (ops.breached) {
    return { tone: 'bad', label: 'Ops response', title: SLA_OPS_LABEL, detail: `${ops.text}. No Layer 1, 2 or 3 response has been recorded.` };
  }
  if (e.cm_assigned && !e.business_pick_time) {
    return { tone: pl?.cls === 'sla-bad' ? 'bad' : 'warn', label: 'Next action', title: 'CM pick required', detail: pl?.text || 'This issue is assigned to CM and has not been picked.' };
  }
  if (outcome?.status === 'Not Resolved') return outcome.next;
  if (outcome?.status === 'Improper Remarks') return outcome.next;
  if (outcome?.status === 'Not executed as requested') return outcome.next;
  if (s.state === 'br') {
    return { tone: 'bad', label: 'Needs attention', title: s.text, detail: (e.issue_response_datetime || ops.responded) ? 'Review the resolution timeline and latest hub update.' : 'The first hub response is still outstanding.' };
  }
  if (outcome?.status === 'Resolved' || outcome?.status === 'Auto Resolved (HUB No Response)' || s.text === 'Resolved') return outcome?.next || { tone: 'good', label: 'Closed', title: 'Issue resolved', detail: 'KAM feedback is complete. No further action is required.' };
  if (e.ops_status === 'Completed') {
    return { tone: 'warn', label: 'Next action', title: 'Review completed issue', detail: 'Ops marked this complete. Add or confirm the KAM feedback.' };
  }
  if (s.state === 'risk') {
    return { tone: 'warn', label: 'Due soon', title: s.text, detail: 'Open the issue before the current SLA window closes.' };
  }
  return { tone: 'neutral', label: 'In progress', title: (e.issue_response_datetime || ops.responded) ? 'Resolution in progress' : 'Awaiting hub response', detail: s.text };
}
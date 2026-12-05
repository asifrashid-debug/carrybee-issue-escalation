'use client';

import { useMemo, useState } from 'react';
import './sample.css';

const SOURCE = {
  issue_id: 'CB-27-11-A2B3',
  consignment_id: 'F1117WVVPIX',
  merchant_name: 'North Star Traders',
  concern_hub: 'Mirpur Hub',
  category: 'Delivery Delay',
  sub_category: 'Delayed delivery',
  reporter: 'Asif Rashid · asif@example.com',
  details: 'Parcel delayed after missed dispatch. Merchant needs a confirmed delivery timeline and root cause.',
};
const REASONS = [
  'No response recorded for Layer 1 and Layer 2',
  'Hub response is incomplete',
  'Issue remains unresolved',
  'Other',
];

function newDemoId() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `UCB-${dd}-${mm}-${suffix}`;
}

function Field({ label, value, onChange, type = 'text', readOnly = false }) {
  return (
    <label className="rs-field">
      <span>{label}</span>
      <input type={type} value={value} onChange={onChange} readOnly={readOnly} />
    </label>
  );
}

export default function ReescalationSample() {
  const [layer1, setLayer1] = useState(false);
  const [layer2, setLayer2] = useState(false);
  const [hoursSinceRaise, setHoursSinceRaise] = useState('3.2');
  const [modalOpen, setModalOpen] = useState(false);
  const [reason, setReason] = useState(REASONS[0]);
  const [otherReason, setOtherReason] = useState('');
  const [details, setDetails] = useState(SOURCE.details);
  const [submitted, setSubmitted] = useState(null);
  const [sampleCount, setSampleCount] = useState(3);

  const elapsed = Number(hoursSinceRaise);
  const noLayer1Or2Response = !layer1 && !layer2;
  const threeHoursElapsed = Number.isFinite(elapsed) && elapsed >= 3;
  const eligible = noLayer1Or2Response || threeHoursElapsed;
  const trigger = useMemo(() => {
    if (noLayer1Or2Response && threeHoursElapsed) return 'Both sample conditions are met.';
    if (noLayer1Or2Response) return 'Neither Layer 1 nor Layer 2 has a response.';
    if (threeHoursElapsed) return 'Three hours have elapsed since the original issue was raised.';
    return 'Not eligible yet: add a response to Layer 1 or 2 and keep the age below 3 hours.';
  }, [noLayer1Or2Response, threeHoursElapsed]);

  function submit(event) {
    event.preventDefault();
    const selectedReason = reason === 'Other' ? otherReason.trim() : reason;
    if (!selectedReason) return;
    const childCount = (submitted?.times ?? 0) + 1;
    setSubmitted({
      issue_id: newDemoId(),
      times: childCount,
      reference_issue_id: submitted?.issue_id || SOURCE.issue_id,
      reason: selectedReason,
      details,
    });
    setSampleCount((count) => count + 1);
    setModalOpen(false);
  }

  return (
    <main className="rs-page">
      <header className="rs-header">
        <div>
          <p className="rs-eyebrow">KAM-OPS TRACKER <span>›</span> TRACKER TAB · INTERACTIVE PREVIEW</p>
          <h1>Hub re-escalation sample</h1>
          <p className="rs-lede">Try the trigger, open the prefilled KAM form, and submit a simulated linked issue. This page does not save to production.</p>
        </div>
        <span className="rs-preview-pill"><i /> Demo only · no DB or sheet writes</span>
      </header>

      <nav className="rs-flow" aria-label="Re-escalation sample steps">
        {['Trigger condition', 'KAM reviews form', 'New UCB issue', 'Analytics count'].map((step, index) => (
          <div className={index === 0 ? 'rs-flow-step current' : 'rs-flow-step'} key={step}>
            <small>STEP {index + 1}</small><strong>{step}</strong>
          </div>
        ))}
      </nav>

      <section className="rs-layout">
        <div className="rs-stack">
          <article className="rs-card rs-source-card">
            <div className="rs-card-top">
              <div><p className="rs-label">SOURCE ISSUE · HUB ROUTE</p><h2>{SOURCE.issue_id}</h2></div>
              <span className="rs-status">In progress</span>
            </div>
            <div className="rs-consignment">{SOURCE.consignment_id}</div>
            <p className="rs-summary">{SOURCE.category} · {SOURCE.sub_category}</p>
            <p className="rs-meta">{SOURCE.concern_hub} · ISD · Raised by {SOURCE.reporter}</p>

            <div className="rs-layer-list">
              <div className={layer1 ? 'rs-layer responded' : 'rs-layer late'}>
                <span><b>Layer 1</b><small>Hub Incharge</small></span>
                <strong>{layer1 ? 'Response recorded' : 'No response'}</strong>
              </div>
              <div className={layer2 ? 'rs-layer responded' : 'rs-layer late'}>
                <span><b>Layer 2</b><small>Cluster Lead</small></span>
                <strong>{layer2 ? 'Response recorded' : 'No response'}</strong>
              </div>
            </div>

            <div className="rs-simulator">
              <div className="rs-simulator-head"><div><p className="rs-label">TRY THE UNLOCK RULE</p><strong>Simulate this issue's state</strong></div><span className={eligible ? 'rs-rule-state yes' : 'rs-rule-state'}>{eligible ? 'Eligible' : 'Not eligible'}</span></div>
              <label className="rs-check"><input type="checkbox" checked={layer1} onChange={(event) => setLayer1(event.target.checked)} /><span>Layer 1 response exists</span></label>
              <label className="rs-check"><input type="checkbox" checked={layer2} onChange={(event) => setLayer2(event.target.checked)} /><span>Layer 2 response exists</span></label>
              <label className="rs-hours"><span>Hours since original issue was raised</span><input type="number" min="0" step="0.1" value={hoursSinceRaise} onChange={(event) => setHoursSinceRaise(event.target.value)} /></label>
              <p className="rs-trigger-note"><b>Rule:</b> no response in both layers <b>OR</b> 3 hours elapsed. {trigger}</p>
            </div>

            <div className="rs-action-row">
              <button className="rs-button primary" disabled={!eligible} onClick={() => setModalOpen(true)}>Need update</button>
              <span>{eligible ? 'Available under at least one trigger rule.' : 'The button stays hidden until a trigger rule is met.'}</span>
            </div>
          </article>

          {submitted && (
            <article className="rs-card rs-created-card">
              <p className="rs-label">SIMULATED RESULT · NEW LINKED ISSUE</p>
              <h2>{submitted.issue_id}</h2>
              <div className="rs-result-grid">
                <div><small>Times Issue Escalated</small><b>{submitted.times}</b></div>
                <div><small>Reference Issue ID</small><b className="rs-blue">{submitted.reference_issue_id}</b></div>
                <div className="wide"><small>Re-escalation Reason</small><b>{submitted.reason}</b></div>
              </div>
              <p className="rs-result-note">The source issue remains. This demo creates an ID in the requested UCB-DD-MM-&lt;unique ID&gt; pattern but does not write an issue to the database.</p>
            </article>
          )}
        </div>

        <aside className="rs-stack">
          <article className="rs-card rs-analytics-card">
            <p className="rs-label">ANALYTICS · DEMO COUNTS</p>
            <h2>Re-escalations</h2>
            <div className="rs-count">{sampleCount}</div>
            <p className="rs-summary">Sample total · increments after a simulated submission</p>
            <div className="rs-divider" />
            <p className="rs-summary">Potential breakdowns: Hub · Re-escalation Reason · Times Issue Escalated</p>
          </article>
          <article className="rs-card rs-sheet-card">
            <p className="rs-label">DIVISIONAL SHEET FIELDS · ACTIVE TAB</p>
            <h2>ISD · CTG · OSD</h2>
            <ul>
              <li>Times Issue Escalated</li>
              <li>Reference Issue ID</li>
              <li>Re-escalation Reason</li>
            </ul>
            <p className="rs-result-note">Illustrative column locations only; no live sheets are modified by this preview.</p>
          </article>
          <article className="rs-card rs-scope-card">
            <p className="rs-label">SCOPE</p>
            <strong>KAM-OPS Tracker → Tracker</strong>
            <p className="rs-summary">Not the separate OPS-KAM Tracker.</p>
          </article>
        </aside>
      </section>

      {modalOpen && (
        <div className="rs-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setModalOpen(false); }}>
          <section className="rs-modal" role="dialog" aria-modal="true" aria-labelledby="rs-modal-title">
            <header className="rs-modal-head"><div><p className="rs-label">PREFILLED FROM {SOURCE.issue_id}</p><h2 id="rs-modal-title">Re-escalate to Hub</h2><p>The original issue stays unchanged; submitting creates a new linked issue.</p></div><button className="rs-close" aria-label="Close dialog" onClick={() => setModalOpen(false)}>×</button></header>
            <form onSubmit={submit}>
              <div className="rs-form-grid">
                <Field label="Consignment ID" value={SOURCE.consignment_id} readOnly />
                <Field label="Merchant" value={SOURCE.merchant_name} readOnly />
                <Field label="Concern Hub" value={SOURCE.concern_hub} readOnly />
                <Field label="Issue Category" value={SOURCE.category} readOnly />
                <Field label="Issue Sub-category" value={SOURCE.sub_category} readOnly />
                <Field label="KAM / Reporter" value={SOURCE.reporter} readOnly />
              </div>
              <label className="rs-field rs-full"><span>Why are you re-escalating? <b>Required</b></span><select value={reason} onChange={(event) => setReason(event.target.value)}>{REASONS.map((item) => <option key={item}>{item}</option>)}</select></label>
              {reason === 'Other' && <label className="rs-field rs-full"><span>Other reason</span><input value={otherReason} onChange={(event) => setOtherReason(event.target.value)} required maxLength={200} placeholder="Enter the reason" /></label>}
              <label className="rs-field rs-full"><span>Issue details <em>Copied from the previous issue · editable</em></span><textarea value={details} onChange={(event) => setDetails(event.target.value)} minLength={20} maxLength={2000} required /></label>
              <div className="rs-modal-foot"><p><b>Preview only:</b> this does not save to production DB or Sheets.</p><button className="rs-button secondary" type="button" onClick={() => setModalOpen(false)}>Cancel</button><button className="rs-button primary" type="submit" disabled={reason === 'Other' && !otherReason.trim()}>Submit re-escalation</button></div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}

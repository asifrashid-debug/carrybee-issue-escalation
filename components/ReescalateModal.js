'use client';

import { useEffect, useState } from 'react';
import { consignmentHubError, consignmentView } from '../lib/reescalationIdentity.mjs';

const REESCALATION_REASONS = [
  'No response from Hub',
  'Incomplete / unclear update',
  'Issue still unresolved',
  'SLA breached again',
  'Merchant follow-up urgent',
  'Other',
];

export default function ReescalateModal({ issue, onClose, onSuccess }) {
  const [reason, setReason] = useState(REESCALATION_REASONS[0]);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(issue);
  const [correctedConsignment, setCorrectedConsignment] = useState('');

  useEffect(() => {
    setDetail(issue);
    setCorrectedConsignment('');
    if (!issue?.issue_id) return undefined;
    let live = true;
    fetch(`/api/escalations/${encodeURIComponent(issue.issue_id)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (live && j?.data) setDetail((prev) => ({ ...prev, ...j.data }));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [issue]);

  if (!issue) return null;

  const concernHub = detail?.concern_hub || detail?.hub_name || '';
  const consignment = consignmentView(detail?.consignment_id, concernHub);
  const identityBroken = consignment.invalid;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!reason) {
      setError('Please select a reason for re-escalation.');
      return;
    }
    if (identityBroken) {
      const correctionError = consignmentHubError(correctedConsignment, concernHub);
      if (!correctedConsignment.trim()) {
        setError('Enter the correct Consignment ID before re-escalating.');
        return;
      }
      if (correctionError) {
        setError(correctionError);
        return;
      }
    }
    setSubmitting(true);
    setError('');
    try {
      const payload = { reason, notes };
      if (identityBroken) payload.consignment_id = correctedConsignment.trim();
      const res = await fetch(`/api/escalations/${encodeURIComponent(issue.issue_id)}/reescalate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Failed to submit re-escalation.');
        setSubmitting(false);
        return;
      }
      onSuccess?.(data);
    } catch (err) {
      setError(err?.message || 'Network error while submitting re-escalation.');
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reescalate-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: 520,
          background: '#fff',
          borderRadius: 14,
          padding: 24,
          boxShadow: '0 20px 50px rgba(15, 23, 42, 0.25)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div>
            <h2 id="reescalate-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0f172a' }}>
              Re-escalate Issue
            </h2>
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              Reference: <span className="mono">{detail.issue_id}</span> · Escalation #{(detail.times_issue_escalated || 0) + 1}
            </p>
          </div>
          <button type="button" className="btn ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            padding: 12,
            marginBottom: 16,
            fontSize: 13,
            display: 'grid',
            gap: 6,
          }}
        >
          <div><strong>Merchant:</strong> {detail.merchant_name || '—'}</div>
          <div><strong>Concern Hub:</strong> {concernHub || '—'} · <strong>Category:</strong> {detail.issue_category || '—'}</div>
          <div><strong>Consignment ID:</strong> {consignment.invalid
            ? <span style={{ color: '#b45309', fontWeight: 600 }}>Needs correction — hub name was stored</span>
            : <span className="mono">{consignment.value || 'No consignment'}</span>}</div>
          {detail.issue_details && (
            <div style={{ color: '#475569' }}><strong>Details:</strong> {detail.issue_details}</div>
          )}
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
          {identityBroken && (
            <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>
              <span>Correct Consignment ID</span>
              <span style={{ color: '#b45309', fontWeight: 500 }}>
                The source issue has the hub name stored as its Consignment ID. Enter the parcel&apos;s real Consignment ID; the re-escalation will keep it separate from the hub.
              </span>
              <input
                value={correctedConsignment}
                onChange={(e) => setCorrectedConsignment(e.target.value)}
                placeholder="e.g. CB-2026110899"
                required
                style={{
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  fontSize: 14,
                  background: '#fff',
                }}
              />
            </label>
          )}
          <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>
            <span>Reason for Re-escalation</span>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                fontSize: 14,
                background: '#fff',
              }}
            >
              {REESCALATION_REASONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </label>

          <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>
            <span>Additional Notes (optional)</span>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add context for the Hub / Ops team..."
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                fontSize: 14,
                resize: 'vertical',
              }}
            />
          </label>

          {error && (
            <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
            <button type="button" className="btn ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={submitting}>
              {submitting ? 'Submitting…' : 'Submit Re-escalation'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

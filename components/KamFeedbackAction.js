'use client';

import { useEffect, useRef, useState } from 'react';
import { FEEDBACK_OUTCOMES, feedbackQuickAction } from '../lib/feedback';

const JSON_H = { 'Content-Type': 'application/json' };
const stop = (event) => event.stopPropagation();

// Inline KAM feedback for an escalation card. The server remains the source of
// truth: every click reads the same feedback view the drawer uses, so the
// outcome menu, justification step and role rules cannot drift from it.
export default function KamFeedbackAction({ issueId, onChanged }) {
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const firstOutcomeRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [justifying, setJustifying] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [menuMessage, setMenuMessage] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(null); // null | 'check' | 'feedback' | 'justification'
  const [justification, setJustification] = useState('');
  const [justificationError, setJustificationError] = useState('');

  const canChoose = feedback?.can_respond && feedback?.phase !== 'justification_due';
  const current = feedback?.status && feedback.status !== 'Pending' ? feedback.status : feedback?.phase_label;

  useEffect(() => {
    if (!menuOpen) return undefined;
    const outside = (event) => {
      if (!rootRef.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen || !canChoose) return;
    firstOutcomeRef.current?.focus();
  }, [menuOpen, canChoose]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(''), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function closeJustification() {
    if (busy === 'justification') return;
    setJustifying(false);
    setJustificationError('');
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }

  function onActionKeyDown(event) {
    event.stopPropagation();
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (justifying) closeJustification();
    else {
      setMenuOpen(false);
      triggerRef.current?.focus();
    }
  }

  async function toggle(event) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (menuOpen) { setMenuOpen(false); return; }
    setBusy('check');
    setError('');
    setMenuMessage('');
    try {
      const response = await fetch(`/api/escalations/${encodeURIComponent(issueId)}`, { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Could not load feedback (${response.status})`);
      const next = body.feedback || null;
      const action = feedbackQuickAction(next);
      setFeedback(next);
      if (action.kind === 'justify') {
        setJustificationError('');
        setJustifying(true);
      } else if (action.kind === 'choose') {
        setMenuOpen(true);
      } else {
        setMenuMessage(action.message);
        setMenuOpen(true);
      }
    } catch (e) {
      setError(String(e.message || e));
      setMenuOpen(true);
    } finally {
      setBusy(null);
    }
  }

  async function submitOutcome(outcome) {
    if (busy) return;
    setBusy('feedback');
    setError('');
    try {
      const response = await fetch(`/api/escalations/${encodeURIComponent(issueId)}`, {
        method: 'PATCH',
        headers: JSON_H,
        body: JSON.stringify({ kam_feedback_status: outcome, source: 'tracker_card' }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const failure = new Error(body.error || `Could not save feedback (${response.status})`);
        failure.status = response.status;
        throw failure;
      }
      setFeedback((currentFeedback) => ({
        ...(currentFeedback || {}),
        status: outcome,
        phase: 'provided',
        phase_label: 'Feedback given',
        can_respond: true,
        can_justify: false,
      }));
      setMenuOpen(false);
      setToast(`KAM feedback saved: ${outcome}`);
      onChanged?.();
    } catch (e) {
      // The window may have passed between opening the menu and choosing.
      // Move straight into the required justification flow instead of leaving
      // the KAM with an unexplained failed save.
      if (e.status === 409 && /justification/i.test(String(e.message || ''))) {
        setMenuOpen(false);
        setJustificationError(String(e.message || ''));
        setJustifying(true);
      } else {
        setError(String(e.message || e));
        setMenuOpen(true);
      }
    } finally {
      setBusy(null);
    }
  }

  async function submitJustification(event) {
    event.preventDefault();
    event.stopPropagation();
    const text = justification.trim();
    if (text.length < 20) {
      setJustificationError('Justification must be at least 20 characters.');
      return;
    }
    setBusy('justification');
    setJustificationError('');
    try {
      const response = await fetch(`/api/escalations/${encodeURIComponent(issueId)}/feedback-justification`, {
        method: 'POST',
        headers: JSON_H,
        body: JSON.stringify({ justification: text }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Could not save justification (${response.status})`);
      setFeedback((currentFeedback) => ({
        ...(currentFeedback || {}),
        status: 'Pending',
        phase: 'pending',
        phase_label: 'Due within 24h',
        due_at: body.due_at || currentFeedback?.due_at,
        justifications_used: (currentFeedback?.justifications_used || 0) + 1,
        can_respond: true,
        can_justify: false,
      }));
      setJustification('');
      setJustifying(false);
      setMenuOpen(true);
      setToast('Justification saved. KAM feedback is now active — choose an outcome.');
      onChanged?.();
      window.setTimeout(() => firstOutcomeRef.current?.focus(), 0);
    } catch (e) {
      setJustificationError(String(e.message || e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      ref={rootRef}
      className="kfb"
      onClick={stop}
      onKeyDown={onActionKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className="btn primary icard-open kfb-trigger"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`KAM feedback for ${issueId}`}
        onClick={toggle}
        disabled={busy === 'check'}
      >
        {busy === 'check' ? 'Checking…' : 'KAM feedback'} <span aria-hidden="true">▾</span>
      </button>

      {menuOpen && (
        <div className="kfb-menu" role="menu" aria-label={`KAM feedback outcomes for ${issueId}`}>
          <span className="kfb-menu-head">
            <strong>KAM feedback</strong>
            {current && <small>{current}</small>}
          </span>
          {error && <span className="kfb-menu-error" role="alert">{error}</span>}
          {!error && menuMessage && <span className="kfb-menu-note" role="status">{menuMessage}</span>}
          {!error && canChoose && FEEDBACK_OUTCOMES.map((outcome, index) => (
            <button
              key={outcome}
              ref={index === 0 ? firstOutcomeRef : undefined}
              type="button"
              role="menuitem"
              className="kfb-outcome"
              disabled={busy === 'feedback'}
              onClick={() => submitOutcome(outcome)}
            >
              {outcome}
              {feedback?.status === outcome && <span aria-hidden="true">✓</span>}
            </button>
          ))}
          {!error && !canChoose && !menuMessage && (
            <span className="kfb-menu-note">KAM feedback is not available for this issue.</span>
          )}
          {busy === 'feedback' && <span className="kfb-menu-note" role="status">Saving feedback…</span>}
        </div>
      )}

      {toast && <span className="kfb-toast" role="status">{toast}</span>}

      {justifying && (
        <div className="kfb-modal-layer" onClick={stop} onMouseDown={stop}>
          <span className="kfb-scrim" onClick={closeJustification} aria-hidden="true" />
          <div
            className="kfb-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`kfb-just-title-${issueId}`}
            onClick={stop}
          >
            <form onSubmit={submitJustification}>
              <span className="kfb-dialog-kicker">KAM feedback · justification required</span>
              <strong className="kfb-dialog-title" id={`kfb-just-title-${issueId}`}>Reopen the 24h feedback window</strong>
              <span className="kfb-dialog-copy">
                The feedback window for {issueId} has passed. Explain the delay (at least 20 characters), then choose an outcome without opening the drawer.
              </span>
              <label className="kfb-dialog-label" htmlFor={`kfb-just-${issueId}`}>Justification</label>
              <textarea
                id={`kfb-just-${issueId}`}
                className="inp kfb-dialog-input"
                rows={4}
                value={justification}
                autoFocus
                onChange={(event) => setJustification(event.target.value)}
                placeholder="Explain why the feedback was not provided within 24 hours"
              />
              <span className={`kfb-dialog-count${justification.trim().length >= 20 ? ' ok' : ''}`}>
                {justification.trim().length}/20 characters minimum
              </span>
              {justificationError && <span className="kfb-dialog-error" role="alert">{justificationError}</span>}
              <span className="kfb-dialog-actions">
                <button type="button" className="btn" onClick={closeJustification} disabled={busy === 'justification'}>Cancel</button>
                <button type="submit" className="btn primary" disabled={busy === 'justification' || justification.trim().length < 20}>
                  {busy === 'justification' ? 'Submitting…' : 'Submit & continue'}
                </button>
              </span>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

'use client';
// "Escalate to" on a tracker card: pick IR, Central Sort or TNL, then confirm.
// IR asks for a Mail Subject Line. Central Sort and TNL ask for nothing extra.
// The card is a clickable block, so every click and key press inside this control stops at the wrapper.
// The menu and the confirmation open as a centred dialog in document.body (a portal). Inside a narrow card,
// or under the page-motion animation (which makes position:fixed unreliable), an inline popover overflowed the
// card on phones and covered its text. The dialog is outside the card, so it can't overflow it.
// Events from the dialog still bubble through React to the card, so its root stops them too.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ESCALATE_TEAMS, escalateError, escalateTeam } from '../lib/escalateTo.mjs';
import { IR_MAIL_SUBJECT_MAX } from '../lib/irEscalation.mjs';

const stop = (ev) => ev.stopPropagation();

export default function EscalateButton({ issueId, onDone }) {
  const [step, setStep] = useState('closed'); // closed | menu | confirm
  const [team, setTeam] = useState(null);
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  function reset() { setStep('closed'); setTeam(null); setSubject(''); setError(null); }

  function pick(key) {
    setTeam(escalateTeam(key));
    setError(null);
    setStep('confirm');
  }

  async function send() {
    const err = escalateError(team, subject);
    if (err) { setError(err); return; }
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/escalations/${encodeURIComponent(issueId)}/escalate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ team: team.key, mail_subject: team.key === 'ir' ? subject : undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setError(j.error || `Could not escalate (${res.status}).`); setBusy(false); return; }
      reset();
      onDone?.({ issueId, team: team.label, warning: j.warning || null });
    } catch {
      setError('Could not reach the server. Try again.');
      setBusy(false);
    }
  }

  const dialog = step === 'menu' ? (
    <div role="dialog" aria-modal="true" aria-label={`Escalate ${issueId} to`} style={DIALOG_STYLE.box}>
      <div className="small" style={{ fontWeight: 700 }}>Escalate {issueId} to</div>
      <div role="menu" style={{ display: 'grid', gap: 6 }}>
        {Object.values(ESCALATE_TEAMS).map((t) => (
          <button key={t.key} type="button" role="menuitem" className="btn" onClick={() => pick(t.key)} style={{ minHeight: 40, justifyContent: 'flex-start' }}>
            {t.label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn" onClick={reset}>Cancel</button>
      </div>
    </div>
  ) : step === 'confirm' && team ? (
    <div role="dialog" aria-modal="true" aria-label={`Confirm escalation of ${issueId} to ${team.label}`} style={DIALOG_STYLE.box}>
      <div style={{ fontWeight: 700 }}>Escalate to {team.label}?</div>
      <div className="small muted">{issueId}</div>
      {team.key === 'ir' && (
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          Mail Subject Line (required)
          <input
            type="text"
            value={subject}
            maxLength={IR_MAIL_SUBJECT_MAX}
            autoFocus
            onChange={(e) => setSubject(e.target.value)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); send(); } }}
            style={{ padding: '8px 10px', minHeight: 40 }}
          />
        </label>
      )}
      {error && <div role="alert" className="small sla-bad">{error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy} onClick={reset} style={{ minHeight: 40 }}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy} onClick={send} style={{ minHeight: 40 }}>{busy ? 'Sending…' : `Send to ${team.label}`}</button>
      </div>
    </div>
  ) : null;

  return (
    <div onClick={stop} onKeyDown={stop} style={{ display: 'grid', gap: 6, justifyItems: 'end' }}>
      {step === 'closed' && (
        <button type="button" className="btn sm" aria-haspopup="dialog" aria-expanded={false} onClick={(ev) => { ev.stopPropagation(); setStep('menu'); }} style={{ height: 32, fontSize: 12.5 }}>
          Escalate to ▾
        </button>
      )}
      {dialog && typeof document !== 'undefined' && createPortal(
        <div
          onClick={(ev) => { stop(ev); if (ev.target === ev.currentTarget && !busy) reset(); }}
          onKeyDown={(ev) => { stop(ev); if (ev.key === 'Escape' && !busy) reset(); }}
          style={DIALOG_STYLE.backdrop}
        >
          {dialog}
        </div>,
        document.body,
      )}
    </div>
  );
}

const DIALOG_STYLE = {
  backdrop: {
    position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.35)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
  },
  box: {
    background: 'var(--card, #fff)', color: 'var(--ink, #222)', borderRadius: 14,
    boxShadow: '0 12px 40px rgba(0,0,0,.25)', padding: 18, display: 'grid', gap: 12,
    width: 'min(340px, 100%)', boxSizing: 'border-box',
  },
};

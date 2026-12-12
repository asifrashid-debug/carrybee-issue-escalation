'use client';
import { useState } from 'react';

// "CM picked" on a tracker card or table row, so the CM member does not have to open the drawer.
// Shown only when lib/roles.js canPick allows it; the server re-checks the same rule (lib/cmPick.mjs).
export default function CmPickButton({ issueId, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function pick(ev) {
    ev.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/escalations/${encodeURIComponent(issueId)}/pick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Pick failed (${r.status})`);
      onDone?.();
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="btn y sm" disabled={busy} onClick={pick} title="Record the CM pick (set once)" aria-label={`CM picked ${issueId}`}>
        {busy ? 'Saving…' : 'CM picked'}
      </button>
      {error && <span className="sla-bad small" role="alert">{error}</span>}
    </>
  );
}

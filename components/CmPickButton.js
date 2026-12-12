'use client';
import { useState } from 'react';

// "CM picked" on a tracker card or table row, so the CM member does not have to open the drawer.
// Shown when lib/roles.js canPick allows it; the server re-checks the same rule (lib/cmPick.mjs).
// The pick is set once, so once it is pressed (or the issue is already picked) the button stays disabled.
export default function CmPickButton({ issueId, picked = false, onDone }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const locked = picked || done;
  async function pick(ev) {
    ev.stopPropagation();
    if (busy || locked) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/escalations/${encodeURIComponent(issueId)}/pick`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Pick failed (${r.status})`);
      setDone(true);
      onDone?.();
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="btn y sm"
        disabled={busy || locked}
        onClick={pick}
        title={locked ? 'CM pick recorded' : 'Record the CM pick (set once)'}
        aria-label={locked ? `${issueId} is CM picked` : `CM picked ${issueId}`}
      >
        {busy ? 'Saving…' : locked ? 'CM picked ✓' : 'CM picked'}
      </button>
      {error && <span className="sla-bad small" role="alert">{error}</span>}
    </>
  );
}

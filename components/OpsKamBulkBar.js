'use client';
import { useEffect, useRef, useState } from 'react';
import { VALIDATIONS } from '../lib/opsLifecycle.mjs';
import { KAM_FEEDBACK_QUICK_REPLIES, KAM_FEEDBACK_MAX } from '../lib/opsIssues.mjs';
import { OPS_BULK_KINDS, OPS_BULK_MAX, bulkEligible } from '../lib/opsBulk.mjs';

// Bulk bar for the Ops-KAM list: Pick, Validation, KAM feedback and Resolve on the selected issues.
// Same dark sticky bar as the KAM-OPS tracker (.bulk-bar.trk-bulk). Each button shows how many of the
// selected issues it applies to; the server checks every issue again (app/api/ops-issues/bulk/route.js).
// Pick and Resolve ask for a confirm. Validation and KAM feedback open a small form first.

const HINT = {
  pick: 'Raised issues move to Picked, with the pick time as now under your name.',
  validation: 'One validation for every picked issue. A Picked issue moves to In Progress, as a single save does.',
  kam_feedback: 'One feedback text for every picked issue. A Picked issue moves to In Progress, as a single save does.',
  resolve: 'In Progress issues move to Resolved and close. Others are skipped.',
};

function BulkForm({ kind, n, busy, onCancel, onSave }) {
  const [validation, setValidation] = useState('');
  const [quick, setQuick] = useState('');
  const [text, setText] = useState('');
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);
  const isValidation = kind === 'validation';
  const ready = isValidation ? !!validation : text.trim() !== '';
  const title = isValidation ? 'Set validation' : 'Add KAM feedback';
  return (
    <div className="okb-back" role="presentation" onClick={() => { if (!busy) onCancel(); }}>
      <div className="card okb-dlg" role="dialog" aria-modal="true" aria-labelledby="okb-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="okb-title">{title} · {n} issue{n === 1 ? '' : 's'}</h3>
        <p className="muted small">{HINT[kind]}</p>
        {isValidation ? (
          <>
            <label htmlFor="okb-validation">Validation outcome</label>
            <select id="okb-validation" ref={first} className="inp" value={validation} onChange={(e) => setValidation(e.target.value)} disabled={busy}>
              <option value="">Choose a validation</option>
              {VALIDATIONS.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </>
        ) : (
          <>
            <label htmlFor="okb-quick">Quick response</label>
            <select id="okb-quick" ref={first} className="inp" value={quick} onChange={(e) => { setQuick(e.target.value); setText(e.target.value); }} disabled={busy}>
              <option value="">Choose a quick response or write your own</option>
              {KAM_FEEDBACK_QUICK_REPLIES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <label htmlFor="okb-text">Feedback</label>
            <textarea id="okb-text" className="inp" rows={4} maxLength={KAM_FEEDBACK_MAX} value={text} onChange={(e) => { setText(e.target.value); setQuick(''); }} disabled={busy} placeholder="The same text is saved on every selected issue that is picked." />
          </>
        )}
        <div className="okb-do">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" disabled={busy || !ready} onClick={() => onSave(isValidation ? validation : text.trim())}>
            {busy ? 'Saving…' : `Save on ${n} issue${n === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function OpsKamBulkBar({ selectedRows, selectedCount, busy, msg, onRun, onClear, selectableCount = 0, onSelectAll = null }) {
  const [form, setForm] = useState(null); // 'validation' | 'kam_feedback' | null
  const n = (kind) => selectedRows.filter((i) => bulkEligible(i, kind)).length;
  const counts = Object.fromEntries(Object.keys(OPS_BULK_KINDS).map((k) => [k, n(k)]));

  async function lifecycle(kind) {
    const c = counts[kind];
    const verb = kind === 'pick' ? 'Pick' : 'Mark as Resolved';
    const ok = window.confirm(`${verb} ${c} of ${selectedCount} selected issue${selectedCount === 1 ? '' : 's'}?\n\n${HINT[kind]}`);
    if (ok) await onRun(kind, null);
  }

  async function save(value) {
    const kind = form;
    const done = await onRun(kind, value);
    if (done) setForm(null);
  }

  if (!selectedCount) return msg ? <div className="bulk-bar trk-bulk okb"><p className={`okb-msg ${msg.tone}`} role="status">{msg.text}</p><button type="button" className="trk-bulk-x" aria-label="Dismiss" onClick={onClear}>✕</button></div> : null;
  return (
    <>
      <div className="bulk-bar trk-bulk okb" role="region" aria-label="Bulk actions">
        <span className="trk-bulk-n">{selectedCount}</span><b>selected</b>
        {onSelectAll && selectableCount > selectedCount && (
          <button type="button" className="btn sm okb-all" disabled={busy} onClick={onSelectAll}>Select all {selectableCount}</button>
        )}
        <span className="trk-bulk-sep" aria-hidden="true" />
        <button type="button" className="btn y sm" disabled={busy || !counts.pick} title={HINT.pick} onClick={() => lifecycle('pick')}>{busy ? 'Working…' : `Pick (${counts.pick})`}</button>
        <button type="button" className="btn sm" disabled={busy || !counts.validation} title={HINT.validation} onClick={() => setForm('validation')}>Validation ({counts.validation})</button>
        <button type="button" className="btn sm" disabled={busy || !counts.kam_feedback} title={HINT.kam_feedback} onClick={() => setForm('kam_feedback')}>KAM feedback ({counts.kam_feedback})</button>
        <button type="button" className="btn bee sm" disabled={busy || !counts.resolve} title={HINT.resolve} onClick={() => lifecycle('resolve')}>{busy ? 'Working…' : `Resolve (${counts.resolve})`}</button>
        <button type="button" className="trk-bulk-x" aria-label="Clear selection" title={`Up to ${OPS_BULK_MAX} issues at a time`} disabled={busy} onClick={onClear}>✕</button>
        {msg && <p className={`okb-msg ${msg.tone}`} role="status">{msg.text}</p>}
      </div>
      {form && <BulkForm kind={form} n={counts[form]} busy={busy} onCancel={() => setForm(null)} onSave={save} />}
    </>
  );
}

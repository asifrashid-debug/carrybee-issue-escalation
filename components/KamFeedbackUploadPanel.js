'use client';
import { useEffect, useState } from 'react';
import { fmtN } from './cw/format';
import { FEEDBACK_OUTCOMES } from '../lib/feedback';
import { NEW_FEEDBACK_HEADER } from '../lib/kamFeedbackCsv.mjs';

// Admin & Masters → KAM Feedback (admin only).
// Step 1 downloads every issue still waiting for KAM feedback as a CSV.
// Step 2 uploads that file with the "New KAM Feedback" column filled in. Preview first;
// nothing is written until Apply. Rules: lib/kamFeedbackCsv.mjs, API: /api/admin/kam-feedback.
export default function KamFeedbackUploadPanel() {
  const [pending, setPending] = useState(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null); // 'export' | 'preview' | 'apply' | null
  const [msg, setMsg] = useState(null);
  const [result, setResult] = useState(null);

  async function loadCount() {
    try {
      const r = await fetch('/api/admin/kam-feedback?count=1', { cache: 'no-store' });
      const j = await r.json();
      if (r.ok) setPending(j.pending);
    } catch { /* the count is optional */ }
  }
  useEffect(() => { loadCount(); }, []);

  async function exportCsv() {
    setBusy('export'); setMsg(null);
    try {
      const r = await fetch('/api/admin/kam-feedback', { cache: 'no-store' });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
      const name = (r.headers.get('Content-Disposition') || '').match(/filename=([^;]+)/)?.[1] || 'pending-kam-feedback.csv';
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url; a.download = name; a.click();
      URL.revokeObjectURL(url);
      const n = Number(r.headers.get('X-Row-Count'));
      if (Number.isFinite(n)) setPending(n);
      setMsg({ kind: 'ok', text: `Downloaded ${name}${Number.isFinite(n) ? ` · ${fmtN(n)} pending issues` : ''}.` });
    } catch (e) {
      setMsg({ kind: 'bad', text: String(e.message || e) });
    } finally { setBusy(null); }
  }

  async function run(mode) {
    if (mode === 'apply') {
      const s = preview.summary;
      const ok = window.confirm(`Set KAM feedback on ${fmtN(s.toUpdate)} issues?\n\n${fmtN(s.willClose)} of them will be closed. Each change is written to the audit log and queued for the hub sheets.`);
      if (!ok) return;
    }
    setBusy(mode); setMsg(null); setResult(null);
    try {
      const f = new FormData();
      f.set('mode', mode);
      f.set('file', file);
      const r = await fetch('/api/admin/kam-feedback', { method: 'POST', body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { if (j.summary) setPreview(j); throw new Error(j.error || `HTTP ${r.status}`); }
      if (mode === 'preview') { setPreview(j); return; }
      setPreview(null); setResult(j);
      const parts = [`Updated ${fmtN(j.updated)} issues`, `${fmtN(j.closed)} closed`, `${fmtN(j.sheet_jobs)} hub sheet rows queued`];
      if (j.no_sheet) parts.push(`${fmtN(j.no_sheet)} have no hub sheet row`);
      if (j.failed_total) parts.push(`${fmtN(j.failed_total)} not updated`);
      const warn = j.audit_error || j.queue_error;
      setMsg({ kind: j.failed_total || warn ? 'bad' : 'ok', text: `${parts.join(' · ')}. The sheets update over the next few minutes.${j.audit_error ? ` Audit log error: ${j.audit_error}.` : ''}${j.queue_error ? ` Sheet queue error: ${j.queue_error}.` : ''}` });
      loadCount();
    } catch (e) {
      setMsg({ kind: 'bad', text: String(e.message || e) });
    } finally { setBusy(null); }
  }

  const s = preview?.summary;
  const skipped = preview?.skipped || [];
  const failed = result?.failed || [];

  return (
    <div className="stack" style={{ gap: 14, padding: 16 }}>
      <div className="card-h" style={{ marginBottom: 0 }}><div><h2>KAM feedback by CSV</h2><small>Admin only · for issues still waiting for KAM feedback</small></div></div>
      <p className="note" style={{ margin: 0 }}>Download the pending issues, fill in the <b>{NEW_FEEDBACK_HEADER}</b> column, and upload the file. Only issues that are still Pending are changed. Preview first; nothing is written until you apply.</p>

      <div>
        <p className="note" style={{ margin: '0 0 6px' }}><b>1. Download</b> · {pending == null ? 'counting pending issues…' : `${fmtN(pending)} issues are waiting for KAM feedback`}</p>
        <button type="button" className="btn" disabled={busy === 'export'} onClick={exportCsv}>{busy === 'export' ? 'Preparing…' : 'Download pending CSV'}</button>
      </div>

      <div className="stack" style={{ gap: 10 }}>
        <p className="note" style={{ margin: 0 }}><b>2. Upload</b> · accepted values: {FEEDBACK_OUTCOMES.join(' · ')}. Leave a cell blank to keep the issue Pending.</p>
        <div className="field"><label htmlFor="kamfb-file">Filled-in CSV file *</label><div className="fctl"><input id="kamfb-file" type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); setResult(null); setMsg(null); }} /></div></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={!!busy || !file} onClick={() => run('preview')}>{busy === 'preview' ? 'Working…' : 'Preview'}</button>
          <button type="button" className="btn bee" disabled={!!busy || !file || !s || s.toUpdate === 0} onClick={() => run('apply')}>{busy === 'apply' ? 'Applying…' : 'Apply to database and sheets'}</button>
        </div>
      </div>

      {msg && <div className={`box ${msg.kind === 'ok' ? 'box-ok' : 'box-bad'}`} role={msg.kind === 'ok' ? 'status' : 'alert'}>{msg.text}</div>}

      {s && (
        <div className="stack" style={{ gap: 10 }}>
          <div className="grid g4" style={{ gap: 10 }}>
            <div className="kpi"><div className="lab">Rows in file</div><div className="num">{fmtN(s.rowsInFile)}</div></div>
            <div className="kpi"><div className="lab">Will be updated</div><div className="num">{fmtN(s.toUpdate)}</div><div className="delta muted">{fmtN(s.willClose)} will be closed</div></div>
            <div className="kpi"><div className="lab">Left Pending</div><div className="num">{fmtN(s.leftPending)}</div><div className="delta muted">blank in the file</div></div>
            <div className="kpi"><div className="lab">Skipped</div><div className="num">{fmtN(s.skipped)}</div><div className="delta muted">see the reasons below</div></div>
          </div>
          {s.toUpdate > 0 && (
            <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
              <table className="tbl">
                <thead><tr><th>New KAM feedback</th><th>Issues</th></tr></thead>
                <tbody>{FEEDBACK_OUTCOMES.filter((o) => s.byOutcome[o]).map((o) => <tr key={o}><td>{o}</td><td>{fmtN(s.byOutcome[o])}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          {skipped.length > 0 && <ReasonTable title={`First ${fmtN(skipped.length)} of ${fmtN(preview.skipped_total)} skipped rows:`} rows={skipped} showLine />}
        </div>
      )}

      {failed.length > 0 && <ReasonTable title={`First ${fmtN(failed.length)} of ${fmtN(result.failed_total)} issues that were not updated:`} rows={failed} />}
    </div>
  );
}

function ReasonTable({ title, rows, showLine }) {
  return (
    <div>
      <p className="note" style={{ margin: '0 0 6px' }}>{title}</p>
      <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
        <table className="tbl">
          <thead><tr>{showLine && <th>File row</th>}<th>Issue ID</th><th>Reason</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={`${r.issue_id}-${i}`}>{showLine && <td>{r.line}</td>}<td className="mono">{r.issue_id || '—'}</td><td>{r.reason}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

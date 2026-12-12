'use client';
import { useEffect, useState } from 'react';
import { fmtN } from './cw/format';

// Admin & Masters → KAM Feedback (admin only). Download the issues still waiting for KAM feedback
// as a CSV, then upload it with the "New KAM Feedback" column filled in. Preview first; nothing is
// written until Apply. Rules: lib/kamFeedbackCsv.mjs. The API (/api/admin/kam-feedback) also words
// the confirm and result messages, which keeps this panel small in the client bundle.
const API = '/api/admin/kam-feedback';

export default function KamFeedbackUploadPanel() {
  const [info, setInfo] = useState(null); // { pending, accepted }
  const [file, setFile] = useState(null);
  const [res, setRes] = useState(null); // last answer from the API: a preview, an apply result or an error
  const [busy, setBusy] = useState(false);

  const loadInfo = () => fetch(`${API}?count=1`, { cache: 'no-store' }).then((r) => r.json()).then(setInfo).catch(() => {});
  useEffect(() => { loadInfo(); }, []);

  async function run(mode) {
    if (mode === 'apply' && !window.confirm(res.confirm)) return;
    setBusy(true);
    try {
      const f = new FormData();
      f.set('mode', mode);
      f.set('file', file);
      const r = await fetch(API, { method: 'POST', body: f });
      const j = await r.json().catch(() => ({}));
      setRes(r.ok ? j : { ...j, error: j.error || `HTTP ${r.status}` });
      if (j.mode === 'apply') loadInfo();
    } catch (e) {
      setRes({ error: String(e.message || e) });
    } finally { setBusy(false); }
  }

  const s = res?.mode === 'preview' ? res.summary : null;
  const bad = res?.error || res?.ok === false;
  const failed = res?.failed?.length > 0;
  const rows = (failed ? res.failed : res?.skipped) || [];

  return (
    <div className="stack" style={{ gap: 14, padding: 16 }}>
      <div className="card-h" style={{ marginBottom: 0 }}><div><h2>KAM feedback by CSV</h2><small>Admin only · {fmtN(info?.pending)} issues waiting for KAM feedback</small></div></div>
      <p className="note" style={{ margin: 0 }}>Download the pending issues, fill in the <b>New KAM Feedback</b> column and upload the file. Leave a cell blank to keep the issue Pending. Only issues that are still Pending are changed, and nothing is written until you apply.{info?.accepted && ` Accepted values: ${info.accepted.join(' · ')}.`}</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <a className="btn" href={API} download>Download pending CSV</a>
        <input type="file" accept=".csv,text/csv" aria-label="Filled-in CSV file" onChange={(e) => { setFile(e.target.files?.[0] || null); setRes(null); }} />
        <button type="button" className="btn" disabled={busy || !file} onClick={() => run('preview')}>Preview</button>
        <button type="button" className="btn bee" disabled={busy || !s?.toUpdate} onClick={() => run('apply')}>{busy ? 'Working…' : 'Apply to database and sheets'}</button>
      </div>
      {(res?.error || res?.message) && <div className={`box ${bad ? 'box-bad' : 'box-ok'}`} role={bad ? 'alert' : 'status'}>{res.error || res.message}</div>}
      {s && (
        <div className="grid g4" style={{ gap: 10 }}>
          {[['Rows in file', s.rowsInFile], ['Will be updated', s.toUpdate, `${fmtN(s.willClose)} will be closed`], ['Left Pending', s.leftPending, 'blank in the file'], ['Skipped', s.skipped, 'reasons below']].map(([lab, v, sub]) => (
            <div className="kpi" key={lab}><div className="lab">{lab}</div><div className="num">{fmtN(v)}</div>{sub && <div className="delta muted">{sub}</div>}</div>
          ))}
        </div>
      )}
      {s?.toUpdate > 0 && <Table head={['New KAM feedback', 'Issues']} rows={Object.entries(s.byOutcome).map(([o, v]) => [o, fmtN(v)])} />}
      {rows.length > 0 && (
        <>
          <p className="note" style={{ margin: 0 }}>{failed ? 'Not updated' : 'Skipped'}: first {fmtN(rows.length)} of {fmtN(failed ? res.failed_total : res.skipped_total)}</p>
          <Table head={['File row', 'Issue ID', 'Reason']} rows={rows.map((r) => [r.line, r.issue_id || '—', r.reason])} />
        </>
      )}
    </div>
  );
}

function Table({ head, rows }) {
  return (
    <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
      <table className="tbl">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

'use client';
import { useState } from 'react';
import { readUpload, checkRow, sampleCsv, referenceCsv, resultCsv, KAM_BULK_BATCH, KAM_BULK_MAX_ROWS, KAM_BULK_HEADERS } from '../lib/kamBulkUpload.mjs';

// KAM form → Bulk upload (team leads and CM leads only; the form shows the switch from lib/kamBulkUpload.mjs canBulkUpload).
// 1. Download the sample CSV (and the list of valid hubs and categories). 2. Choose the filled file: every row
// is checked here against the live lists. 3. Raise the rows that are ready: sent in batches to
// POST /api/escalations/bulk-upload, which raises each one with the form's own rules. The results can be downloaded.

function save(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export default function KamBulkUpload({ masters, onRaised }) {
  const [file, setFile] = useState(null);        // { name, rows: [{ line, body, errors }] }
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [results, setResults] = useState(null);  // [{ line, body, issue_id?, zone?, error?, duplicate_warning? }]
  const lists = { hubs: masters.hubs || [], categories: masters.categories || [] };
  const ready = file ? file.rows.filter((r) => r.errors.length === 0) : [];
  const bad = file ? file.rows.length - ready.length : 0;

  async function choose(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    setErr(''); setResults(null); setFile(null);
    if (!f) return;
    if (!/\.csv$/i.test(f.name)) { setErr('Choose a .csv file. In Excel or Google Sheets: File → Download / Save as → CSV.'); return; }
    const parsed = readUpload(await f.text());
    if (parsed.error) { setErr(parsed.error); return; }
    setFile({ name: f.name, rows: parsed.rows.map((r) => ({ ...r, errors: checkRow(r.body, lists) })) });
  }

  async function raise() {
    if (!ready.length || busy) return;
    if (!window.confirm(`Raise ${ready.length} KAM issue${ready.length === 1 ? '' : 's'} under your name?${bad ? `\n\n${bad} row${bad === 1 ? '' : 's'} with problems will be left out.` : ''}`)) return;
    setBusy(true); setDone(0); setErr('');
    const out = [];
    try {
      for (let i = 0; i < ready.length; i += KAM_BULK_BATCH) {
        const part = ready.slice(i, i + KAM_BULK_BATCH);
        const res = await fetch('/api/escalations/bulk-upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: part.map(({ line, body }) => ({ line, body })) }) });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `Upload failed (${res.status})`);
        const byLine = new Map(part.map((r) => [r.line, r.body]));
        out.push(...(j.results || []).map((r) => ({ ...r, body: byLine.get(r.line) })));
        setDone(out.length);
      }
    } catch (e) {
      setErr(`${e.message}. ${out.length} of ${ready.length} rows were sent before this; see the results below.`);
    }
    const skipped = file.rows.filter((r) => r.errors.length).map((r) => ({ line: r.line, body: r.body, error: r.errors.join(' ') }));
    const all = [...out, ...skipped].sort((a, b) => a.line - b.line);
    setResults(all);
    setBusy(false);
    const zones = [...new Set(out.filter((r) => r.issue_id).map((r) => r.zone).filter(Boolean))];
    if (zones.length) onRaised?.(zones);
  }

  const raised = results ? results.filter((r) => r.issue_id) : [];
  const shown = results || file?.rows || [];

  return (
    <div className="card rf-main kbu">
      <h2 className="kbu-h">Bulk upload KAM issues</h2>
      <p className="muted small">One row per issue, raised under your name exactly as the form does. Up to {KAM_BULK_MAX_ROWS} rows per file. Zone, priority and SLA are filled in by the tracker.</p>

      <ol className="kbu-steps">
        <li>
          <b>Download the sample CSV</b> and fill one row per issue. Keep the header row.
          <div className="kbu-do">
            <button type="button" className="btn" onClick={() => save('kam-bulk-upload-sample.csv', sampleCsv(lists))} disabled={!lists.hubs.length}>Sample CSV</button>
            <button type="button" className="btn" onClick={() => save('kam-hubs-and-categories.csv', referenceCsv(lists))} disabled={!lists.hubs.length} title="Every valid Concern Hub and category pair, and where each sub category sends the issue">Hubs &amp; categories list</button>
          </div>
          <details className="kbu-cols">
            <summary>Columns</summary>
            <ul>
              <li><b>Consignment ID</b>: required. For Pickup Request, a Consignment ID or a Merchant (or both).</li>
              <li><b>Concern Hub</b>: the hub name exactly as in the list.</li>
              <li><b>Issue Category</b> and <b>Issue Sub Category</b>: a pair from the list.</li>
              <li><b>Issue Details</b>: at least 20 characters.</li>
              <li><b>Merchant</b>: Pickup Request only (business ID or name).</li>
              <li><b>Send to HUB / IR / Central Sort / TNL</b>: Yes or No. Only for sub categories that let you choose; otherwise the sub category decides.</li>
              <li><b>Mail Subject</b>: optional, for issues sent to IR.</li>
            </ul>
            <small className="muted">Header row: {KAM_BULK_HEADERS.join(', ')}</small>
          </details>
        </li>
        <li>
          <b>Choose the filled file</b> (.csv). Every row is checked before anything is raised.
          <div className="kbu-do"><input type="file" accept=".csv,text/csv" onChange={choose} disabled={busy} aria-label="Choose the CSV file" /></div>
        </li>
        <li><b>Raise the rows that are ready.</b> Rows with a problem are left out; fix them and upload them again.</li>
      </ol>

      {err && <div className="box box-bad" role="alert">{err}</div>}

      {file && !results && (
        <div className={`box ${bad ? 'box-warn' : 'box-ok'}`} role="status">
          <b>{file.name}</b>: {ready.length} ready{bad ? ` · ${bad} with problems (shown below)` : ''}.
        </div>
      )}
      {results && (
        <div className={`box ${raised.length === results.length ? 'box-ok' : 'box-warn'}`} role="status">
          {raised.length} issue{raised.length === 1 ? '' : 's'} raised{results.length > raised.length ? ` · ${results.length - raised.length} not raised` : ''}.
          {' '}<button type="button" className="btn sm" onClick={() => save(`kam-bulk-upload-results-${new Date().toISOString().slice(0, 10)}.csv`, resultCsv(results))}>Download results</button>
          {' '}<a href="/">Go to Tracker →</a>
        </div>
      )}

      {shown.length > 0 && (
        <div className="kbu-wrap">
          <table className="kbu-table">
            <thead><tr><th>Row</th><th>Consignment</th><th>Hub</th><th>Category · Sub category</th><th>{results ? 'Result' : 'Check'}</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const problem = results ? (r.issue_id ? null : r.error) : (r.errors.length ? r.errors.join(' ') : null);
                return (
                  <tr key={r.line} className={problem ? 'bad' : ''}>
                    <td>{r.line}</td>
                    <td className="mono">{r.body?.consignment_id || r.body?.merchant_name || '—'}</td>
                    <td>{r.body?.concern_hub || '—'}</td>
                    <td>{[r.body?.issue_category, r.body?.issue_sub_category].filter(Boolean).join(' · ') || '—'}</td>
                    <td>{problem || (results ? <><b className="mono">{r.issue_id}</b>{r.duplicate_warning ? <small> · {r.duplicate_warning}</small> : null}</> : 'Ready')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {file && !results && (
        <div className="kbu-do end">
          <button type="button" className="btn" onClick={() => setFile(null)} disabled={busy}>Clear</button>
          <button type="button" className="submit rf-submit" onClick={raise} disabled={busy || !ready.length}>
            {busy ? `Raising… ${done} of ${ready.length}` : `Raise ${ready.length} issue${ready.length === 1 ? '' : 's'}`}
          </button>
        </div>
      )}
    </div>
  );
}

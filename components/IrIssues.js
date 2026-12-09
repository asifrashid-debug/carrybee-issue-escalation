'use client';
import { useEffect, useState } from 'react';
import { formatDhaka } from '../lib/time';
import { IR_KAM_STATUSES } from '../lib/irKamStatus.mjs';
import IrAnalytics from './IrAnalytics';
import TrackerCard from './TrackerCard';
import TrackerTable from './TrackerTable';
import KamFeedbackAction from './KamFeedbackAction';
import TeamTabs from './TeamTabs';
import TeamToolbar, { TeamPager, TeamTools } from './TeamToolbar';
import { PageTitle } from './cw/Tile';
import { fmtN } from './cw/format';
import { useTeamList } from './cw/useTeamList';
import IssueCardViewToggle, { useListLayout } from './IssueCardViewToggle';

// IR Issues tab: every escalation the KAM ticked for IR (route_ir), with the IR pick and resolve SLA.
// Laid out like the main tracker (redesign): view cards, filter chips, then a table (or the shared
// IssueCard through TrackerCard in the Cards and Compact layouts, and always on phones).
// Click a row or card to open the drawer. The KAM (raiser), their team lead or an admin sets the KAM Status there.
// Data: GET /api/escalations?route=ir. Visibility follows the same scope rules as the tracker.
const SLA_CLS = { 'Within SLA': 'sla-ok', Breached: 'sla-bad', Pending: 'muted small', 'No SLA set': 'muted small' };
const SLA_TONE = { 'Within SLA': 'good', Breached: 'bad' };
const SLA_SHORT = { 'Within SLA': 'on time', Breached: 'late', Pending: 'pending', 'No SLA set': '—' };

// The IR column in the table: IR status, then the pick and resolve SLA in one line.
function IrCell({ r }) {
  const worst = r.ir_resolve_sla === 'Breached' || r.ir_pick_sla === 'Breached' ? 'Breached' : r.ir_resolve_sla || r.ir_pick_sla;
  return (
    <span className="tt-2">
      <span>{r.ir_status || 'Open'}{r.ir_kam_status ? ` · ${r.ir_kam_status}` : ''}</span>
      <small className={SLA_TONE[worst] ? `tt-tone-${SLA_TONE[worst]}` : undefined} title={`IR pick SLA: ${r.ir_pick_sla || '—'} · IR resolve SLA: ${r.ir_resolve_sla || '—'}`}>Pick {SLA_SHORT[r.ir_pick_sla] || '—'} · Resolve {SLA_SHORT[r.ir_resolve_sla] || '—'}</small>
    </span>
  );
}

export default function IrIssues() {
  const t = useTeamList('ir');
  const [sel, setSel] = useState(null); // issue_id of the open drawer
  const [view, setView] = useState('issues'); // 'issues' (list) or 'analytics' (charts)
  const [cardView, setCardView] = useListLayout(); // 'table' | 'cards' | 'compact'

  const current = t.rows.find((r) => r.issue_id === sel) || null;

  // Replace one row after a save, so the card and the drawer show the stored value.
  function onSaved(updated) {
    t.setRows((list) => list.map((r) => (r.issue_id === updated.issue_id ? { ...r, ...updated } : r)));
  }

  return (
    <div className="trk-page trk">
      <div className="ph trk-head">
        <PageTitle icon="ir" tone="amber" kicker="IR · Issue resolution" title="IR Issues" sub="Issues the KAM sent to IR. Open one to set the KAM Status. Pick and resolve times come from the IR sheet." />
        {view === 'issues' && <TeamTools label="IR" t={t} />}
      </div>
      <TeamTabs value={view} onChange={setView} label="IR" />
      {t.err && <div className="err on" role="alert">{t.err}</div>}
      {view === 'analytics' ? (
        <IrAnalytics />
      ) : (
        <div className="trk-main">
          <TeamToolbar
            label="IR"
            t={t}
            right={<>
              <span aria-live="polite">Newest first · <b>{fmtN(t.count)}</b> IR issue{t.count === 1 ? '' : 's'}</span>
              <IssueCardViewToggle value={cardView} onChange={setCardView} withTable />
            </>}
          />
          {!t.loading && t.rows.length === 0 && !t.err && <div className="card muted">No IR issues match these filters.</div>}
          {cardView === 'table' ? (
            t.rows.length > 0 && (
              <TrackerTable
                label="IR issues"
                rows={t.rows}
                onOpen={setSel}
                extra={{ title: 'IR', render: (r) => <IrCell r={r} /> }}
                actions={(r) => (
                  <>
                    {r.drive_link && <a className="btn sm" href={r.drive_link} target="_blank" rel="noreferrer">Zip</a>}
                    <KamFeedbackAction issueId={r.issue_id} onChanged={t.reload} />
                  </>
                )}
              />
            )
          ) : (
            <div className="icard-list">
              {t.rows.map((r) => (
                <TrackerCard
                  key={r.issue_id}
                  e={r}
                  onOpen={setSel}
                  onKamFeedbackChanged={t.reload}
                  compact={cardView === 'compact'}
                  extraLines={[
                    { cls: 'muted small', text: `Mail subject: ${r.mail_subject || '—'}` },
                    { cls: 'muted small', text: `KAM status: ${r.ir_kam_status || '—'} · IR status: ${r.ir_status || 'Open'} · Assigned IR member: ${r.ir_assigned_member || '—'}` },
                    { cls: SLA_CLS[r.ir_pick_sla] || 'muted small', text: `IR pick SLA: ${r.ir_pick_sla || '—'}` },
                    { cls: SLA_CLS[r.ir_resolve_sla] || 'muted small', text: `IR resolve SLA: ${r.ir_resolve_sla || '—'}` },
                  ]}
                  footer={r.drive_link ? <a href={r.drive_link} target="_blank" rel="noreferrer">Open zip</a> : null}
                />
              ))}
            </div>
          )}
          <TeamPager t={t} />
        </div>
      )}
      {current && <IrDrawer key={current.issue_id} issue={current} onClose={() => setSel(null)} onSaved={onSaved} />}
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 12, color: 'var(--mut)', marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{children || '—'}</div>
    </div>
  );
}

// Side drawer for one IR issue. The server checks who may change the KAM Status (raiser, team lead, admin).
function IrDrawer({ issue: summary, onClose, onSaved }) {
  const [detail, setDetail] = useState(null);
  const [status, setStatus] = useState(summary.ir_kam_status || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);
  const [mail, setMail] = useState({ state: 'loading', messages: [], note: null, error: null });
  const d = { ...summary, ...(detail || {}) };

  // Full detail-only fields are loaded from the per-issue endpoint, not copied into every list row.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/escalations/${encodeURIComponent(summary.issue_id)}`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Could not load the issue details.');
        return j.data;
      })
      .then((data) => { if (!cancelled) { setDetail(data); setStatus(data.ir_kam_status || ''); } })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [summary.issue_id]);

  // Mails with this issue's subject line, from the mailbox (read-only).
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/ir/${encodeURIComponent(d.issue_id)}/mail`, { cache: 'no-store' })
      .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok) setMail({ state: 'error', messages: [], note: null, error: j.error || 'Could not load the mail.' });
        else setMail({ state: 'done', messages: j.messages || [], note: j.note || null, error: null });
      })
      .catch(() => { if (!cancelled) setMail({ state: 'error', messages: [], note: null, error: 'Could not load the mail.' }); });
    return () => { cancelled = true; };
  }, [d.issue_id]);

  async function save() {
    setErr(null); setMsg(null);
    if (!status) { setErr('Choose a KAM Status.'); return; }
    setBusy(true);
    const res = await fetch(`/api/ir/${encodeURIComponent(d.issue_id)}/kam-status`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res || !res.ok) { setErr(j.error || 'Could not save the KAM Status. Try again.'); return; }
    setMsg('KAM Status saved.');
    onSaved({ issue_id: d.issue_id, ir_kam_status: status });
  }

  const sectionTitle = { fontSize: 13, fontWeight: 700, margin: '18px 0 8px', color: 'var(--ink, #222)' };
  return (
    <div role="dialog" aria-modal="false" aria-label={`IR issue ${d.issue_id}`} style={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(460px, 100vw)', background: 'var(--card, #fff)', boxShadow: '-8px 0 24px rgba(0,0,0,.18)', zIndex: 60, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--line, #eee)' }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--mut)' }}>IR issue</div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>{d.issue_id}</div>
        </div>
        <button type="button" className="ibtn" onClick={onClose} aria-label="Close">Close</button>
      </div>
      <div style={{ padding: '4px 20px', overflowY: 'auto', flex: 1 }}>
        <div style={sectionTitle}>Issue</div>
        <Field label="Raised (Dhaka)">{formatDhaka(d.submitted_at)}</Field>
        <Field label="HUB · Zone">{[d.concern_hub, d.zone].filter(Boolean).join(' · ')}</Field>
        <Field label="Category">{[d.issue_category, d.issue_sub_category].filter(Boolean).join(' › ')}</Field>
        <Field label="Mail subject">{d.mail_subject}</Field>
        <Field label="Issue details">{d.issue_details}</Field>
        <Field label="Attachment">{d.drive_link ? <a href={d.drive_link} target="_blank" rel="noreferrer">Open zip</a> : null}</Field>

        <div style={sectionTitle}>IR progress</div>
        <Field label="Assigned IR member">{d.ir_assigned_member}</Field>
        <Field label="IR Status">{d.ir_status || 'Open'}</Field>
        <Field label="Feedback from IR">{d.ir_feedback}</Field>
        <Field label="Feedback from IR lead">{d.ir_lead_feedback}</Field>
        <Field label="IR Pick SLA">{d.ir_pick_sla}</Field>
        <Field label="IR Resolve SLA">{d.ir_resolve_sla}</Field>

        <div style={sectionTitle}>Mail</div>
        {!d.mail_subject && <div className="hint">No mail subject line was entered for this issue.</div>}
        {d.mail_subject && (
          <div className="hint" style={{ marginBottom: 8 }}>Subject: <b>{d.mail_subject}</b></div>
        )}
        {mail.state === 'loading' && d.mail_subject && <div className="hint">Loading mail…</div>}
        {mail.error && <div className="err on" role="alert">{mail.error}</div>}
        {mail.note && mail.state === 'done' && <div className="hint">{mail.note}</div>}
        {mail.messages.map((m) => (
          <div key={m.id} style={{ border: '1px solid var(--line, #e5e5e5)', borderRadius: 8, padding: 12, marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--mut)' }}>{m.date ? formatDhaka(m.date) : ''}</div>
            <div style={{ fontSize: 13, marginTop: 4 }}><b>From:</b> {m.from || '—'}</div>
            <div style={{ fontSize: 13 }}><b>To:</b> {m.to || '—'}</div>
            {m.cc && <div style={{ fontSize: 13 }}><b>Cc:</b> {m.cc}</div>}
            <div style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 8, maxHeight: 260, overflowY: 'auto' }}>
              {m.body || '(no text body)'}
            </div>
            {m.body_truncated && <div className="hint">Shown in part. The full mail is in Gmail.</div>}
            {m.attachments.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--mut)', marginBottom: 4 }}>Attachments</div>
                {m.attachments.map((a) => (
                  <div key={a.attachmentId} style={{ fontSize: 13, marginBottom: 2 }}>
                    <a href={`/api/ir/${encodeURIComponent(d.issue_id)}/mail/attachment?message=${encodeURIComponent(m.id)}&attachment=${encodeURIComponent(a.attachmentId)}`} download>{a.filename}</a>
                    {a.size ? <span className="hint"> · {Math.round(a.size / 1024)} KB</span> : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}

        <div style={sectionTitle}>KAM feedback</div>
        <label htmlFor="ir-kam-status" style={{ display: 'block', fontSize: 12, color: 'var(--mut)', marginBottom: 4 }}>KAM Status</label>
        <select id="ir-kam-status" value={status} onChange={(e) => setStatus(e.target.value)} disabled={busy} style={{ width: '100%', padding: '8px 10px', fontSize: 14 }}>
          <option value="">Choose a status…</option>
          {IR_KAM_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12 }}>
          <button type="button" className="submit" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save KAM Status'}</button>
          {msg && <span role="status" style={{ color: 'var(--good)', fontSize: 13 }}>{msg}</span>}
        </div>
        {err && <div className="err on" role="alert" style={{ marginTop: 12 }}>{err}</div>}
        <p className="hint" style={{ marginTop: 14 }}>Only the KAM who raised this issue, their team lead or an admin can change this. The value also updates the IR sheet.</p>
      </div>
    </div>
  );
}

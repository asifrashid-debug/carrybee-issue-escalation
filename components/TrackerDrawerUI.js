'use client';

// Building blocks for the Tracker issue drawer (redesign, Dec 2026). Styles: app/tracker-drawer.css.
// The Ops-KAM drawer keeps its own components in IssueDrawerUI.js.
import { useEffect, useRef, useState } from 'react';

const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

export function SpriteIcon({ name, className = 'ic' }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true"><use href={`#i-${name}`} /></svg>;
}

function Check() {
  return <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
}

// Full-height panel on the right. The whole panel scrolls; the round hide button sits on its left edge.
export function TrackerDrawerFrame({ open, onClose, labelledBy, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => ref.current?.querySelector('.td-close')?.focus(), 0);
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open, onClose]);

  return (
    <>
      <div className={`td-scrim ${open ? 'on' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside ref={ref} className={`td-drawer ${open ? 'on' : ''}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} aria-hidden={!open}>
        {open && (
          <>
            <button type="button" className="td-hide" onClick={onClose} aria-label="Hide issue view" title="Hide (Esc)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6" /></svg>
            </button>
            <div className="td-scroll">{children}</div>
          </>
        )}
      </aside>
    </>
  );
}

export function CopyId({ id }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: nothing to do */ }
  }
  return (
    <button type="button" className="td-id" onClick={copy} title="Copy issue ID">
      <span id="drawer-title">{id}</span>
      {copied ? <span className="td-id-ok">Copied</span> : (
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5h10" /></svg>
      )}
      <span className="sr-only">{copied ? 'Issue ID copied' : 'Copy issue ID'}</span>
    </button>
  );
}

export function CloseButton({ onClose }) {
  return (
    <button type="button" className="td-close" onClick={onClose} aria-label="Close issue view" title="Close (Esc)">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      <span className="td-close-txt">Close</span>
      <kbd>Esc</kbd>
    </button>
  );
}

// tone: bad | warn | calm | good
export function NextBanner({ tone, title, detail, actionLabel, onAction, disabled }) {
  return (
    <div className={`td-next ${tone}`}>
      <svg className="td-next-mark" viewBox="0 0 46 48" aria-hidden="true">
        <circle cx="23" cy="25" r="21" className="sh" />
        <circle cx="23" cy="23" r="20" className="fc" />
        <ellipse cx="17" cy="13" rx="9" ry="4.5" fill="#fff" opacity=".4" />
        {tone === 'good' || tone === 'calm'
          ? <path d="M15 23.5l5.5 5.5L31 18.5" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          : <path d="M23 12v13M23 31v1" stroke="#fff" strokeWidth="4" strokeLinecap="round" />}
      </svg>
      <div className="td-next-copy">
        <b>{title}</b>
        {detail && <span>{detail}</span>}
      </div>
      {actionLabel && (
        <button type="button" className="td-dark-btn" onClick={onAction} disabled={disabled}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" /></svg>
          {actionLabel}
        </button>
      )}
    </div>
  );
}

// steps: [{ label, meta, state: done | late | current | upcoming, icon }]
export function Progress({ steps }) {
  return (
    <ol className="td-steps" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s.label} className={s.state} aria-current={s.state === 'current' || s.state === 'late' ? 'step' : undefined}>
          {i < steps.length - 1 && <span className={`td-step-bar ${s.state === 'done' ? (steps[i + 1].state === 'late' ? 'to-late' : 'done') : ''}`} aria-hidden="true" />}
          <span className="td-step-dot">{s.state === 'done' ? <Check /> : <SpriteIcon name={s.icon} />}</span>
          <b>{s.label}</b>
          <span className="td-step-meta">{s.meta}</span>
        </li>
      ))}
    </ol>
  );
}

// tone: bad | warn | info | good | idle. frac: 0..1 of the ring filled.
export function Clock({ label, value, meta, frac, tone }) {
  const f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  return (
    <div className={`td-panel td-clock ${tone}`}>
      <div className="td-ring" aria-hidden="true">
        <svg viewBox="0 0 54 54">
          <circle cx="27" cy="27" r={RING_R} className="trk" />
          {f > 0 && <circle cx="27" cy="27" r={RING_R} className="val" strokeDasharray={`${(f * RING_C).toFixed(1)} ${RING_C.toFixed(1)}`} transform="rotate(-90 27 27)" />}
        </svg>
        <svg className="td-ring-ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      </div>
      <div className="td-clock-copy">
        <span>{label}</span>
        <b>{value}</b>
        {meta && <small>{meta}</small>}
      </div>
    </div>
  );
}

export function Panel({ title, icon, tone, className = '', children, id }) {
  return (
    <section className={`td-panel ${className}`.trim()} id={id}>
      {title && <h3 className="td-panel-h">{title}</h3>}
      {children}
    </section>
  );
}

const TAG = { done: 'Done', due: 'Due now', late: 'Late', wait: 'Waiting', locked: 'Locked', hidden: 'Not needed' };

// One row of the Activity timeline. state: done | due | late | wait | locked | hidden
export function Act({ id, state, icon, title, meta, tag, action, children }) {
  return (
    <li id={id} className={`td-act ${state}`}>
      <div className="td-act-rail" aria-hidden="true">
        <span className="td-act-ic">{state === 'done' ? <Check /> : <SpriteIcon name={icon} />}</span>
        <span className="td-act-line" />
      </div>
      <div className="td-act-main">
        <div className="td-act-top">
          <div className="td-act-copy">
            <b>{title}</b>
            {meta && <span>{meta}</span>}
          </div>
          <span className="td-tag">{tag || TAG[state] || ''}</span>
        </div>
        {children}
        {action && <div className="td-act-do">{action}</div>}
      </div>
    </li>
  );
}

export function PropRows({ rows }) {
  return (
    <dl className="td-props">
      {rows.map((r) => (
        <div key={r.label}>
          <span className="td-prop-ic" aria-hidden="true"><SpriteIcon name={r.icon} /></span>
          <dt>{r.label}</dt>
          <dd className={r.mono ? 'mono' : ''}>{r.value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Person({ name, role, tone = 'blue' }) {
  const initials = String(name || '?')
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || '?';
  return (
    <div className="td-person">
      <span className={`td-av ${tone}`} aria-hidden="true">{initials}</span>
      <div><b>{name || '—'}</b><span>{role}</span></div>
    </div>
  );
}

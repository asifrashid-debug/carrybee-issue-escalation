'use client';

import { useEffect, useRef } from 'react';

export function DrawerFrame({ open, onClose, labelledBy, children, className = '' }) {
  const drawerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => drawerRef.current?.querySelector('.id-close')?.focus(), 0);
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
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
      <div className={`id-scrim ${open ? 'on' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside
        ref={drawerRef}
        className={`id-drawer ${open ? 'on' : ''} ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-hidden={!open}
      >
        {open && children}
      </aside>
    </>
  );
}

export function DrawerTopBar({ issueId, children, onClose }) {
  return (
    <div className="id-topbar">
      <div className="id-topbar-main">
        <span className="id-issue-id" id={issueId ? 'drawer-title' : undefined}>{issueId}</span>
        {children}
      </div>
      <button type="button" className="id-close" onClick={onClose} aria-label="Close issue details">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  );
}

export function DrawerHero({ title, subtitle, meta, children }) {
  return (
    <div className="id-hero">
      <h2>{title}</h2>
      {subtitle && <p className="id-hero-sub">{subtitle}</p>}
      {meta && <p className="id-hero-meta">{meta}</p>}
      {children}
    </div>
  );
}

export function DrawerStepper({ steps }) {
  return (
    <ol className="id-stepper" aria-label="Issue progress">
      {steps.map((step, index) => (
        <li key={step.label} className={step.state || 'upcoming'} aria-current={step.state === 'current' ? 'step' : undefined}>
          <span className="id-step-dot" aria-hidden="true" />
          <span>{step.label}</span>
          {index < steps.length - 1 && <span className="id-step-line" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}

export function SlaStrip({ items }) {
  return (
    <div className="id-sla-strip">
      {items.map((item) => (
        <div key={item.label} className="id-sla-item">
          <span className="id-label">{item.label}</span>
          <strong className={item.tone || ''} title={item.value}>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

export function NextAction({ title, detail, tone = 'warn', actionLabel, onAction, disabled, helperLabel }) {
  return (
    <div className={`id-next ${tone}`}>
      <span className="id-next-icon" aria-hidden="true">!</span>
      <div className="id-next-copy">
        <span className="id-label">Next action</span>
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </div>
      {actionLabel && (
        <button type="button" className="id-next-action" onClick={onAction} disabled={disabled}>
          {actionLabel}
        </button>
      )}
      {helperLabel && !actionLabel && <span className="id-next-helper">{helperLabel}</span>}
    </div>
  );
}

export function DrawerTabs({ tabs, active, onChange, aside }) {
  return (
    <div className="id-tabs-wrap">
      <div className="id-tabs" role="tablist" aria-label="Issue details sections">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active === tab.key}
            className={active === tab.key ? 'on' : ''}
            onClick={() => onChange(tab.key)}
          >
            {tab.label}
            {tab.count != null && <span>{tab.count}</span>}
          </button>
        ))}
      </div>
      {aside && <span className="id-tabs-aside">{aside}</span>}
    </div>
  );
}

export function DrawerContent({ children, tabKey }) {
  return (
    <div className="id-content" role="tabpanel" key={tabKey}>
      {children}
    </div>
  );
}

export function DrawerFooter({ note, children }) {
  return (
    <div className="id-footer">
      {note && <div className="id-footer-note">{note}</div>}
      <div className="id-footer-actions">{children}</div>
    </div>
  );
}

export function SectionTitle({ children, action }) {
  return (
    <div className="id-section-title">
      <span className="id-label">{children}</span>
      {action}
    </div>
  );
}

export function InfoCard({ title, children, className = '' }) {
  return (
    <section className={`id-info-card ${className}`.trim()}>
      {title && <SectionTitle>{title}</SectionTitle>}
      {children}
    </section>
  );
}

export function DetailRows({ rows }) {
  return (
    <dl className="id-detail-rows">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd className={row.tone || ''}>{row.value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Avatar({ name, tone = 'yellow' }) {
  const initials = String(name || '?')
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || '?';
  return <span className={`id-avatar ${tone}`} aria-hidden="true">{initials}</span>;
}

export function ActivityItem({ title, meta, time, tone = 'neutral' }) {
  return (
    <li className={`id-activity-item ${tone}`}>
      <span className="id-activity-dot" aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        {meta && <small>{meta}</small>}
      </div>
      {time && <time>{time}</time>}
    </li>
  );
}

export function StatusPill({ children, tone = 'neutral' }) {
  return <span className={`id-status-pill ${tone}`}>{children}</span>;
}

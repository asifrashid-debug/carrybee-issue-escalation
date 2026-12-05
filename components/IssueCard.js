'use client';

import KamFeedbackAction from './KamFeedbackAction';

function RoutingPeople({ routing }) {
  if (!routing?.raisedBy || !routing?.assignedTo) return null;
  return (
    <div className="icard-routing" aria-label="Issue routing">
      <div className="icard-route-person">
        <span className="avatar">{routing.raisedBy.initials}</span>
        <span><small>Raised by</small><strong title={routing.raisedBy.email || undefined}>{routing.raisedBy.name}</strong><em>{routing.raisedBy.label}</em></span>
      </div>
      <div className="icard-route-person assigned">
        <span className="avatar">{routing.assignedTo.initials}</span>
        <span><small>Assigned to</small><strong title={routing.assignedTo.email || undefined}>{routing.assignedTo.name}</strong><em>{routing.assignedTo.label}</em></span>
      </div>
    </div>
  );
}

// Shared issue-card shell for all operational tracker lists.
// Comfortable cards lead with the next action; compact cards keep the queue scannable.
export default function IssueCard({
  issueId,
  title,
  subtitle,
  meta,
  priority,
  status,
  tags = [],
  urgency,
  nextAction,
  facts = [],
  latestUpdate,
  update,
  // ISO time of the update the viewer already saw in the drawer — an update at or before this is not "new".
  seenUpdateAt,
  extraLines = [],
  footer = null,
  owner,
  routing = null,
  ageLabel,
  progress,
  compact = false,
  onOpen,
  leading,
  tools,
  kamFeedbackAction = false,
  onKamFeedbackChanged,
  // Optional card-specific action. Undefined keeps the default Open action;
  // null removes it; a node replaces it (for example Ops-KAM's Pick issue).
  cardAction,
  className = '',
  style,
}) {
  const open = () => onOpen?.(issueId);
  const stop = (event) => event.stopPropagation();
  const defaultAction = kamFeedbackAction
    ? <KamFeedbackAction issueId={issueId} onChanged={onKamFeedbackChanged} />
    : <span className="btn primary icard-open">Open <span aria-hidden="true">→</span></span>;
  const primaryAction = cardAction !== undefined ? cardAction : defaultAction;
  const onKeyDown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };
  const highlighted = !!update?.recent && !(seenUpdateAt && update.at && seenUpdateAt >= update.at);
  const rootClassName = `icard${compact ? ' icard-compact' : ''}${routing ? ' icard-routed' : ''}${urgency?.tone ? ` icard-${urgency.tone}` : ''}${highlighted ? ' icard-updated' : ''}${leading ? '' : ' icard-no-leading'} ${className}`.trim();
  const updateBadge = highlighted ? (
    <span className="icard-update-badge" title={`${update.label} · ${update.at}`}>
      <span aria-hidden="true" /> New · {update.label}
    </span>
  ) : null;

  if (compact) {
    return (
      <article
        className={rootClassName}
        role="button"
        tabIndex={0}
        aria-label={`Open issue ${issueId}`}
        onClick={open}
        onKeyDown={onKeyDown}
        style={style}
      >
        {leading && <div className="icard-leading" onClick={stop} onKeyDown={stop}>{leading}</div>}
        <div className="icard-compact-main">
          <div className="icard-topline">
            <div className="icard-badges">
              {updateBadge}
              {priority && <span className={`pill ${priority.tone || 'p-res'}`}>{priority.label}</span>}
              {status && <span className={`pill ${status.tone || 'p-res'}`}>{status.label}</span>}
              {tags.map((tag) => <span key={tag.label} className={tag.className || 'muted small'}>{tag.label}</span>)}
            </div>
          </div>
          <div className="icard-compact-heading">
            <span className="mono icard-id">{issueId}</span>
            <h3>{title}</h3>
            {subtitle && <span className="icard-subtitle">{subtitle}</span>}
          </div>
          {meta && <div className="icard-meta">{meta}</div>}
          <RoutingPeople routing={routing} />
          {extraLines.length > 0 && <div className="icard-details">{extraLines.map((line, index) => <div key={index} className={line.cls}>{line.text}</div>)}</div>}
          {footer && <div className="icard-details" onClick={stop} onKeyDown={stop}>{footer}</div>}
        </div>
        <div className="icard-compact-status">
          {urgency && <span className={`icard-urgency tone-${urgency.tone || 'neutral'}`}>{urgency.label}</span>}
          {nextAction && <strong>{nextAction.title}</strong>}
        </div>
        <div className="icard-compact-actions" onClick={stop} onKeyDown={stop}>
          {tools}
          {primaryAction}
        </div>
      </article>
    );
  }

  return (
    <article
      className={rootClassName}
      role="button"
      tabIndex={0}
      aria-label={`Open issue ${issueId}`}
      onClick={open}
      onKeyDown={onKeyDown}
      style={style}
    >
      {leading && <div className="icard-leading" onClick={stop} onKeyDown={stop}>{leading}</div>}
      <div className="icard-body">
        <div className="icard-topline">
          <div className="icard-badges">
            {priority && <span className={`pill ${priority.tone || 'p-res'}`}>{priority.label}</span>}
            {status && <span className={`pill ${status.tone || 'p-res'}`}>{status.label}</span>}
            {tags.map((tag) => <span key={tag.label} className={tag.className || 'muted small'}>{tag.label}</span>)}
            {updateBadge}
          </div>
          {urgency && <span className={`icard-urgency tone-${urgency.tone || 'neutral'}`}>{urgency.label}</span>}
        </div>

        <div className="icard-heading">
          <div className="icard-idrow">
            <span className="mono icard-id">{issueId}</span>
            {ageLabel && <span className="icard-age">{ageLabel}</span>}
          </div>
          <h3>{title}</h3>
          {subtitle && <div className="icard-subtitle">{subtitle}</div>}
        </div>

        {meta && <div className="icard-meta">{meta}</div>}
        <RoutingPeople routing={routing} />

        {nextAction && (
          <div className={`icard-next tone-${nextAction.tone || 'neutral'}`}>
            <div className="icard-next-copy">
              <span className="icard-next-label">{nextAction.label || 'Next action'}</span>
              <strong>{nextAction.title}</strong>
              {nextAction.detail && <span className="icard-next-detail">{nextAction.detail}</span>}
            </div>
            <span className="icard-next-arrow" aria-hidden="true">→</span>
          </div>
        )}

        {facts.length > 0 && (
          <div className="icard-facts">
            {facts.map((fact) => (
              <div key={fact.label} className="icard-fact">
                <span>{fact.label}</span>
                <strong className={fact.tone || ''} title={fact.value}>{fact.value}</strong>
              </div>
            ))}
          </div>
        )}

        {latestUpdate && (
          <div className="icard-update">
            <span>Latest update</span>
            <p>{latestUpdate}</p>
          </div>
        )}

        {extraLines.length > 0 && (
          <div className="icard-details">
            <span>Details</span>
            <div>{extraLines.map((line, index) => <div key={index} className={line.cls}>{line.text}</div>)}</div>
          </div>
        )}

        {footer && <div className="icard-details" onClick={stop} onKeyDown={stop}><span>Attachment</span><div>{footer}</div></div>}

        {progress && (
          <div className="icard-progress" aria-hidden="true">
            <i style={{ width: `${progress.pct}%`, background: progress.color }} />
          </div>
        )}
      </div>

      <div className="icard-side">
        {tools && <div className="icard-tools" onClick={stop} onKeyDown={stop}>{tools}</div>}
        {owner && !routing && (
          <div className="icard-owner">
            <span className="avatar" title={owner.label || owner.name}>{owner.initials}</span>
            <span>
              <small>{owner.label || 'Owner'}</small>
              <b>{owner.name || '—'}</b>
            </span>
          </div>
        )}
        {primaryAction}
      </div>
    </article>
  );
}

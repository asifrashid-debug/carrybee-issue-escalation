const SHAPES = {
  tracker: { cards: 4, rows: 5, side: true },
  analytics: { cards: 4, rows: 0, side: false },
  dashboard: { cards: 4, rows: 3, side: true },
  team: { cards: 3, rows: 5, side: false },
  form: { cards: 0, rows: 0, side: false },
};

function Bar({ className = '' }) {
  return <span className={`route-skeleton__bar ${className}`} aria-hidden="true" />;
}

export default function RouteLoadingSkeleton({ variant = 'tracker' }) {
  const shape = SHAPES[variant] || SHAPES.tracker;
  return (
    <div className={`route-skeleton route-skeleton--${variant}`} role="status" aria-label="Loading page content" aria-busy="true">
      <div className="route-skeleton__header">
        <div className="route-skeleton__heading">
          <Bar className="route-skeleton__kicker" />
          <Bar className="route-skeleton__title" />
          <Bar className="route-skeleton__subtitle" />
        </div>
        <div className="route-skeleton__tools"><Bar /><Bar /></div>
      </div>
      {variant === 'form' ? (
        <div className="route-skeleton__form">
          {Array.from({ length: 7 }, (_, i) => <div className="route-skeleton__field" key={i}><Bar className="route-skeleton__label" /><Bar className="route-skeleton__input" /></div>)}
          <Bar className="route-skeleton__button" />
        </div>
      ) : (
        <>
          <div className="route-skeleton__cards" style={{ '--skeleton-card-count': shape.cards }}>
            {Array.from({ length: shape.cards }, (_, i) => <div className="route-skeleton__card" key={i}><Bar className="route-skeleton__short" /><Bar className="route-skeleton__value" /><Bar className="route-skeleton__short" /></div>)}
          </div>
          <div className={`route-skeleton__content${shape.side ? ' has-side' : ''}`}>
            <div className="route-skeleton__panel">
              {variant === 'analytics' ? <div className="route-skeleton__chart"><Bar /><Bar /><Bar /><Bar /></div> : null}
              {Array.from({ length: shape.rows }, (_, i) => <div className="route-skeleton__row" key={i}><Bar className="route-skeleton__row-id" /><div><Bar className="route-skeleton__row-main" /><Bar className="route-skeleton__row-sub" /></div><Bar className="route-skeleton__row-pill" /></div>)}
            </div>
            {shape.side && <div className="route-skeleton__panel route-skeleton__aside"><Bar className="route-skeleton__short" /><Bar className="route-skeleton__chart" /><Bar className="route-skeleton__short" /></div>}
            {variant === 'analytics' && <div className="route-skeleton__panel route-skeleton__wide-chart"><Bar className="route-skeleton__short" /><Bar className="route-skeleton__chart" /></div>}
          </div>
        </>
      )}
      <span className="route-skeleton__sr-only">Loading</span>
    </div>
  );
}

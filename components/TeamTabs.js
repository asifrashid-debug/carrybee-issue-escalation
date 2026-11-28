'use client';

// Two views inside each team tab (IR, Central Sort, TNL): Issues (the tracker cards) and Analytics (the charts).
// Only one view shows at a time, so the cards and the charts never stack on top of each other.
export const TEAM_VIEWS = [
  { id: 'issues', label: 'Issues' },
  { id: 'analytics', label: 'Analytics' },
];

export default function TeamTabs({ value, onChange, label }) {
  return (
    <div className="tabs" role="tablist" aria-label={`${label} views`} style={{ marginLeft: 0, alignSelf: 'flex-start' }}>
      {TEAM_VIEWS.map((v) => {
        const on = value === v.id;
        return (
          <button key={v.id} type="button" role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={() => onChange(v.id)}>
            {v.label}
          </button>
        );
      })}
    </div>
  );
}

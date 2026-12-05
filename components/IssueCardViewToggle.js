'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'cb-issue-card-view';

export function useIssueCardView() {
  const [value, setValue] = useState('cards');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'cards' || saved === 'compact') setValue(saved);
    } catch {
      // Storage can be unavailable in private browsing; the default still works.
    }
  }, []);

  const change = (next) => {
    setValue(next);
    try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* no-op */ }
  };

  return [value, change];
}

export default function IssueCardViewToggle({ value, onChange }) {
  return (
    <div className="icard-view-toggle" role="group" aria-label="Issue card view">
      <button
        type="button"
        className={value === 'cards' ? 'on' : ''}
        aria-pressed={value === 'cards'}
        onClick={() => onChange('cards')}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="14" height="5" rx="1.5" /><rect x="3" y="12" width="14" height="5" rx="1.5" /></svg>
        Cards
      </button>
      <button
        type="button"
        className={value === 'compact' ? 'on' : ''}
        aria-pressed={value === 'compact'}
        onClick={() => onChange('compact')}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14" /></svg>
        Compact
      </button>
    </div>
  );
}

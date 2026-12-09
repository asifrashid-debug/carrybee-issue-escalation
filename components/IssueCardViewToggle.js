'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'cb-issue-card-view';
// Escalation lists (Tracker, IR, Central Sort, TNL) also offer a table, and start on it.
// They keep their own key, so a saved "Cards" on Ops-KAM does not hide the table there.
const LAYOUT_KEY = 'cb-list-layout';
const LAYOUTS = ['table', 'cards', 'compact'];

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

// Table, Cards or Compact for an escalation list. Phones never get the table: it needs about
// 1,000px, so below 760px the list shows cards whatever was chosen (the choice is kept for desktop).
export function useListLayout() {
  const [value, setValue] = useState('table');
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LAYOUT_KEY);
      if (LAYOUTS.includes(saved)) setValue(saved);
    } catch { /* default stays */ }
    const mq = window.matchMedia('(max-width: 760px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const change = (next) => {
    setValue(next);
    try { window.localStorage.setItem(LAYOUT_KEY, next); } catch { /* no-op */ }
  };

  const shown = narrow && value === 'table' ? 'cards' : value;
  return [shown, change, { chosen: value, narrow }];
}

export default function IssueCardViewToggle({ value, onChange, withTable = false }) {
  return (
    <div className="icard-view-toggle" role="group" aria-label={withTable ? 'List layout' : 'Issue card view'}>
      {withTable && (
        <button
          type="button"
          className={`ivt-table${value === 'table' ? ' on' : ''}`}
          aria-pressed={value === 'table'}
          onClick={() => onChange('table')}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3.5" width="14" height="13" rx="1.5" /><path d="M3 8h14M3 12.3h14M8 8v8.5" /></svg>
          Table
        </button>
      )}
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

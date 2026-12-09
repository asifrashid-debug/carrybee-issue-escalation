'use client';
import { useEffect, useState } from 'react';
import DateRangeFilter from './cw/DateRangeFilter';
import ViewCards, { FilterChip } from './cw/ViewCards';
import { fmtN } from './cw/format';
import { teamQueueOptions, teamFilterCount, TEAM_OPS_STATUSES, TEAM_VIEW_CARDS, TEAM_ZONES } from '../lib/teamTracker.mjs';

// The list controls for an IR, Central Sort or TNL tab, laid out like the main tracker (redesign):
// TeamTools sits in the page header (search, date range, Refresh, Export); TeamToolbar puts the view
// cards and the filter chips above the list; TeamPager goes under it.
// t: the object returned by useTeamList(route).

export function TeamTools({ label, t }) {
  const [exportOpen, setExportOpen] = useState(false);
  const { f, update, loading, reloadAll, exporting, exportRows } = t;

  // Close the export menu on Escape.
  useEffect(() => {
    if (!exportOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setExportOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [exportOpen]);

  return (
    <div className="trk-tools">
      <label className="search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          placeholder="Search issue ID, consignment or merchant"
          aria-label={`Search ${label} issues`}
          value={f.search}
          onChange={(e) => update({ search: e.target.value })}
          style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }}
        />
      </label>
      <DateRangeFilter />
      <button type="button" className="btn" onClick={reloadAll} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
      <div style={{ position: 'relative' }}>
        <button type="button" className="btn" aria-haspopup="menu" aria-expanded={exportOpen} disabled={exporting} onClick={() => setExportOpen((o) => !o)}>
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" /></svg>
          {exporting ? 'Exporting…' : 'Export'}
        </button>
        {exportOpen && (
          <div role="menu" className="card" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 170, padding: 6 }}>
            <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); exportRows('csv'); }}>CSV</button>
            <button type="button" role="menuitem" className="btn" style={{ width: '100%', justifyContent: 'flex-start', border: 0 }} onClick={() => { setExportOpen(false); exportRows('xls'); }}>Excel (XML)</button>
          </div>
        )}
      </div>
    </div>
  );
}

// View cards, then one row of filter chips. right: the count and layout toggle, at the row's end.
export default function TeamToolbar({ label, t, right = null }) {
  const { f, update, clearSelects, user, counts } = t;
  const cards = TEAM_VIEW_CARDS.map((c) => ({ ...c, n: counts?.[c.key] }));
  const queue = teamQueueOptions(user.role).map((c) => ({ value: c.key, label: c.label }));
  const queueValue = queue.some((o) => o.value === f.view) ? f.view : '';
  const cardValue = cards.some((c) => c.key === f.view) ? f.view : '';
  const anyFilter = !!(f.zone || teamFilterCount(f));

  return (
    <>
      <ViewCards items={cards} value={cardValue} onChange={(key) => update({ view: key })} label={`${label} views`} />
      <div className="trk-filters" role="group" aria-label={`${label} filters`}>
        <FilterChip icon="team" label="Queue" allLabel="From the cards" value={queueValue} onChange={(v) => update({ view: v || 'all' })} options={queue} />
        <FilterChip icon="zone" label="Zone" value={f.zone} onChange={(v) => update({ zone: v })} options={TEAM_ZONES.map((z) => ({ value: z, label: z }))} />
        <FilterChip icon="breach" label="Priority" value={f.prio} onChange={(v) => update({ prio: v })} options={[{ value: 'P1', label: 'P1 · Critical' }, { value: 'P2', label: 'P2 · Urgent' }, { value: 'P3', label: 'P3 · Regular' }]} />
        <FilterChip icon="feedback" label="Channel" value={f.channel} onChange={(v) => update({ channel: v })} options={[{ value: 'KAM', label: 'KAM' }, { value: 'MX', label: 'MX' }]} />
        <FilterChip icon="audit" label="Issue status" allLabel="Any" value={f.istat} onChange={(v) => update({ istat: v })} options={['Open', 'Reopened', 'Resolved', 'Closed'].map((s) => ({ value: s, label: s }))} />
        <FilterChip icon="layers" label="Ops status" allLabel="Any" value={f.ostat} onChange={(v) => update({ ostat: v })} options={TEAM_OPS_STATUSES.map((s) => ({ value: s, label: s }))} />
        {anyFilter && <button type="button" className="fchip-clear" onClick={() => { clearSelects(); update({ zone: '' }); }}>Clear filters</button>}
        {right && <div className="trk-count">{right}</div>}
      </div>
    </>
  );
}

// Previous / Next under the list, same as the main tracker.
export function TeamPager({ t }) {
  const { f, count, pages, setPage } = t;
  const from = count ? (f.page - 1) * 20 + 1 : 0;
  const to = Math.min(count, f.page * 20);
  return (
    <div className="pagebar trk-pager">
      <span aria-live="polite" className="muted small">{count ? `Showing ${from}–${to} of ${fmtN(count)} issues` : '0 issues'}</span>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="btn sm" disabled={f.page <= 1} onClick={() => setPage(Math.max(1, f.page - 1))}>← Previous</button>
        <span className="small">Page {f.page} of {pages}</span>
        <button type="button" className="btn sm" disabled={f.page >= pages} onClick={() => setPage(Math.min(pages, f.page + 1))}>Next →</button>
      </div>
    </div>
  );
}

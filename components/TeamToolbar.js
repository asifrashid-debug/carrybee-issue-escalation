'use client';
import { useEffect, useState } from 'react';
import DateRangeFilter from './cw/DateRangeFilter';
import { fmtN } from './cw/format';
import { teamViewChips, teamFilterCount, TEAM_OPS_STATUSES, TEAM_ZONES } from '../lib/teamTracker.mjs';

// The list controls for an IR, Central Sort or TNL tab. Same controls as the main tracker:
// date range, search, Filters panel, Refresh, Export (CSV or Excel), view chips and zone chips.
// t: the object returned by useTeamList(route).
export default function TeamToolbar({ label, t }) {
  const [panel, setPanel] = useState(null); // null | 'filters'
  const [exportOpen, setExportOpen] = useState(false);
  const { f, update, clearSelects, user, loading, reload, exporting, exportRows } = t;
  const chips = teamViewChips(user.role);
  const activeKey = f.zone ? f.zone : f.view;
  const filters = teamFilterCount(f);

  // Close the export menu on Escape.
  useEffect(() => {
    if (!exportOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setExportOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [exportOpen]);

  function chooseView(key) { update({ zone: '', view: key }); }
  function chooseZone(z) { update({ zone: f.zone === z ? '' : z, view: 'all' }); }

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <DateRangeFilter />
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
        <button type="button" className="btn" aria-expanded={panel === 'filters'} onClick={() => setPanel(panel === 'filters' ? null : 'filters')}>
          Filters{filters ? ` (${filters})` : ''}
        </button>
        <button type="button" className="btn" onClick={reload} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
        <div style={{ position: 'relative' }}>
          <button type="button" className="btn primary" aria-haspopup="menu" aria-expanded={exportOpen} disabled={exporting} onClick={() => setExportOpen((o) => !o)}>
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

      {panel === 'filters' && (
        <div className="card" style={{ marginBottom: 12 }}>
          <div className="grid g4" role="group" aria-label={`${label} filters`}>
            <div><label className="flabel" htmlFor={`${label}-prio`}>Priority</label><div className="fctl"><select id={`${label}-prio`} value={f.prio} onChange={(e) => update({ prio: e.target.value })}><option value="">All priorities</option><option value="P1">P1 · Critical</option><option value="P2">P2 · Urgent</option><option value="P3">P3 · Regular</option></select></div></div>
            <div><label className="flabel" htmlFor={`${label}-channel`}>Channel</label><div className="fctl"><select id={`${label}-channel`} value={f.channel} onChange={(e) => update({ channel: e.target.value })}><option value="">All channels</option><option value="KAM">KAM</option><option value="MX">MX</option></select></div></div>
            <div><label className="flabel" htmlFor={`${label}-istat`}>Issue status</label><div className="fctl"><select id={`${label}-istat`} value={f.istat} onChange={(e) => update({ istat: e.target.value })}><option value="">Any</option><option>Open</option><option>Reopened</option><option>Resolved</option><option>Closed</option></select></div></div>
            <div><label className="flabel" htmlFor={`${label}-ostat`}>Ops status</label><div className="fctl"><select id={`${label}-ostat`} value={f.ostat} onChange={(e) => update({ ostat: e.target.value })}><option value="">Any</option>{TEAM_OPS_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></div></div>
            <div style={{ gridColumn: '1 / -1' }}><button type="button" className="btn" onClick={clearSelects}>Clear filters</button></div>
          </div>
        </div>
      )}

      <div className="chips" role="group" aria-label={`${label} views`} style={{ marginBottom: 12 }}>
        {chips.map((c) => (
          <button key={c.key} type="button" className={`chip ${activeKey === c.key ? 'on' : ''}`} aria-pressed={activeKey === c.key} onClick={() => chooseView(c.key)}>
            {c.label}
          </button>
        ))}
        {TEAM_ZONES.map((z) => (
          <button key={z} type="button" className={`chip ${f.zone === z ? 'on' : ''}`} aria-pressed={f.zone === z} onClick={() => chooseZone(z)}>
            {z} zone
          </button>
        ))}
      </div>
    </div>
  );
}

// Previous / Next under the list, same as the main tracker.
export function TeamPager({ t }) {
  const { f, count, pages, setPage } = t;
  const from = count ? (f.page - 1) * 20 + 1 : 0;
  const to = Math.min(count, f.page * 20);
  return (
    <div className="pagebar" style={{ padding: '12px 4px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <span aria-live="polite" className="muted small">{count ? `Showing ${from}–${to} of ${fmtN(count)} issues` : '0 issues'}</span>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="btn sm" disabled={f.page <= 1} onClick={() => setPage(Math.max(1, f.page - 1))}>Previous</button>
        <span className="small">Page {f.page} of {pages}</span>
        <button type="button" className="btn sm" disabled={f.page >= pages} onClick={() => setPage(Math.min(pages, f.page + 1))}>Next</button>
      </div>
    </div>
  );
}

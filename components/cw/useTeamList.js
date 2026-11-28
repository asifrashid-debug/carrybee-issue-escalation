'use client';
import { useCallback, useEffect, useState } from 'react';
import { useDateRange } from './useDateRange';
import { useVisibleInterval } from './useVisibleInterval';
import { getMe } from './meClient';
import { buildTeamQuery, TEAM_PAGE, TEAM_ZONES, toCsv, toSpreadsheetML } from '../../lib/teamTracker.mjs';

// List state for one team tab (IR, Central Sort, TNL). Same filters and views as the main tracker.
// route: 'ir' | 'central_sort' | 'tnl'. Every change of a filter goes back to page 1.
// Refreshes every 60 seconds while the tab is visible, like the main tracker.
const START = { zone: '', view: 'all', search: '', prio: '', channel: '', istat: '', ostat: '', page: 1 };

export function useTeamList(route) {
  const { range, ready } = useDateRange();
  const [f, setF] = useState(START);
  const [rows, setRows] = useState([]);
  const [count, setCount] = useState(0);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [me, setMe] = useState(null);

  useEffect(() => { getMe().then(setMe).catch(() => {}); }, []);

  // Set one or more filter values and go back to page 1.
  const update = useCallback((patch) => setF((cur) => ({ ...cur, ...patch, page: 'page' in patch ? patch.page : 1 })), []);
  const setPage = useCallback((p) => setF((cur) => ({ ...cur, page: p })), []);
  const clearSelects = useCallback(() => setF((cur) => ({ ...cur, prio: '', channel: '', istat: '', ostat: '', page: 1 })), []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch(`/api/escalations?${buildTeamQuery({ ...f, route, from: range.from, to: range.to })}`, { cache: 'no-store' })
        .then((r) => r.json());
      if (j.error) throw new Error(j.error);
      setRows(j.data || []);
      setCount(j.count ?? (j.data || []).length);
      setErr(null);
    } catch (e) {
      setErr(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, [f, route, range.from, range.to]);

  // Changing the date range also goes back to page 1.
  useEffect(() => { setF((cur) => (cur.page === 1 ? cur : { ...cur, page: 1 })); }, [range.from, range.to]);

  useEffect(() => { if (ready) load(); }, [ready, load]);
  useVisibleInterval(() => { if (ready) load(); }, 60000);

  // Export: every page of the current filters, up to 1,000 rows (same limit as the main tracker).
  async function exportRows(kind) {
    setExporting(true);
    setErr(null);
    try {
      const out = [];
      for (let p = 1; p <= 10; p++) {
        const j = await fetch(`/api/escalations?${buildTeamQuery({ ...f, route, from: range.from, to: range.to, page: p }, { pageSize: 100 })}`, { cache: 'no-store' }).then((r) => r.json());
        if (j.error) throw new Error(j.error);
        out.push(...(j.data || []));
        if ((j.data || []).length < 100) break;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      if (kind === 'csv') download(`${route}-issues-${stamp}.csv`, toCsv(out), 'text/csv');
      else download(`${route}-issues-${stamp}.xml`, toSpreadsheetML(out), 'application/vnd.ms-excel');
      if (out.length >= 1000) setErr('Export stopped at 1,000 rows. Narrow the filters to get the rest.');
    } catch (e) {
      setErr(`Export failed: ${e.message || e}`);
    } finally {
      setExporting(false);
    }
  }

  return {
    f, update, setPage, clearSelects, zones: TEAM_ZONES,
    rows, setRows, count, err, loading, reload: load,
    pages: Math.max(1, Math.ceil(count / TEAM_PAGE)),
    user: me || { email: '', role: '—' },
    exporting, exportRows,
  };
}

function download(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

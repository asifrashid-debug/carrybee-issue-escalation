'use client';
import { useVisibleInterval } from './cw/useVisibleInterval';
import { useDateRange } from './cw/useDateRange';
import { useCallback, useEffect, useRef, useState } from 'react';

// Live data only. Generated sample figures are not shown on any tracker page.
export function useAnalytics(view, segment) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  // Ignore responses from superseded requests so a slow earlier response cannot overwrite a newer one.
  const latest = useRef(0);
  const { range, ready } = useDateRange();
  const { from, to } = range;
  const load = useCallback(async () => {
    if (!ready) return;
    const id = ++latest.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      if (view) qs.set('view', view);
      if (segment && segment !== 'all') qs.set('segment', segment);
      const r = await fetch(`/api/analytics?${qs}`, { cache: 'no-store' });
      const j = await r.json();
      if (id !== latest.current) return;
      if (!r.ok) throw new Error(j.error || 'Failed to load analytics');
      setData({ ...j, _mode: 'live' });
      setError(null);
    } catch (e) {
      if (id !== latest.current) return;
      setError(String(e.message || e));
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [ready, from, to, view, segment]);

  useEffect(() => { load(); }, [load]);
  useVisibleInterval(load, 60000);

  return { data, error, loading, reload: load };
}

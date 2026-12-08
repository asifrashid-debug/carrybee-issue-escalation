'use client';
import { useCallback, useEffect, useState } from 'react';
import { useVisibleInterval } from './cw/useVisibleInterval';
import { parseSeenMap, trackerSeenKey, withSeen, layerFingerprint, hasLayerResponse } from '../lib/trackerBadge.mjs';

const EVENT = 'cb-tracker-seen';
const POLL_MS = 120000; // also refreshes at once on markTrackerSeen (EVENT)

function readSeen(viewer) {
  try {
    const key = trackerSeenKey(viewer);
    const raw = localStorage.getItem(key);
    const seen = parseSeenMap(raw);
    const pruned = JSON.stringify(seen);
    if (raw !== pruned) localStorage.setItem(key, pruned);
    return seen;
  } catch (e) {
    return {};
  }
}

// Called by the Tracker drawer when an issue loads. Records the issue's current layer-response fingerprint for this viewer.
export function markTrackerSeen(viewerEmail, esc) {
  if (!viewerEmail || !esc?.issue_id || !hasLayerResponse(esc)) return;
  try {
    const key = trackerSeenKey(viewerEmail);
    const next = withSeen(readSeen(viewerEmail), esc.issue_id, layerFingerprint(esc));
    localStorage.setItem(key, JSON.stringify(next));
  } catch (e) {
    return; // storage unavailable: the issue stays counted
  }
  window.dispatchEvent(new Event(EVENT));
}

// Header badge for the Tracker tab: unseen MX issues with a layer response that name this viewer.
// Separate from the Ops-KAM badge. Refreshes every 2 minutes and after markTrackerSeen.
export function useTrackerBadge(enabled, viewerEmail) {
  const [count, setCount] = useState(0);

  const load = useCallback(async () => {
    if (!enabled || !viewerEmail) return;
    try {
      const r = await fetch('/api/tracker-badge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seen: readSeen(viewerEmail) }),
        cache: 'no-store',
      });
      if (!r.ok) return;
      const d = await r.json();
      setCount(Math.max(0, Number(d.count) || 0));
    } catch (e) {
      /* offline: keep the last count */
    }
  }, [enabled, viewerEmail]);

  useVisibleInterval(load, POLL_MS, enabled);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return undefined;
    }
    load();
    window.addEventListener(EVENT, load);
    return () => window.removeEventListener(EVENT, load);
  }, [enabled, load]);

  return count;
}

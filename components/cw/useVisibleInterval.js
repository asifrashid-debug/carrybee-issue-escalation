'use client';
import { useEffect, useRef } from 'react';

// Shared "last user activity" clock for every poller on the page. A tab left open but untouched
// (a screen nobody is using) should not keep hitting the API every 30–60 seconds all day.
export const IDLE_AFTER_MS = 10 * 60 * 1000; // no pointer/key/scroll/touch for 10 minutes = idle
export const IDLE_POLL_MS = 5 * 60 * 1000;   // while idle, each poller runs at most every 5 minutes
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];
let lastActivity = Date.now();
let listening = false;
const wakeListeners = new Set();

function onActivity() {
  const wasIdle = Date.now() - lastActivity >= IDLE_AFTER_MS;
  lastActivity = Date.now();
  if (wasIdle) wakeListeners.forEach((fn) => fn());
}
function ensureActivityTracking() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true, capture: true }));
}

// Pure rule, exported for tests: the effective wait between runs for a poller with base interval ms.
export function effectiveInterval(ms, idleForMs) {
  return idleForMs >= IDLE_AFTER_MS ? Math.max(ms, IDLE_POLL_MS) : ms;
}

// Runs fn every ms while the tab is visible, so background tabs stop polling.
// When the tab comes back and the last run is older than ms, it runs once straight away.
// After 10 minutes without user activity it slows to once every 5 minutes, and the first
// activity after that runs it straight away again (if the last run is older than ms).
// Local-only timers that make no request (the header clock, countdowns) pass
// { slowWhenIdle: false } so a screen left open still shows the right time.
export function useVisibleInterval(fn, ms, enabled = true, { slowWhenIdle = true } = {}) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return undefined;
    ensureActivityTracking();
    let last = Date.now();
    const run = () => { last = Date.now(); ref.current(); };
    // Check often, run when this poller's (idle-adjusted) interval has passed.
    const tick = Math.min(ms, 15000);
    const t = setInterval(() => {
      if (document.hidden) return;
      const wait = slowWhenIdle ? effectiveInterval(ms, Date.now() - lastActivity) : ms;
      if (Date.now() - last >= wait) run();
    }, tick);
    const catchUp = () => { if (!document.hidden && Date.now() - last >= ms) run(); };
    document.addEventListener('visibilitychange', catchUp);
    wakeListeners.add(catchUp);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', catchUp);
      wakeListeners.delete(catchUp);
    };
  }, [ms, enabled, slowWhenIdle]);
}

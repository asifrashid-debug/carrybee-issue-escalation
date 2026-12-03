// Short-lived, per-process cache for the Ops Issues list. The PATCH route clears
// it after a successful mutation; the client also asks for a fresh read after a
// save so a different serverless instance cannot serve the pre-save list.
const CACHE_MS = 20000;
const CACHE_MAX_VIEWERS = 200;
const CACHE_KEY = Symbol.for('carrybee.opsIssuesCache');

// globalThis keeps GET and PATCH on the same cache even when Next bundles the
// shared module into each route separately.
const cache = globalThis[CACHE_KEY] || (globalThis[CACHE_KEY] = new Map());

export const OPS_ISSUES_CACHE_MS = CACHE_MS;
export const OPS_ISSUES_CACHE_MAX_VIEWERS = CACHE_MAX_VIEWERS;

export function getOpsIssuesCache(key, now = Date.now()) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (now - hit.at >= CACHE_MS) {
    cache.delete(key);
    return null;
  }
  return hit.rows;
}

export function setOpsIssuesCache(key, rows, now = Date.now()) {
  if (!cache.has(key) && cache.size >= CACHE_MAX_VIEWERS) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { at: now, rows });
}

// A mutation can affect the named KAM, CM queues and admins, so clear every
// viewer rather than trying to duplicate the visibility rules here.
export function invalidateOpsIssuesCache(key = null) {
  if (key) cache.delete(key);
  else cache.clear();
}

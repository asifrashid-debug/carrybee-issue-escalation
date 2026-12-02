// Outbound request deadlines are environment-configurable; background jobs default to a longer window.
export function configuredTimeout(env, key, fallback) {
  const value = Number(env?.[key]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export const OUTBOUND_API_TIMEOUT_MS = configuredTimeout(process.env, 'OUTBOUND_API_TIMEOUT_MS', 15_000);
export const BACKGROUND_API_TIMEOUT_MS = configuredTimeout(process.env, 'BACKGROUND_API_TIMEOUT_MS', 60_000);

export async function fetchWithTimeout(input, init = {}, { timeoutMs = OUTBOUND_API_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Outbound request timed out', 'TimeoutError')), timeoutMs);
  const upstream = init.signal;
  const abortFromUpstream = () => controller.abort(upstream.reason);
  if (upstream?.aborted) abortFromUpstream();
  else upstream?.addEventListener('abort', abortFromUpstream, { once: true });
  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    upstream?.removeEventListener('abort', abortFromUpstream);
  }
}

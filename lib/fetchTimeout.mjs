// Outbound request deadlines are environment-configurable; background jobs default to a longer window.
export function configuredTimeout(env, key, fallback) {
  const value = Number(env?.[key]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export const OUTBOUND_API_TIMEOUT_MS = configuredTimeout(process.env, 'OUTBOUND_API_TIMEOUT_MS', 15_000);
export const BACKGROUND_API_TIMEOUT_MS = configuredTimeout(process.env, 'BACKGROUND_API_TIMEOUT_MS', 60_000);

export async function fetchWithTimeout(input, init = {}, { timeoutMs = OUTBOUND_API_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timeoutError = new DOMException('Outbound request timed out', 'TimeoutError');
  const timer = setTimeout(() => controller.abort(timeoutError), timeoutMs);
  const upstream = init.signal;
  const abortFromUpstream = () => controller.abort(upstream.reason);
  if (upstream?.aborted) abortFromUpstream();
  else upstream?.addEventListener('abort', abortFromUpstream, { once: true });

  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(controller.signal.reason || new DOMException('Request aborted', 'AbortError'));
    controller.signal.addEventListener('abort', onAbort, { once: true });
    if (controller.signal.aborted) onAbort();
  });
  try {
    // Race also enforces the deadline for fetch implementations that ignore AbortSignal.
    return await Promise.race([Promise.resolve().then(() => fetchImpl(input, { ...init, signal: controller.signal })), aborted]);
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', onAbort);
    upstream?.removeEventListener('abort', abortFromUpstream);
  }
}

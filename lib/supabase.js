import { createClient } from '@supabase/supabase-js';
import { BACKGROUND_API_TIMEOUT_MS, OUTBOUND_API_TIMEOUT_MS, fetchWithTimeout } from './fetchTimeout.mjs';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Next.js 14 caches GET fetch() by default. supabase-js uses fetch, so without this,
// reads (masters, escalations, webhook lookups) can return stale rows after a DB change.
const noStoreFetch = (timeoutMs) => (input, init = {}) => fetchWithTimeout(input, { ...init, cache: 'no-store' }, { timeoutMs });

export function supabaseAnon({ timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!url || !anon) throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL / ANON_KEY');
  return createClient(url, anon, { global: { fetch: noStoreFetch(timeoutMs) } });
}
export function supabaseAdmin({ timeoutMs = OUTBOUND_API_TIMEOUT_MS } = {}) {
  if (!url || !service) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, service, { auth: { persistSession: false }, global: { fetch: noStoreFetch(timeoutMs) } });
}

export { BACKGROUND_API_TIMEOUT_MS };

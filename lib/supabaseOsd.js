import { createClient } from '@supabase/supabase-js';

const noStoreFetch = (input, init = {}) => fetch(input, { ...init, cache: 'no-store' });

// Separate server-only client for the OSD-only Supabase project. Never fall back to the
// existing app database: a missing OSD secret should fail closed rather than write there.
export function supabaseOsdAdmin() {
  const url = process.env.OSD_SUPABASE_URL;
  const serviceRole = process.env.OSD_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRole) throw new Error('Missing OSD_SUPABASE_URL / OSD_SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, serviceRole, {
    auth: { persistSession: false },
    global: { fetch: noStoreFetch },
  });
}

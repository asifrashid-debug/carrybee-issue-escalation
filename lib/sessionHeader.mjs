// Verified-session hand-off from middleware to route handlers.
//
// middleware.js already verifies the Supabase session (auth.getUser) and loads the users_roles row
// (cached 60 s). Without this hand-off every API route repeated both: a second network call to
// Supabase Auth plus a second users_roles query on every request and every poll.
//
// Trust model: middleware deletes any incoming SESSION_HEADER on every matched request before it
// sets its own, so a browser cannot supply this header. Routes fall back to the full check when
// the header is missing. Pure module: works in the Edge and Node runtimes, no Buffer.
export const SESSION_HEADER = 'x-cb-session';

const FIELDS = ['email', 'role', 'teams', 'zone', 'region', 'display_name'];

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Encodes an active users_roles row. Returns null for a missing/inactive row (no header is sent).
export function encodeSessionRow(row) {
  if (!row || row.is_active === false || typeof row.email !== 'string' || !row.email || typeof row.role !== 'string' || !row.role) return null;
  const out = {};
  for (const k of FIELDS) out[k] = row[k] ?? null;
  out.email = row.email.toLowerCase();
  if (!Array.isArray(out.teams)) out.teams = [];
  return toBase64Url(JSON.stringify(out));
}

// Decodes the header back to the session shape getSessionUser returns, or null when invalid.
export function decodeSessionRow(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const row = JSON.parse(fromBase64Url(value));
    if (!row || typeof row.email !== 'string' || !row.email || typeof row.role !== 'string' || !row.role) return null;
    const out = {};
    for (const k of FIELDS) out[k] = row[k] ?? null;
    if (!Array.isArray(out.teams)) out.teams = [];
    return { ...out, is_active: true, email: row.email.toLowerCase() };
  } catch {
    return null;
  }
}

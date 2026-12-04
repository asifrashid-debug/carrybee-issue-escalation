import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { canOpenTab, tabForPath, tabsFor } from './lib/access';
import { fetchWithTimeout } from './lib/fetchTimeout.mjs';
import { roleLookupForMiddleware } from './lib/roleLookup.mjs';

// Everything except the sign-in page, auth endpoints, the sheet webhooks (secret-checked), the MX CRM API (API-key checked in the route) and static assets needs a session.
// Routes that check their own bearer secret are public, because Vercel cron and the Apps Script triggers send that header, not a session:
//   /api/cron/*                    the daily report (CRON_SECRET)
//   /api/sync/divisions            division sheet polling (DIVISION_SYNC_SECRET)
//   /api/divisions/feed            the Apps Script DB -> sheet feed (DIVISION_SYNC_SECRET)
//   /api/divisions/refresh         blank-cell refresh planner (DIVISION_SYNC_SECRET)
//   /api/webhook/division-sheet    the Apps Script sheet -> DB write-back (DIVISION_SYNC_SECRET)
// /api/sync/* is deliberately NOT public as a prefix: health, ops-issues and reconcile are called with a session.
arena/b0af6070-carrybee-issue-escalation
const PUBLIC_PREFIXES = ['/login', '/mobile-qa', '/api/auth/', '/api/webhook/sheet', '/api/webhook/sheet-mirror', '/api/webhook/division-sheet', '/api/mx/', '/api/import/legacy', '/api/cron/', '/api/sync/divisions', '/api/divisions/feed', '/api/divisions/refresh', '/_next/', '/carrybee-logo.png', '/logo-light.png', '/logo-dark.png', '/logo-light-sm.webp', '/logo-dark-sm.webp', '/favicon.ico', '/manifest.webmanifest', '/sw.js', '/icons/'];
=======
const PUBLIC_PREFIXES = ['/login', '/api/auth/', '/api/webhook/sheet', '/api/webhook/sheet-mirror', '/api/webhook/division-sheet', '/api/mx/', '/api/import/legacy', '/api/web-vitals', '/api/cron/', '/api/sync/divisions', '/api/divisions/feed', '/api/divisions/refresh', '/_next/', '/carrybee-logo.png', '/logo-light.png', '/logo-dark.png', '/logo-light-sm.webp', '/logo-dark-sm.webp', '/favicon.ico', '/manifest.webmanifest', '/sw.js', '/icons/'];
main
// Signed-in users of any role may call these (the header reads /api/me to build the nav).
const ANY_ROLE_API = ['/api/me'];

// Role of the signed-in user, from users_roles (active rows). Server-side only.
// Cached per instance for 60 seconds, so every request does not make a database call. A role change or
// deactivation can take up to 60 seconds to apply.
const ROLE_TTL = 60000;
const roleCache = new Map();
async function roleFor(email) {
  const hit = roleCache.get(email);
  if (hit && Date.now() - hit.at < ROLE_TTL) return hit.role;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/users_roles?select=role&is_active=eq.true&email=eq.${encodeURIComponent(email)}`;
  const r = await fetchWithTimeout(url, { headers: { apikey: key, Authorization: `Bearer ${key}` }, cache: 'no-store' });
  if (!r.ok) throw new Error(`role lookup returned HTTP ${r.status}`);
  const rows = await r.json();
  const role = rows?.[0]?.role || null;
  if (roleCache.size > 500) roleCache.clear();
  roleCache.set(email, { role, at: Date.now() });
  return role;
}

export async function middleware(req) {
  const { pathname } = req.nextUrl;
  // Cron routes authenticate with CRON_SECRET inside the route. Bypass session auth
  // entirely so a scheduler request can never be redirected or rejected by middleware.
  if (pathname.startsWith('/api/cron/')) return NextResponse.next();
  // Static files need no session check: skip the auth call for them.
  if (pathname.startsWith('/icons/') || ['/favicon.ico', '/manifest.webmanifest', '/sw.js', '/carrybee-logo.png', '/logo-light.png', '/logo-dark.png', '/logo-light-sm.webp', '/logo-dark-sm.webp'].includes(pathname)) return NextResponse.next();
  const res = NextResponse.next({ request: req });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL, (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY), {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (cookiesToSet) => cookiesToSet.forEach(({ name, value, options }) => {
        req.cookies.set(name, value);
        res.cookies.set(name, value, options);
      }),
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p))) return res;
  if (!user) {
    if (pathname.startsWith('/api/')) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    const login = req.nextUrl.clone();
    login.pathname = '/login';
    login.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + req.nextUrl.search)}`;
    return NextResponse.redirect(login);
  }
  const roleResult = await roleLookupForMiddleware(
    () => roleFor((user.email || '').toLowerCase()),
    (body, init) => NextResponse.json(body, init),
  );
  if (roleResult.response) {
    console.error('Role lookup unavailable:', roleResult.cause?.message || roleResult.cause);
    return roleResult.response;
  }
  const role = roleResult.role;

  // API guard: a signed-in user must have a role with at least one tab. Routes also check ownership and visibility.
  if (pathname.startsWith('/api/')) {
    if (ANY_ROLE_API.includes(pathname)) return res;
    if (!role || tabsFor(role).length === 0) return NextResponse.json({ error: 'Your role cannot use the tracker' }, { status: 403 });
    return res;
  }

  // Page guard. Roles with no tabs (management, regional_lead, hub_ops) land on /no-access, not '/' (that would loop).
  if (pathname === '/no-access') return res;
  if (!role) return NextResponse.redirect(new URL('/login', req.url));
  if (tabsFor(role).length === 0) return NextResponse.redirect(new URL('/no-access', req.url));
  const tab = tabForPath(pathname);
  if (tab && !canOpenTab(role, tab)) return NextResponse.redirect(new URL('/', req.url));
  return res;
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] };

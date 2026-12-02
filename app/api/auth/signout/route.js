import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';

export const dynamic = 'force-dynamic';

// Server-side sign-out. Clears the Supabase auth cookies on the server so the
// browser never needs the Supabase JS client just to sign out — that keeps the
// ~243 KB Supabase chunk off every page (it is only needed on /login).
// Idempotent: signing out when already signed out still returns ok.
export async function POST() {
  const store = await cookies();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL, (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY), {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => list.forEach(({ name, value, options }) => store.set(name, value, options)),
    },
  });
  await sb.auth.signOut();
  return NextResponse.json({ ok: true });
}

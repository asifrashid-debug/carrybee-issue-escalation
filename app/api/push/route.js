import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { requireUser } from '../../../lib/session';
import { validSubscription } from '../../../lib/push.mjs';
export const dynamic = 'force-dynamic';

// GET: the public VAPID key the browser needs to subscribe. Public by design; null until the env var is set.
export async function GET() {
  const auth = await requireUser(); if (auth.response) return auth.response;
  return NextResponse.json({ publicKey: process.env.VAPID_PUBLIC_KEY || null });
}

// POST { subscription }: save this browser or installed app for the signed-in user.
// The same endpoint can move to another user on a shared device; the latest sign-in wins.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const body = await req.json().catch(() => ({}));
  const sub = body && body.subscription;
  if (!validSubscription(sub)) return NextResponse.json({ error: 'Invalid subscription' }, { status: 400 });
  const sb = supabaseAdmin();
  const now = new Date().toISOString();
  const { error } = await sb.from('push_subscriptions').upsert({
    endpoint: sub.endpoint,
    p256dh: sub.keys.p256dh,
    auth: sub.keys.auth,
    user_email: session.email,
    user_agent: String(req.headers.get('user-agent') || '').slice(0, 300),
    last_seen_at: now,
  }, { onConflict: 'endpoint' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

// DELETE { endpoint }: turn alerts off on this device. Only the signed-in user's own rows.
export async function DELETE(req) {
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const body = await req.json().catch(() => ({}));
  const endpoint = String(body.endpoint || '');
  if (!endpoint.startsWith('https://')) return NextResponse.json({ error: 'Invalid endpoint' }, { status: 400 });
  const sb = supabaseAdmin();
  const { error } = await sb.from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_email', session.email);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const ALLOWED_METRICS = new Set(['CLS', 'FCP', 'INP', 'LCP', 'TTFB', 'FID']);
const ALLOWED_RATINGS = new Set(['good', 'needs-improvement', 'poor']);
const ALLOWED_NAVIGATION = new Set(['navigate', 'reload', 'back-forward', 'back-forward-cache', 'prerender', 'restore']);

export async function POST(req) {
  const contentLength = Number(req.headers.get('content-length') || 0);
  if (contentLength > 4096) return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 });
  }
  const { name, value, rating, id, navigationType, pathname } = body || {};
  if (!ALLOWED_METRICS.has(name) || !Number.isFinite(value) || value < 0 || value > 10_000_000
    || !ALLOWED_RATINGS.has(rating) || typeof id !== 'string' || id.length > 128
    || !ALLOWED_NAVIGATION.has(navigationType) || typeof pathname !== 'string'
    || pathname.length > 256 || !pathname.startsWith('/') || pathname.startsWith('//')) {
    return NextResponse.json({ error: 'Invalid Web Vitals metric.' }, { status: 400 });
  }
  // One compact structured log per browser metric; the hosting log sink can aggregate by name/path/rating.
  console.info('[web-vitals]', JSON.stringify({ name, value, rating, id, navigationType, pathname, at: new Date().toISOString() }));
  return new Response(null, { status: 204 });
}

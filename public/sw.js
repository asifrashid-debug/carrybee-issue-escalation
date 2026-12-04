// CarryBee tracker service worker. Live app/API data is never served from cache.
// Cache-first for static assets; immutable fingerprinted Next assets are never refetched in the background.
const STATIC_CACHE = 'cb-static-v3';
const MAX_NEXT_STATIC_CACHE_ENTRIES = 100;
const STATIC_FILES = new Set([
  '/favicon.ico', '/manifest.webmanifest', '/logo-light.png', '/logo-dark.png',
  '/logo-light-sm.webp', '/logo-dark-sm.webp', '/carrybee-logo.png',
]);
const FINGERPRINTED_ASSET = /(?:^|[._-])[a-z0-9_-]{8,}(?=[._-]|$)/i;

self.addEventListener('install', () => self.skipWaiting());
async function pruneNextStaticEntries(cache) {
  const requests = await cache.keys();
  const nextStatic = requests.filter((request) => new URL(request.url).pathname.startsWith('/_next/static/'));
  const excess = nextStatic.length - MAX_NEXT_STATIC_CACHE_ENTRIES;
  if (excess > 0) await Promise.all(nextStatic.slice(0, excess).map((request) => cache.delete(request)));
}

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith('cb-static-') && name !== STATIC_CACHE).map((name) => caches.delete(name)));
  const current = await caches.open(STATIC_CACHE);
  await pruneNextStaticEntries(current);
  await self.clients.claim();
})()));

function isStaticAsset(request, url) {
  return request.method === 'GET' && url.origin === self.location.origin
    && (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/') || STATIC_FILES.has(url.pathname));
}

function isFingerprintImmutable(url) {
  if (!url.pathname.startsWith('/_next/static/')) return false;
  const filename = url.pathname.slice(url.pathname.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
  return FINGERPRINTED_ASSET.test(filename);
}

async function fetchAndCache(request, cache) {
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    await pruneNextStaticEntries(cache);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (!isStaticAsset(request, url)) return;

  const cachePromise = caches.open(STATIC_CACHE);
  const cachedPromise = cachePromise.then((cache) => cache.match(request));
  // Register this while the fetch event is active. Only cached, non-fingerprinted files
  // get a background revalidation; cache misses are fetched by respondWith below.
  if (!isFingerprintImmutable(url)) {
    event.waitUntil(Promise.all([cachePromise, cachedPromise]).then(([cache, cached]) =>
      cached ? fetchAndCache(request, cache) : undefined,
    ).catch(() => {}));
  }
  event.respondWith((async () => {
    const cache = await cachePromise;
    const cached = await cachedPromise;
    if (cached) return cached;
    try { return await fetchAndCache(request, cache); }
    catch { return new Response('', { status: 503, statusText: 'Static asset unavailable' }); }
  })());
});

// A Web Push arrived (phone or desktop, app open or closed). Show it at once.
// If the tracker is open and focused, the page already chimes and refreshes the bell, so no second popup is shown.
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'CarryBee tracker', body: event.data ? event.data.text() : '' }; }
    const title = data.title || 'CarryBee tracker';
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) c.postMessage({ type: 'cb-push', title });
    if (all.some((c) => c.focused)) return;
    await self.registration.showNotification(title, {
      body: data.body || '',
      tag: data.tag || 'cb-notice',
      icon: '/icons/app-icon-192.png',
      badge: '/icons/app-icon-192.png',
      renotify: false,
      data: { url: data.url || '/' },
    });
  })());
});

// Tapping an OS notification focuses the open tracker tab (or opens one) on the issue.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        if ('navigate' in c) await c.navigate(url);
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

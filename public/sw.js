// CarryBee tracker service worker. Required for Chrome's install prompt, for OS notifications and for Web Push.
// Network only: live escalation data is never served from cache.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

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

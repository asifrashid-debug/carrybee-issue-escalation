// Browser side of Web Push: subscribe this browser or installed app, and save the subscription on the server.
// Browser only. The pure helpers are in lib/push.mjs.
import { urlBase64ToBytes } from './push.mjs';

// True when the browser can do Web Push at all (desktop Chrome, Edge, Firefox, Android Chrome, iPhone home-screen app on iOS 16.4+).
export function pushSupported() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// Subscribes this device (after notification permission is granted) and saves it for the signed-in user.
// Returns 'subscribed', 'no_key' (server has no VAPID key yet) or 'unsupported'. Never throws.
export async function ensurePushSubscription() {
  try {
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission !== 'granted') return 'not_granted';
    const cfg = await fetch('/api/push', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {}));
    if (!cfg.publicKey) return 'no_key';
    const key = urlBase64ToBytes(cfg.publicKey);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with another key cannot be used. Drop it and subscribe again.
    if (sub && sub.options && sub.options.applicationServerKey) {
      const existing = new Uint8Array(sub.options.applicationServerKey);
      if (existing.length !== key.length || existing.some((b, i) => b !== key[i])) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });
    return res.ok ? 'subscribed' : 'save_failed';
  } catch (e) {
    return 'error';
  }
}

// Turns alerts off on this device: removes the server row and the browser subscription.
export async function removePushSubscription() {
  try {
    if (!pushSupported()) return false;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return true;
    await fetch('/api/push', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe();
    return true;
  } catch (e) {
    return false;
  }
}

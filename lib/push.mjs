// Web Push helpers (pure: no network, no browser APIs). Used by the server sender (lib/pushServer.js),
// the service worker message shape, the bell and the tests.

// Where a tap on a notification goes. Same rule as the bell list.
export function pushUrl(n) {
  return n.kind === 'ops_issue_raised' ? '/kam/issues' : `/?open=${encodeURIComponent(n.issue_id || '')}`;
}

// What the service worker shows for one notification row.
export function pushPayload(n) {
  const body = String(n.body || '');
  return {
    title: String(n.title || 'CarryBee tracker'),
    body: body.length > 160 ? `${body.slice(0, 157)}...` : body,
    tag: `cb-${n.id ?? n.issue_id ?? Math.random().toString(36).slice(2)}`,
    url: pushUrl(n),
  };
}

// One recipient can get many notifications at once (for example an Ops sync that raises 40 issues).
// Up to 3 are sent one by one. More than that becomes one summary push, so the phone is not flooded.
export const PUSH_BATCH_LIMIT = 3;
export function batchForPush(rows = []) {
  const byEmail = new Map();
  for (const r of rows) {
    if (!r?.recipient_email) continue;
    if (!byEmail.has(r.recipient_email)) byEmail.set(r.recipient_email, []);
    byEmail.get(r.recipient_email).push(r);
  }
  const out = [];
  for (const [email, list] of byEmail) {
    if (list.length <= PUSH_BATCH_LIMIT) {
      for (const n of list) out.push({ email, payload: pushPayload(n) });
    } else {
      out.push({
        email,
        payload: { title: `${list.length} new CarryBee notifications`, body: 'Open the tracker to see them.', tag: `cb-batch-${list[0].kind || 'news'}`, url: '/' },
      });
    }
  }
  return out;
}

// Push services answer 404 or 410 when a subscription no longer exists. Those are removed.
export function isGoneStatus(code) {
  return code === 404 || code === 410;
}

// The server can send pushes only when all three keys are set.
export function vapidConfigured(env = {}) {
  return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

// A browser subscription from PushSubscription.toJSON(): https endpoint and both keys.
export function validSubscription(s) {
  return !!(s && typeof s.endpoint === 'string' && s.endpoint.startsWith('https://') && s.keys && s.keys.p256dh && s.keys.auth);
}

// The VAPID public key is URL-safe base64. pushManager.subscribe needs bytes.
export function urlBase64ToBytes(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

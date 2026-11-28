// Server side of Web Push: sends one push per subscribed browser or installed app for each recipient.
// Called right after a notification row is written, so the phone or desktop shows it at once.
// Never throws into the caller: a failed push must not undo or block the notification itself.
import webpush from 'web-push';
import { vapidConfigured, batchForPush, isGoneStatus } from './push.mjs';

let configured = false;
function configure(env = process.env) {
  if (configured) return true;
  if (!vapidConfigured(env)) return false;
  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  configured = true;
  return true;
}

// rows: notification rows as inserted (recipient_email, issue_id, kind, title, body, id optional).
// deps.sender and deps.env are for tests. Returns counts, never throws.
export async function pushNotifications(sb, rows = [], deps = {}) {
  const result = { sent: 0, removed: 0, failed: 0, skipped: null };
  try {
    if (!rows.length) return result;
    const env = deps.env || process.env;
    if (!vapidConfigured(env)) { result.skipped = 'vapid_not_set'; return result; }
    const sender = deps.sender || (configure(env) ? webpush : null);
    if (!sender) { result.skipped = 'vapid_not_set'; return result; }
    const emails = [...new Set(rows.map((r) => r.recipient_email).filter(Boolean))];
    if (!emails.length) return result;

    const { data: subs, error } = await sb.from('push_subscriptions').select('id, endpoint, p256dh, auth, user_email').in('user_email', emails);
    if (error || !subs || !subs.length) return result;

    const jobs = [];
    for (const { email, payload } of batchForPush(rows)) {
      for (const s of subs) {
        if (s.user_email !== email) continue;
        jobs.push({ s, payload });
      }
    }
    const settled = await Promise.allSettled(jobs.map(({ s, payload }) =>
      sender.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 3600, urgency: 'high' },
      ).then(() => ({ ok: true, id: s.id }), (err) => ({ ok: false, id: s.id, code: err?.statusCode }))));

    const gone = [];
    for (const r of settled) {
      const v = r.status === 'fulfilled' ? r.value : { ok: false };
      if (v.ok) result.sent += 1;
      else if (isGoneStatus(v.code)) gone.push(v.id);
      else result.failed += 1;
    }
    if (gone.length) {
      await sb.from('push_subscriptions').delete().in('id', gone);
      result.removed = gone.length;
    }
    return result;
  } catch (e) {
    result.skipped = 'error';
    return result;
  }
}

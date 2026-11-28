import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushUrl, pushPayload, batchForPush, PUSH_BATCH_LIMIT, isGoneStatus, vapidConfigured, validSubscription, urlBase64ToBytes } from '../lib/push.mjs';
import { pushNotifications } from '../lib/pushServer.js';
import { insertNotifications } from '../lib/notify.js';

const ENV_ON = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:x@y.z' };

// Minimal stand-in for the Supabase client: only the calls the push code makes.
function fakeSb({ subs = [], insertError = null } = {}) {
  const deleted = [];
  const inserted = [];
  return {
    inserted,
    deleted,
    from(table) {
      if (table === 'push_subscriptions') {
        return {
          select() { return { in(_col, emails) { return Promise.resolve({ data: subs.filter((s) => emails.includes(s.user_email)), error: null }); } }; },
          delete() { return { in(_col, ids) { deleted.push(...ids); return Promise.resolve({ error: null }); } }; },
        };
      }
      if (table === 'notifications') {
        return { insert(rows) { inserted.push(...rows); return Promise.resolve({ error: insertError }); } };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

// Stand-in for web-push: records each send, and fails for endpoints listed in failFor (code -> status).
function fakeSender(failFor = {}) {
  const calls = [];
  return {
    calls,
    sendNotification(sub, body) {
      calls.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
      const code = failFor[sub.endpoint];
      return code ? Promise.reject({ statusCode: code }) : Promise.resolve({ statusCode: 201 });
    },
  };
}

test('every notification kind opens the right page when tapped', () => {
  assert.equal(pushUrl({ kind: 'ops_issue_raised', issue_id: null }), '/kam/issues');
  assert.equal(pushUrl({ kind: 'hub_response', issue_id: 'CB-28-11-AB12' }), '/?open=CB-28-11-AB12');
  assert.equal(pushUrl({ kind: 'cm_new_issue', issue_id: 'CB 1/2' }), `/?open=${encodeURIComponent('CB 1/2')}`);
});

test('payload: title, short body, tag and url', () => {
  const p = pushPayload({ id: 7, kind: 'hub_response', issue_id: 'CB-1', title: 'CB-1: hub updated the Layer 1 response', body: 'x'.repeat(300) });
  assert.equal(p.title, 'CB-1: hub updated the Layer 1 response');
  assert.equal(p.body.length, 160);
  assert.equal(p.tag, 'cb-7');
  assert.equal(p.url, '/?open=CB-1');
});

test('batching: up to the limit, one push each; over the limit, one summary per recipient', () => {
  const few = Array.from({ length: PUSH_BATCH_LIMIT }, (_, i) => ({ id: i, recipient_email: 'a@x.com', kind: 'ops_issue_raised', title: `t${i}`, body: '' }));
  assert.equal(batchForPush(few).length, PUSH_BATCH_LIMIT);
  const many = Array.from({ length: 40 }, (_, i) => ({ id: i, recipient_email: 'a@x.com', kind: 'ops_issue_raised', title: `t${i}`, body: '' }));
  const other = [{ id: 99, recipient_email: 'b@x.com', kind: 'hub_response', issue_id: 'CB-9', title: 'one', body: '' }];
  const out = batchForPush([...many, ...other]);
  assert.equal(out.length, 2);
  const summary = out.find((o) => o.email === 'a@x.com');
  assert.match(summary.payload.title, /^40 new CarryBee notifications$/);
  assert.equal(out.find((o) => o.email === 'b@x.com').payload.title, 'one');
});

test('404 and 410 mean the subscription is gone; other errors do not', () => {
  assert.equal(isGoneStatus(404), true);
  assert.equal(isGoneStatus(410), true);
  assert.equal(isGoneStatus(500), false);
  assert.equal(isGoneStatus(undefined), false);
});

test('VAPID needs all three keys; subscriptions need an https endpoint and both keys', () => {
  assert.equal(vapidConfigured(ENV_ON), true);
  assert.equal(vapidConfigured({ VAPID_PUBLIC_KEY: 'pub' }), false);
  assert.equal(validSubscription({ endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } }), true);
  assert.equal(validSubscription({ endpoint: 'http://push.example/abc', keys: { p256dh: 'k', auth: 'a' } }), false);
  assert.equal(validSubscription({ endpoint: 'https://push.example/abc', keys: { p256dh: 'k' } }), false);
  assert.equal(validSubscription(null), false);
});

test('VAPID key bytes decode from URL-safe base64', () => {
  assert.deepEqual([...urlBase64ToBytes('AQID')], [1, 2, 3]);
  assert.deepEqual([...urlBase64ToBytes('-_8')], [251, 255]);
});

test('pushNotifications sends only to the recipient devices', async () => {
  const subs = [
    { id: 1, endpoint: 'https://push.example/a', p256dh: 'p', auth: 'a', user_email: 'kam@x.com' },
    { id: 2, endpoint: 'https://push.example/b', p256dh: 'p', auth: 'a', user_email: 'kam@x.com' },
    { id: 3, endpoint: 'https://push.example/c', p256dh: 'p', auth: 'a', user_email: 'other@x.com' },
  ];
  const sender = fakeSender();
  const r = await pushNotifications(fakeSb({ subs }), [{ id: 5, recipient_email: 'kam@x.com', kind: 'hub_response', issue_id: 'CB-5', title: 'hi', body: '' }], { sender, env: ENV_ON });
  assert.equal(r.sent, 2);
  assert.deepEqual(sender.calls.map((c) => c.endpoint).sort(), ['https://push.example/a', 'https://push.example/b']);
  assert.equal(sender.calls[0].payload.url, '/?open=CB-5');
});

test('pushNotifications removes gone subscriptions and counts other failures', async () => {
  const subs = [
    { id: 1, endpoint: 'https://push.example/gone', p256dh: 'p', auth: 'a', user_email: 'kam@x.com' },
    { id: 2, endpoint: 'https://push.example/bad', p256dh: 'p', auth: 'a', user_email: 'kam@x.com' },
  ];
  const sb = fakeSb({ subs });
  const sender = fakeSender({ 'https://push.example/gone': 410, 'https://push.example/bad': 500 });
  const r = await pushNotifications(sb, [{ id: 6, recipient_email: 'kam@x.com', kind: 'cm_new_issue', issue_id: 'CB-6', title: 't', body: '' }], { sender, env: ENV_ON });
  assert.equal(r.removed, 1);
  assert.equal(r.failed, 1);
  assert.deepEqual(sb.deleted, [1]);
});

test('pushNotifications does nothing when the VAPID keys are not set', async () => {
  const sender = fakeSender();
  const r = await pushNotifications(fakeSb({ subs: [{ id: 1, endpoint: 'https://p/x', p256dh: 'p', auth: 'a', user_email: 'kam@x.com' }] }), [{ id: 1, recipient_email: 'kam@x.com', title: 't', body: '' }], { sender, env: {} });
  assert.equal(r.skipped, 'vapid_not_set');
  assert.equal(sender.calls.length, 0);
});

test('insertNotifications writes the rows and then pushes them', async () => {
  const sb = fakeSb({ subs: [] });
  const rows = [{ recipient_email: 'kam@x.com', issue_id: 'CB-7', kind: 'hub_response', title: 't', body: '' }];
  const r = await insertNotifications(sb, rows);
  assert.equal(r.inserted, 1);
  assert.equal(sb.inserted.length, 1);
});

test('insertNotifications throws when the insert fails, so the caller can report it', async () => {
  await assert.rejects(insertNotifications(fakeSb({ insertError: { message: 'boom' } }), [{ recipient_email: 'kam@x.com', title: 't' }]), /boom/);
});

test('insertNotifications with no rows writes nothing', async () => {
  const sb = fakeSb();
  assert.deepEqual(await insertNotifications(sb, []), { inserted: 0 });
  assert.equal(sb.inserted.length, 0);
});

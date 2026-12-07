'use strict';
const { clean } = require('./wall-state');

// Web Push for the Cortex phone app. VAPID keys are made once on this PC; the private key is kept
// only through safeStorage (never in the clear, never logged). The payload is encrypted per the
// Web Push spec by `web-push`, so the push service (Apple's for an iPhone) cannot read it, and it
// holds only { id, kind, title }: the app fetches details from the PC when it opens.
const SUBJECT = 'mailto:noreply@example.com'; // VAPID needs a contact; a neutral one, no personal data
const MAX_DEVICES = 5;

/** A short alert title: redacted, with paths, path-like runs and 8-hex job ids removed, ≤ 80 chars on a word. */
function pushTitle(text) {
  let t = clean(String(text || ''), 600)
    .replace(/[A-Za-z]:\\\S*/g, ' ')
    .replace(/(?:~|\.{1,2})?(?:\/[^\s/]+){2,}\/?/g, ' ')
    .replace(/\b[0-9a-f]{8}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([?.!,;:])/g, '$1')
    .replace(/\b(for job|in|at|from|to)\s*([?.!]?)$/i, '$2')
    .trim();
  if (t.length > 80) t = (t.slice(0, 81).replace(/\s+\S*$/, '') || t.slice(0, 80)).trim();
  return t;
}

const okSub = (s) => !!(s && typeof s === 'object' && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length <= 1000
  && s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string' && s.keys.p256dh.length <= 200 && s.keys.auth.length <= 100);

/**
 * store: { get(): {vapid: {publicKey, enc}, subs: {deviceId: subscription}}|null, set(v) }
 * send(subscription, body, options): web-push's sendNotification (stubbed in tests).
 */
function createPhonePush({ store, safeStorage, send = (...a) => require('web-push').sendNotification(...a), log = (m) => console.warn(m) }) {
  const state = () => store.get() || {};
  const subs = () => ({ ...(state().subs || {}) });
  const setSubs = (s) => store.set({ ...state(), subs: s });

  function keys() {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
    const v = state().vapid;
    if (v && v.publicKey && v.enc) {
      try { return { publicKey: v.publicKey, privateKey: safeStorage.decryptString(Buffer.from(v.enc, 'base64')) }; } catch { return null; }
    }
    const k = require('web-push').generateVAPIDKeys();
    store.set({ ...state(), vapid: { publicKey: k.publicKey, enc: safeStorage.encryptString(k.privateKey).toString('base64') } });
    return k;
  }

  return {
    publicKey: () => { const k = keys(); return k ? k.publicKey : null; },
    _privateKey: () => { const k = keys(); return k ? k.privateKey : null; }, // test hook
    subscribe(deviceId, subscription) {
      if (typeof deviceId !== 'string' || !okSub(subscription)) return false;
      const s = subs();
      s[deviceId] = { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } };
      const ids = Object.keys(s);
      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_DEVICES))) delete s[id];
      setSubs(s);
      return true;
    },
    unsubscribe(deviceId) { const s = subs(); if (s[deviceId]) { delete s[deviceId]; setSubs(s); } },
    devicesWithPush: () => Object.keys(subs()),
    /** Best effort, one try per device. A 404/410 means the phone dropped it: forget the subscription. */
    async notify({ id, kind, title }) {
      const k = keys();
      const s = subs();
      if (!k || !Object.keys(s).length) return 0;
      const body = JSON.stringify({ id: String(id).slice(0, 80), kind, title: pushTitle(title) });
      const opts = { TTL: 3600, vapidDetails: { subject: SUBJECT, publicKey: k.publicKey, privateKey: k.privateKey } };
      let ok = 0;
      await Promise.all(Object.entries(s).map(async ([deviceId, sub]) => {
        try { await send(sub, body, opts); ok++; } catch (e) {
          const code = e && e.statusCode;
          if (code === 404 || code === 410) this.unsubscribe(deviceId);
          else log(`phone push: ${code || (e && e.code) || 'failed'}`); // status only: no key, no payload
        }
      }));
      return ok;
    },
  };
}

module.exports = { createPhonePush, pushTitle };

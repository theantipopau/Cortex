'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPhonePush, pushTitle } = require('../phone-push');

function memStore(init = null) { let v = init; return { get: () => v, set: (x) => { v = x; } }; }
// Reversible stand-in for Electron safeStorage: the stored text must not be the plain key.
const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`).reverse(), decryptString: (b) => Buffer.from(b).reverse().toString().slice(4) };
const sub = (n) => ({ endpoint: `https://web.push.apple.com/${n}`, keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(16) } });

test('VAPID keys are made once and the private key is stored encrypted', () => {
  const store = memStore();
  const p = createPhonePush({ store, safeStorage: safe, send: async () => {} });
  const key = p.publicKey();
  assert.ok(key && key.length > 40);
  const saved = JSON.stringify(store.get());
  const priv = createPhonePush({ store, safeStorage: safe, send: async () => {} })._privateKey();
  assert.ok(priv && !saved.includes(priv), 'private key never stored in the clear');
  assert.strictEqual(createPhonePush({ store, safeStorage: safe, send: async () => {} }).publicKey(), key, 'same key next time');
});

test('no OS encryption means no push, and no key is stored', () => {
  const store = memStore();
  const p = createPhonePush({ store, safeStorage: { isEncryptionAvailable: () => false }, send: async () => {} });
  assert.strictEqual(p.publicKey(), null);
  assert.strictEqual(store.get(), null);
});

test('pushTitle drops paths and job ids and stays within 80 characters', () => {
  const t = pushTitle('Delete C:\\Users\\alice\\x\\y.rs for job ab12cd34?');
  assert.ok(!/Users|alice|y\.rs|ab12cd34/.test(t), t);
  assert.ok(!pushTitle('Overwrite /home/me/project/src/main.rs now?').includes('/home'));
  assert.ok(!pushTitle('key sk-abcdefghijklmnopqrstuv leaked').includes('sk-abc'));
  const long = pushTitle('word '.repeat(40));
  assert.ok(long.length <= 80);
  assert.ok(!long.endsWith(' '));
});

test('notify sends the payload to every subscribed device; 410 removes the subscription without retry', async () => {
  const sent = [];
  const p = createPhonePush({ store: memStore(), safeStorage: safe, log: () => {}, send: async (s, body, opts) => {
    sent.push([s.endpoint, JSON.parse(body), opts]);
    if (s.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
  } });
  p.subscribe('dev1', sub('one'));
  p.subscribe('dev2', sub('gone'));
  assert.deepStrictEqual(p.devicesWithPush().sort(), ['dev1', 'dev2']);
  await p.notify({ id: 'D-12', kind: 'decision', title: 'Start C:\\a\\b run?', extra: 'x' });
  assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(sent[0][1], { id: 'D-12', kind: 'decision', title: 'Start run?' });
  assert.ok(sent[0][2].vapidDetails.privateKey);
  assert.deepStrictEqual(p.devicesWithPush(), ['dev1']);
  await p.notify({ id: 'a', kind: 'attention', title: 'x' });
  assert.strictEqual(sent.length, 3, 'the gone subscription is not tried again');
  p.unsubscribe('dev1');
  assert.deepStrictEqual(p.devicesWithPush(), []);
});

test('subscribe refuses a malformed or non-https subscription', () => {
  const p = createPhonePush({ store: memStore(), safeStorage: safe, send: async () => {} });
  assert.strictEqual(p.subscribe('d', { endpoint: 'http://x/y', keys: sub(1).keys }), false);
  assert.strictEqual(p.subscribe('d', { endpoint: 'https://x/y' }), false);
  assert.deepStrictEqual(p.devicesWithPush(), []);
});

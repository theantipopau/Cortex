'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createHomeAssistant, createSafeStorageStore } = require('../home-assistant');

const TOKEN = 'SECRET-TOKEN-123';
function mk({ cfg = { url: 'http://ha.local:8123/', token: TOKEN }, fetch = async () => ({ status: 200 }) } = {}) {
  let stored = cfg;
  const store = { get: () => stored, set: (v) => { stored = v; } };
  const emitted = []; const reqs = [];
  const ha = createHomeAssistant({
    store, emit: (c, s) => emitted.push(s), schedule: () => () => {},
    fetch: async (u, o) => { reqs.push([u, o]); return fetch(u, o); },
  });
  return { ha, emitted, reqs, store };
}

test('no config => not-configured and no request', async () => {
  const t = mk({ cfg: null });
  await t.ha.check();
  assert.strictEqual(t.ha.status(), 'not-configured');
  assert.strictEqual(t.reqs.length, 0);
});

test('200 => connected; only GET <url>/api/ with bearer', async () => {
  const t = mk();
  await t.ha.check();
  assert.strictEqual(t.ha.status(), 'connected');
  assert.strictEqual(t.reqs.length, 1);
  assert.strictEqual(t.reqs[0][0], 'http://ha.local:8123/api/');
  assert.strictEqual(t.reqs[0][1].method, 'GET');
  assert.strictEqual(t.reqs[0][1].headers.Authorization, `Bearer ${TOKEN}`);
});

test('401 => unauthorized, 500 and network error => unreachable', async () => {
  let t = mk({ fetch: async () => ({ status: 401 }) });
  await t.ha.check(); assert.strictEqual(t.ha.status(), 'unauthorized');
  t = mk({ fetch: async () => ({ status: 500 }) });
  await t.ha.check(); assert.strictEqual(t.ha.status(), 'unreachable');
  t = mk({ fetch: async () => { throw new Error('ECONNREFUSED'); } });
  await t.ha.check(); assert.strictEqual(t.ha.status(), 'unreachable');
});

test('request that never answers is aborted after 5 s => unreachable', async () => {
  const timers = [];
  const ha = createHomeAssistant({
    store: { get: () => ({ url: 'https://ha.example', token: TOKEN }), set() {} }, emit() {}, schedule: () => () => {},
    setTimeoutFn: (fn, ms) => { timers.push(ms); setImmediate(fn); return 1; }, clearTimeoutFn() {},
    fetch: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  await ha.check();
  assert.strictEqual(ha.status(), 'unreachable');
  assert.deepStrictEqual(timers, [5000]);
});

test('token never in snapshots, info(), configure result, or console', async () => {
  const logs = [];
  const orig = {};
  for (const m of ['log', 'warn', 'error', 'info', 'debug']) { orig[m] = console[m]; console[m] = (...a) => logs.push(a.join(' ')); }
  try {
    const t = mk({ cfg: null, fetch: async () => { throw new Error(`boom ${TOKEN}`); } });
    const r = await t.ha.configure({ url: 'http://ha.local:8123', token: TOKEN });
    await t.ha.check();
    assert.ok(!JSON.stringify([t.emitted, t.ha.info(), r, logs]).includes(TOKEN));
    const s = t.emitted[t.emitted.length - 1];
    assert.strictEqual(s.source, 'home-assistant');
    assert.deepStrictEqual(s.data, { status: 'unreachable', host: 'ha.local:8123' });
  } finally { Object.assign(console, orig); }
});

test('snapshot host has no path', async () => {
  const t = mk({ cfg: { url: 'http://ha.local/some/path', token: TOKEN } });
  await t.ha.check();
  assert.deepStrictEqual(t.emitted.pop().data, { status: 'connected', host: 'ha.local' });
});

test('configure rejects non-http urls and bad tokens; stores nothing', async () => {
  const t = mk({ cfg: null });
  for (const url of ['ftp://x.y', 'javascript:alert(1)', 'ha.local', '', 5]) {
    await assert.rejects(() => t.ha.configure({ url, token: 'abc' }));
  }
  await assert.rejects(() => t.ha.configure({ url: 'http://a.b', token: '' }));
  await assert.rejects(() => t.ha.configure({ url: 'http://a.b', token: 'x'.repeat(513) }));
  assert.strictEqual(t.store.get(), null);
});

test('configure saves, checks, and returns status only; clear wipes', async () => {
  const t = mk({ cfg: null });
  const r = await t.ha.configure({ url: 'http://a.b/', token: 'abc' });
  assert.deepStrictEqual(r, { status: 'connected', host: 'a.b', last4: 'abc', url: 'http://a.b' });
  assert.deepStrictEqual(t.store.get(), { url: 'http://a.b', token: 'abc' });
  await t.ha.clear();
  assert.strictEqual(t.ha.status(), 'not-configured');
  assert.strictEqual(t.store.get(), null);
});

test('start schedules a recurring check at 60 s and stop cancels', async () => {
  const calls = []; let cancelled = false;
  const ha = createHomeAssistant({
    store: { get: () => null, set() {} }, fetch: async () => ({ status: 200 }), emit() {},
    schedule: (fn, ms) => { calls.push(ms); return () => { cancelled = true; }; },
  });
  await ha.start(); ha.stop();
  assert.deepStrictEqual(calls, [60000]);
  assert.ok(cancelled);
});

const fakeSafe = (avail) => ({
  isEncryptionAvailable: () => avail,
  encryptString: (s) => Buffer.from('ENC:' + s.split('').reverse().join('')),
  decryptString: (b) => b.toString().slice(4).split('').reverse().join(''),
});
function fakeFs() {
  const files = new Map();
  return {
    files,
    readFileSync: (f) => { if (!files.has(f)) throw new Error('ENOENT'); return files.get(f); },
    writeFileSync: (f, d) => files.set(f, d), renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); }, rmSync: (f) => files.delete(f), mkdirSync() {},
  };
}

test('safeStorage store: encrypts at rest, round-trips, refuses when unavailable', () => {
  const fs = fakeFs();
  const s = createSafeStorageStore({ file: 'ha.json', safeStorage: fakeSafe(true), fs });
  assert.strictEqual(s.get(), null);
  s.set({ url: 'http://a.b', token: TOKEN });
  assert.ok(!fs.files.get('ha.json').includes(TOKEN));
  assert.deepStrictEqual(s.get(), { url: 'http://a.b', token: TOKEN });
  s.set(null);
  assert.strictEqual(s.get(), null);

  const fs2 = fakeFs();
  const bad = createSafeStorageStore({ file: 'ha.json', safeStorage: fakeSafe(false), fs: fs2 });
  assert.throws(() => bad.set({ url: 'http://a.b', token: TOKEN }), (e) => /encryption/i.test(e.message) && !e.message.includes(TOKEN));
  assert.strictEqual(fs2.files.size, 0);
  assert.strictEqual(bad.get(), null);
});

test('configure rejects urls with query or fragment', async () => {
  const t = mk({ cfg: null });
  for (const url of ['http://a.b/?x=1', 'http://a.b/#frag', 'http://a.b/p?token=1']) {
    await assert.rejects(() => t.ha.configure({ url, token: 'abc' }));
  }
  assert.strictEqual(t.store.get(), null);
});

test('probe url is base + api/ via URL resolution', async () => {
  const t = mk({ cfg: { url: 'http://ha.local/sub/path//', token: TOKEN } });
  await t.ha.check();
  assert.strictEqual(t.reqs[0][0], 'http://ha.local/sub/path/api/');
});

test('stale slow probe finishing after configure() does not overwrite the newer result', async () => {
  let release; const slow = new Promise((r) => { release = r; });
  let n = 0;
  const t = mk({ cfg: { url: 'http://old.local', token: 'old' }, fetch: () => (n++ === 0 ? slow : Promise.resolve({ status: 401 })) });
  const first = t.ha.check();
  await t.ha.configure({ url: 'http://new.local', token: 'new' });
  assert.strictEqual(t.ha.status(), 'unauthorized');
  const before = t.emitted.length;
  release({ status: 200 });
  await first;
  assert.strictEqual(t.ha.status(), 'unauthorized');
  assert.deepStrictEqual(t.ha.info(), { status: 'unauthorized', host: 'new.local', last4: 'new', url: 'http://new.local' });
  assert.strictEqual(t.emitted.length, before);
});

test('emit throwing does not reject check(); scheduled tick swallows errors', async () => {
  let tick;
  const ha = createHomeAssistant({
    store: { get: () => null, set() {} }, fetch: async () => ({ status: 200 }),
    emit() { throw new Error('boom'); }, schedule: (fn) => { tick = fn; return () => {}; },
  });
  await assert.doesNotReject(() => ha.check());
  await assert.doesNotReject(async () => { await ha.start(); });
});

test('push and sensor results are kept for Settings and reported once per change, never with the token', async () => {
  const { createHomeAssistant } = require('../home-assistant');
  let cfg = { url: 'http://ha.local:8123', token: 'secret-token' };
  const seen = [];
  let code = 404;
  const ha = createHomeAssistant({ store: { get: () => cfg, set: (v) => { cfg = v; } }, emit: () => {}, now: () => 5,
    fetch: async () => ({ status: code, json: async () => ({}) }), onResult: (k, r) => seen.push([k, r]) });
  assert.strictEqual(await ha.notify('t', 'm'), false);
  assert.deepStrictEqual(ha.info().lastPush, { ok: false, status: null, reason: 'no notify service set', at: 5 });
  cfg = { ...cfg, notifyService: 'mobile_app_phone' };
  assert.strictEqual(await ha.notify('t', 'm'), false);
  assert.strictEqual(await ha.notify('t', 'm'), false);
  assert.deepStrictEqual(ha.info().lastPush, { ok: false, status: 404, reason: null, at: 5 });
  code = 200;
  assert.strictEqual(await ha.pushSensor('status', 'idle', {}), true);
  assert.deepStrictEqual(seen.map(([k, r]) => [k, r.ok, r.status]), [['push', false, null], ['push', false, 404], ['sensor', true, 200]], 'a repeat result is not reported again');
  assert.doesNotMatch(JSON.stringify(seen), /secret-token/);
});

test('a network error is retried once (stale keep-alive socket); a timeout or HTTP error is not', async () => {
  const { createHomeAssistant } = require('../home-assistant');
  const cfg = { url: 'http://ha.local:8123', token: 't', notifyService: 'mobile_app_x' };
  let calls = 0; let mode = 'flaky';
  const fetch = async (_u, o) => {
    calls += 1;
    if (mode === 'flaky' && calls === 1) throw new TypeError('fetch failed');
    if (mode === 'down') throw new TypeError('fetch failed');
    if (mode === 'abort') { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    return { status: mode === '500' ? 500 : 200, json: async () => ({}) };
  };
  const ha = createHomeAssistant({ store: { get: () => cfg, set() {} }, emit: () => {}, fetch });
  assert.strictEqual(await ha.pushSensor('status', 'idle', {}), true);
  assert.strictEqual(calls, 2, 'one retry');
  calls = 0; mode = 'down';
  assert.strictEqual(await ha.pushSensor('status', 'idle', {}), false);
  assert.strictEqual(calls, 2, 'only one retry');
  calls = 0; mode = 'abort';
  assert.strictEqual(await ha.notify('t', 'm'), false);
  assert.strictEqual(calls, 1, 'a timeout is not retried');
  calls = 0; mode = '500';
  assert.strictEqual(await ha.notify('t', 'm'), false);
  assert.strictEqual(calls, 1, 'an HTTP error is not retried');
});

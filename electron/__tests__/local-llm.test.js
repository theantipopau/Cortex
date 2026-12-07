'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createLocalLlm, validateLlmUrl, createJsonStore } = require('../local-llm');

function mk({ cfg = null, fetch }) {
  let stored = cfg; const reqs = []; const emitted = [];
  const llm = createLocalLlm({
    store: { get: () => stored, set: (v) => { stored = v; } },
    fetch: async (u, o) => { reqs.push([u, o]); return fetch(u, o); },
    emit: (c, s) => emitted.push(s), schedule: () => () => {},
  });
  return { llm, reqs, emitted };
}

test('default probe 200 => connected, GET /health on 127.0.0.1:8080', async () => {
  const t = mk({ fetch: async () => ({ status: 200 }) });
  await t.llm.check();
  assert.strictEqual(t.llm.status(), 'connected');
  assert.strictEqual(t.reqs[0][0], 'http://127.0.0.1:8080/health');
  assert.strictEqual(t.reqs[0][1].method, 'GET');
  const s = t.emitted.pop();
  assert.strictEqual(s.source, 'local-llm');
  assert.deepStrictEqual(s.data, { status: 'connected', host: '127.0.0.1:8080' });
});

test('503 => loading; 500/network => unreachable when configured', async () => {
  const cfg = { url: 'http://192.168.50.5:9000' };
  let t = mk({ cfg, fetch: async () => ({ status: 503 }) });
  await t.llm.check(); assert.strictEqual(t.llm.status(), 'loading');
  t = mk({ cfg, fetch: async () => ({ status: 500 }) });
  await t.llm.check(); assert.strictEqual(t.llm.status(), 'unreachable');
  t = mk({ cfg, fetch: async () => { throw new Error('x'); } });
  await t.llm.check(); assert.strictEqual(t.llm.status(), 'unreachable');
  assert.strictEqual(t.reqs[0][0], 'http://192.168.50.5:9000/health');
});

test('not configured and default probe fails => off', async () => {
  const t = mk({ fetch: async () => { throw new Error('ECONNREFUSED'); } });
  await t.llm.check(); assert.strictEqual(t.llm.status(), 'off');
});

test('5 s timeout aborts the probe', async () => {
  const timers = [];
  const llm = createLocalLlm({
    store: { get: () => ({ url: 'http://localhost:8080' }), set() {} }, emit() {}, schedule: () => () => {},
    setTimeoutFn: (fn, ms) => { timers.push(ms); setImmediate(fn); return 1; }, clearTimeoutFn() {},
    fetch: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  await llm.check();
  assert.strictEqual(llm.status(), 'unreachable');
  assert.deepStrictEqual(timers, [5000]);
});

test('url validation: loopback/private ok; public, ftp, lookalikes rejected', () => {
  for (const u of ['http://127.0.0.1:8080', 'http://127.5.5.5', 'http://localhost:1', 'http://[::1]:8080', 'http://10.1.2.3', 'http://172.16.0.1', 'http://172.31.255.1', 'http://192.168.0.9', 'https://localhost']) {
    assert.doesNotThrow(() => validateLlmUrl(u), u);
  }
  for (const u of ['http://8.8.8.8', 'http://example.com', 'ftp://127.0.0.1', 'http://172.32.0.1', 'http://172.15.0.1', 'http://127.evil.com', 'http://192.168.50.1.evil.com', 'http://localhost.evil.com', 'file:///x', '', 7]) {
    assert.throws(() => validateLlmUrl(u), Error, String(u));
  }
});

test('configure validates, stores url, rechecks; clear resets', async () => {
  const t = mk({ fetch: async () => ({ status: 200 }) });
  await assert.rejects(() => t.llm.configure({ url: 'http://8.8.8.8' }));
  const r = await t.llm.configure({ url: 'http://10.0.0.2:8081/' });
  assert.deepStrictEqual(r, { status: 'connected', host: '10.0.0.2:8081' });
  assert.strictEqual(t.reqs.at(-1)[0], 'http://10.0.0.2:8081/health');
  await t.llm.clear();
  assert.strictEqual(t.llm.info().url, null);
});

test('stored url that is no longer valid is ignored, never fetched', async () => {
  const t = mk({ cfg: { url: 'http://8.8.8.8' }, fetch: async () => ({ status: 200 }) });
  await t.llm.check();
  assert.strictEqual(t.reqs[0][0], 'http://127.0.0.1:8080/health');
});

test('json store round-trips url', () => {
  const files = new Map();
  const fs = {
    readFileSync: (f) => { if (!files.has(f)) throw new Error('x'); return files.get(f); },
    writeFileSync: (f, d) => files.set(f, d), renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); }, rmSync: (f) => files.delete(f), mkdirSync() {},
  };
  const s = createJsonStore({ file: 'l.json', fs });
  assert.strictEqual(s.get(), null);
  s.set({ url: 'http://localhost:1' });
  assert.deepStrictEqual(s.get(), { url: 'http://localhost:1' });
  s.set(null); assert.strictEqual(s.get(), null);
});

test('stale slow probe finishing after configure() does not overwrite the newer result', async () => {
  let release; const slow = new Promise((r) => { release = r; });
  let n = 0;
  const t = mk({ fetch: () => (n++ === 0 ? slow : Promise.resolve({ status: 503 })) });
  const first = t.llm.check();
  await t.llm.configure({ url: 'http://127.0.0.1:9000' });
  assert.strictEqual(t.llm.status(), 'loading');
  const before = t.emitted.length;
  release({ status: 200 });
  await first;
  assert.strictEqual(t.llm.status(), 'loading');
  assert.strictEqual(t.emitted.length, before);
});

test('emit throwing does not reject check()', async () => {
  const llm = createLocalLlm({ store: { get: () => null, set() {} }, fetch: async () => ({ status: 200 }), emit() { throw new Error('x'); }, schedule: () => () => {} });
  await assert.doesNotReject(() => llm.check());
});

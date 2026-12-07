'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCortexKey, normalizeBase } = require('../cortex-key');

const KEY = `sk-ant-api03-${'a'.repeat(40)}wxyz`;
const mem = (v = null) => ({ get: () => v, set: (x) => { v = x; } });
const reply = (status) => async (url, opts) => { reply.last = { url, opts }; return { status, ok: status >= 200 && status < 300 }; };

test('a key Anthropic accepts is saved; status shows only the last 4', async () => {
  const k = createCortexKey({ store: mem(), settings: mem(), fetch: reply(200) });
  const s = await k.configure(`  ${KEY} `);
  assert.deepStrictEqual(s, { configured: true, last4: 'wxyz', workers: false, baseUrl: null });
  assert.strictEqual(k.get(), KEY);
  assert.strictEqual(reply.last.url, 'https://api.anthropic.com/v1/models?limit=1');
  assert.strictEqual(reply.last.opts.headers['x-api-key'], KEY);
  assert.ok(!JSON.stringify(s).includes(KEY.slice(0, 20)));
});

test('a rejected, malformed or unreachable key is never saved', async () => {
  const store = mem();
  assert.match((await createCortexKey({ store, fetch: reply(401) }).configure(KEY)).error, /rejected.*401/);
  assert.match((await createCortexKey({ store, fetch: reply(200) }).configure('hello')).error, /sk-ant-/);
  assert.match((await createCortexKey({ store, fetch: async () => { throw new Error('x'); } }).configure(KEY)).error, /Could not reach/);
  assert.strictEqual(store.get(), null);
});

test('env: Cortex always gets the key; workers only when ticked; nothing without a key', async () => {
  const k = createCortexKey({ store: mem(), settings: mem(), fetch: reply(200) });
  assert.deepStrictEqual(k.env('cortex'), {});
  await k.configure(KEY);
  assert.deepStrictEqual(k.env('cortex'), { ANTHROPIC_API_KEY: KEY });
  assert.deepStrictEqual(k.env('worker'), {});
  assert.strictEqual(k.setWorkers(true).workers, true);
  assert.deepStrictEqual(k.env('worker'), { ANTHROPIC_API_KEY: KEY });
  assert.deepStrictEqual(k.clear(), { configured: false, last4: null, workers: true, baseUrl: null });
  assert.deepStrictEqual(k.env('worker'), {});
});

test('gateway: https or localhost only; token goes as a Bearer header and ANTHROPIC_AUTH_TOKEN', async () => {
  assert.strictEqual(normalizeBase('http://gw.example.com'), null);
  assert.strictEqual(normalizeBase('https://u:p@gw.example.com'), null);
  assert.strictEqual(normalizeBase('http://localhost:4000/'), 'http://localhost:4000');
  const k = createCortexKey({ store: mem(), settings: mem(), fetch: reply(404) });
  const tok = 'gw-token-0123456789abcdef';
  const s = await k.configure(tok, { baseUrl: 'https://gw.example.com/anthropic/' });
  assert.strictEqual(s.baseUrl, 'https://gw.example.com/anthropic');
  assert.strictEqual(reply.last.opts.headers.authorization, `Bearer ${tok}`);
  assert.deepStrictEqual(k.env('cortex'), { ANTHROPIC_BASE_URL: 'https://gw.example.com/anthropic', ANTHROPIC_AUTH_TOKEN: tok });
  assert.match((await k.configure(tok, { baseUrl: 'ftp://x' })).error, /https/);
});

test('openai: the key goes to Codex as CODEX_API_KEY, checked with a Bearer header; no gateway', async () => {
  const k = createCortexKey({ provider: 'openai', store: mem(), settings: mem(), fetch: reply(200) });
  const key = `sk-proj-${'b'.repeat(40)}abcd`;
  assert.match((await k.configure(KEY.replace('sk-ant-', 'nope-'))).error, /OpenAI API key \(it starts with sk-\)/);
  const s = await k.configure(key, { baseUrl: 'https://ignored.example.com' });
  assert.deepStrictEqual(s, { configured: true, last4: 'abcd', workers: false, baseUrl: null });
  assert.strictEqual(reply.last.url, 'https://api.openai.com/v1/models?limit=1');
  assert.strictEqual(reply.last.opts.headers.authorization, `Bearer ${key}`);
  assert.deepStrictEqual(k.env('cortex'), { CODEX_API_KEY: key });
  assert.deepStrictEqual(k.env('worker'), {});
});

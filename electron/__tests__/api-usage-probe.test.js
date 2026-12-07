'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApiUsageProbe, ZAI_MODELS } = require('../api-usage-probe');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-zai-'));

test('one minimal call per Z.AI model records ids and headers, then waits a day', async () => {
  const dir = tmp();
  const calls = [];
  const emitted = [];
  let at = Date.UTC(2026, 10, 4, 12);
  const probe = createApiUsageProbe({
    file: path.join(dir, 'zai-usage.json'), getKey: () => 'key', now: () => at,
    emit: (s) => emitted.push(s),
    chat: async (r) => {
      calls.push(r);
      return { id: `id-${r.model}`, text: 'OK', snapshot: { source: 'zai-usage', health: 'ok', at, data: { windows: [{ label: 'requests', percentUsed: 3, resetsAt: null }] } } };
    },
  });
  await probe.runOnce();
  assert.deepStrictEqual(calls.map((c) => c.model), [...ZAI_MODELS]);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'zai-usage.json'), 'utf8'));
  assert.deepStrictEqual(saved.confirmed.map((x) => x.id), ZAI_MODELS.map((m) => `id-${m}`));
  assert.strictEqual(saved.headers.length, 3);
  assert.ok(emitted[0].data.windows.length);
  await probe.runOnce();
  assert.strictEqual(calls.length, 3, 'startup checks are limited to once a day');
  at += 24 * 60 * 60 * 1000 + 1;
  await probe.runOnce();
  assert.strictEqual(calls.length, 6);
});

test('a healthy key with no quota headers says key ok, no quota data', async () => {
  const emitted = [];
  const probe = createApiUsageProbe({
    file: path.join(tmp(), 'zai.json'), getKey: () => 'key', emit: (s) => emitted.push(s),
    chat: async (r) => ({ id: `id-${r.model}`, text: 'OK', snapshot: null }),
  });
  await probe.runOnce();
  assert.strictEqual(emitted[0].data.keyOk, true);
  assert.strictEqual(emitted[0].data.noQuotaData, true);
  assert.deepStrictEqual(emitted[0].data.windows, []);
});

test('an unauthorised key is not reported as healthy', async () => {
  const emitted = [];
  const probe = createApiUsageProbe({
    file: path.join(tmp(), 'zai.json'), getKey: () => 'bad', emit: (s) => emitted.push(s),
    chat: async () => { throw new Error('zai HTTP 401'); },
  });
  await probe.runOnce();
  assert.strictEqual(emitted[0].health, 'error');
  assert.strictEqual(emitted[0].data.keyOk, false);
  assert.strictEqual(emitted[0].data.noQuotaData, false);
  assert.match(emitted[0].data.error, /401/);
});

test('a stalled Z.AI probe times out and does not block the next run', async () => {
  let calls = 0;
  let signal = null;
  const probe = createApiUsageProbe({
    file: path.join(tmp(), 'zai.json'), getKey: () => 'key', emit: () => {}, timeoutMs: 20,
    models: ['glm-4.7-flash'],
    chat: async (request) => {
      calls += 1;
      signal = request.signal;
      return new Promise(() => {});
    },
  });
  const first = await probe.runOnce();
  assert.strictEqual(calls, 1);
  assert.strictEqual(first.confirmed[0].error, 'zai usage probe timeout');
  assert.strictEqual(signal.aborted, true);
  await probe.runOnce({ force: true });
  assert.strictEqual(calls, 2);
});

test('a 401 marks the worker off, and a new key with a successful probe re-enables it', async () => {
  const { createAuthFailureStore } = require('../api-auth');
  const auth = createAuthFailureStore();
  let key = 'bad';
  const probe = createApiUsageProbe({
    file: path.join(tmp(), 'zai.json'), getKey: () => key, emit: () => {},
    auth, chat: async () => {
      if (key === 'bad') throw new Error('zai HTTP 401');
      return { id: 'ok', text: 'OK', snapshot: null };
    },
  });
  await probe.runOnce();
  assert.equal(auth.has('zai'), true);
  assert.equal(auth.reason('zai'), 'auth failed: replace key');
  auth.clear('zai');
  key = 'good';
  const record = await probe.runOnce({ force: true });
  assert.equal(record.keyOk, true);
  assert.equal(auth.has('zai'), false);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createFreebuffUsage, toWindows } = require('../freebuff-usage');

const SESSION = { status: 'none', freebucks: { balance: 509, daily: { limit: 265, spent: 60, remaining: 205, resetAt: '2026-11-02T14:00:00.000Z' }, wallet: { balance: 304 }, prices: { 'z-ai/glm-5.3-flash': 20 } } };

test('daily freebucks become a usage window; active session adds the model name', () => {
  const [w] = toWindows(SESSION);
  assert.strictEqual(w.used, 60); assert.strictEqual(w.limit, 265);
  assert.strictEqual(Math.round(w.percentUsed), 23);
  assert.strictEqual(w.resetsAt, '2026-11-02T14:00:00.000Z');
  assert.match(w.note, /wallet 304 FB/);
  assert.strictEqual(w.model, undefined);
  const [a] = toWindows({ ...SESSION, status: 'active', model: 'z-ai/glm-5.3-flash' }, (id) => (id === 'z-ai/glm-5.3-flash' ? 'GLM 5.3 Flash' : id));
  assert.strictEqual(a.model, 'GLM 5.3 Flash');
  assert.strictEqual(toWindows({ status: 'none' }), null);
});

test('token goes only into the Authorization header; snapshot never contains it; no token = no request', async () => {
  const calls = []; const out = [];
  const fetch = async (url, o) => { calls.push([url, o]); return { ok: true, json: async () => SESSION }; };
  const u = createFreebuffUsage({ emit: (c, s) => out.push(s), fetch, readToken: async () => 'secret-token-123' });
  await u.runOnce();
  assert.strictEqual(calls[0][0], 'https://www.codebuff.com/api/v1/freebuff/session');
  assert.strictEqual(calls[0][1].method, undefined); // GET: never starts a session
  assert.strictEqual(calls[0][1].headers.Authorization, 'Bearer secret-token-123');
  assert.ok(!JSON.stringify(out).includes('secret-token-123'));
  assert.strictEqual(out[0].source, 'freebuff-balance');
  const none = createFreebuffUsage({ emit: () => out.push('x'), fetch, readToken: async () => null });
  assert.strictEqual(await none.runOnce(), null);
  assert.strictEqual(calls.length, 1);
});

test('balance uses freebucks, never the leading-space unit', () => {
  const [w] = toWindows(SESSION);
  assert.strictEqual(w.unit, 'FB');
  assert.strictEqual(w.used, 60);
});
test('start checks immediately, then schedules the next check', async () => {
  let calls = 0; const delays = [];
  const u = createFreebuffUsage({
    emit: () => {}, readToken: async () => 't',
    fetch: async () => { calls += 1; return { ok: true, json: async () => SESSION }; },
    timers: { setTimeout: (_fn, ms) => { delays.push(ms); return 1; }, clearTimeout: () => {} },
  });
  u.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(delays, [15 * 60 * 1000]);
  u.stop();
});

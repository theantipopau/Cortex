'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseGroqHeaders, groqSnapshot, groqChat, probeGroqUsage, createGroqUsageProbe, createGroqSummarizer } = require('../groq');

const AT = Date.parse('2026-11-02T12:00:00.000Z');
const HEADERS = {
  'x-ratelimit-limit-requests': '1000',
  'x-ratelimit-remaining-requests': '875',
  'x-ratelimit-reset-requests': '2m59.56s',
  'x-ratelimit-limit-tokens': '8000',
  'x-ratelimit-remaining-tokens': '1000',
  'x-ratelimit-reset-tokens': '7.66s',
};

test('Groq headers parse RPD requests and TPM tokens with ISO resets', () => {
  const h = parseGroqHeaders(HEADERS, AT);
  assert.strictEqual(h.requestsLimit, 1000);
  assert.strictEqual(h.requestsLeft, 875);
  assert.strictEqual(h.requestsReset, new Date(AT + 179560).toISOString());
  assert.strictEqual(h.tokensReset, new Date(AT + 7660).toISOString());
  const s = groqSnapshot(HEADERS, AT);
  assert.strictEqual(s.source, 'groq-usage');
  assert.deepStrictEqual(s.data.windows.map((w) => [w.label, w.used, w.limit, w.unit]), [
    ['Groq · requests today', 125, 1000, 'req'],
    ['Groq · tokens this minute', 7000, 8000, 'tok'],
  ]);
});

test('no headers means no snapshot; the UI must not invent a reading', () => {
  assert.strictEqual(groqSnapshot({}, AT), null);
  assert.strictEqual(parseGroqHeaders({}, AT), null);
});

const LONG = 'long report line. '.repeat(100); // over the 1200 cap: shorter text is never sent (spec change 30 Nov)

test('summariser shortens with gpt-oss-20b and strips to the 1200 cap', async () => {
  let body = null;
  const fetch = async (_url, opts) => {
    body = JSON.parse(opts.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'short report' } }] }), { status: 200, headers: HEADERS });
  };
  const s = createGroqSummarizer({ getKey: () => 'key', getSettings: () => ({ enabled: true }), fetch, at: () => AT });
  assert.strictEqual(await s.summarize(LONG, { projectPath: 'C:/work', task: 'fix it' }), 'short report');
  assert.strictEqual(body.model, 'openai/gpt-oss-20b');
  assert.strictEqual(body.n, 1);
  assert.ok(!('logprobs' in body) && !('logit_bias' in body) && !('top_logprobs' in body));
  assert.ok(body.messages.every((m) => !('name' in m)));
});

test('toggle off, missing key, Groq error and timeout all fall back to the original text', async () => {
  const original = LONG;
  assert.strictEqual(await createGroqSummarizer({ getKey: () => 'k', getSettings: () => ({ enabled: false }), fetch: async () => { throw new Error('no'); } }).summarize(original), original);
  assert.strictEqual(await createGroqSummarizer({ getKey: () => null, getSettings: () => ({ enabled: true }), fetch: async () => { throw new Error('no'); } }).summarize(original), original);
  assert.strictEqual(await createGroqSummarizer({ getKey: () => 'k', getSettings: () => ({}), fetch: async () => { throw new Error('network'); } }).summarize(original), original);
  const slow = createGroqSummarizer({ getKey: () => 'k', getSettings: () => ({}), timeoutMs: 20, fetch: () => new Promise(() => {}) });
  assert.strictEqual(await slow.summarize(original), original);
});

test('usage probe sends gpt-oss-20b with max_tokens 1 and returns rate-limit headers', async () => {
  let body = null;
  const fetch = async (_url, opts) => {
    body = JSON.parse(opts.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200, headers: HEADERS });
  };
  const snapshot = await probeGroqUsage({ key: 'key', fetch, at: AT });
  assert.strictEqual(body.model, 'openai/gpt-oss-20b');
  assert.strictEqual(body.max_tokens, 1);
  assert.deepStrictEqual(body.messages, [{ role: 'user', content: 'ping' }]);
  assert.strictEqual(snapshot.source, 'groq-usage');
  assert.strictEqual(snapshot.data.windows.length, 2);
});

const timers = () => {
  let t = 0; let id = 0; const q = new Map();
  return {
    timers: {
      setTimeout: (fn, ms) => { q.set(++id, { fn, at: t + ms }); return id; },
      clearTimeout: (h) => q.delete(h),
    },
    at: () => t,
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...q.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        q.delete(next[0]); t = next[1].at; next[1].fn();
      }
      t = end;
    },
    pending: () => [...q.values()].map((x) => x.at - t),
  };
};
const flush = () => new Promise((r) => setImmediate(r));

test('a stalled Groq usage probe times out and allows a later probe', async () => {
  let calls = 0;
  let signal = null;
  const probe = createGroqUsageProbe({
    getKey: () => 'key', emit: () => {}, timeoutMs: 20,
    fetch: (_url, opts) => { calls += 1; signal = opts.signal; return new Promise(() => {}); },
  });
  assert.strictEqual(await probe.runOnce(), false);
  assert.strictEqual(calls, 1);
  assert.strictEqual(signal.aborted, true);
  assert.strictEqual(await probe.runOnce(), false);
  assert.strictEqual(calls, 2);
});

test('usage probe runs at startup, every 30 minutes, and honours key, toggle and job cooldown', async () => {
  const clock = timers(); const emitted = []; let calls = 0;
  const probe = createGroqUsageProbe({
    getKey: () => 'key', getSettings: () => ({}), coolingUntil: () => 0,
    emit: (s) => emitted.push(s), timers: clock.timers, now: clock.at,
    fetch: async () => { calls++; return new Response('{}', { status: 200, headers: HEADERS }); },
  });
  probe.start();
  assert.deepStrictEqual(clock.pending(), [5000]);
  clock.advance(5000); await flush();
  assert.strictEqual(calls, 1);
  assert.strictEqual(emitted.length, 1);
  assert.deepStrictEqual(clock.pending(), [1800000]);
  clock.advance(1800000); await flush();
  assert.strictEqual(calls, 2);
  probe.stop();

  let skipped = 0;
  const noKey = createGroqUsageProbe({ getKey: () => null, emit: () => {}, fetch: async () => { skipped++; } });
  assert.strictEqual(await noKey.runOnce(), false);
  const off = createGroqUsageProbe({ getKey: () => 'key', getSettings: () => ({ usageProbe: false }), emit: () => {}, fetch: async () => { skipped++; } });
  assert.strictEqual(await off.runOnce(), false);
  const cooling = createGroqUsageProbe({ getKey: () => 'key', coolingUntil: () => Date.now() + 60_000, emit: () => {}, fetch: async () => { skipped++; } });
  assert.strictEqual(await cooling.runOnce(), false);
  assert.strictEqual(skipped, 0);
});

test('job summaries use the local model first and fall back to Groq when it fails or is down', async () => {
  const { createGroqSummarizer } = require('../groq');
  let up = true; let fail = false; const groqCalls = [];
  const s = createGroqSummarizer({ getKey: () => 'k', local: { available: () => up, chat: async () => { if (fail) throw new Error('x'); return 'local short'; } },
    fetch: async () => { groqCalls.push(1); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: 'groq short' } }], usage: {} }) }; } });
  assert.strictEqual(await s.summarize(LONG), 'local short');
  assert.strictEqual(groqCalls.length, 0);
  fail = true;
  assert.strictEqual(await s.summarize(LONG), 'groq short');
  up = false; fail = false;
  assert.strictEqual(await s.summarize(LONG), 'groq short');
  const noKey = createGroqSummarizer({ getKey: () => null, local: { available: () => true, chat: async () => 'local only' } });
  assert.strictEqual(noKey.enabled(), true, 'the local model alone enables summaries');
  assert.strictEqual(await noKey.summarize(LONG), 'local only');
});

test('a report already under the cap is returned untouched and never sent to a model', async () => {
  const { createGroqSummarizer } = require('../groq');
  let calls = 0;
  const s = createGroqSummarizer({ getKey: () => 'k', local: { available: () => true, chat: async () => { calls++; return 'please paste the report'; } }, fetch: async () => { calls++; throw new Error('no'); } });
  assert.strictEqual(await s.summarize('copilot returned an empty response'), 'copilot returned an empty response');
  assert.strictEqual(calls, 0);
});

// 3.1.7 (R5): job a1433012 failed with a bare "groq HTTP 413"; the provider's reason was dropped.
test('a Groq 413 names the provider reason; a text body still fails cleanly (R5)', async () => {
  const messages = [{ role: 'user', content: 't' }];
  const json413 = async () => new Response(JSON.stringify({ error: { message: 'Request too large for model `x` on tokens per minute (TPM): Limit 8000, Requested 12000' } }), { status: 413 });
  const html413 = async () => new Response('<html>413 Request Entity Too Large</html>', { status: 413 });
  const keyEcho = async () => new Response(JSON.stringify({ error: { message: 'bad key gsk_SECRET' } }), { status: 401 });
  await assert.rejects(groqChat({ key: 'gsk_TEST', messages, fetch: json413, at: AT }), /^Error: groq HTTP 413: Request too large for model `x` on tokens per minute \(TPM\): Limit 8000, Requested 12000$/);
  await assert.rejects(groqChat({ key: 'gsk_TEST', messages, fetch: html413, at: AT }), /^Error: groq HTTP 413$/);
  await assert.rejects(groqChat({ key: 'gsk_SECRET', messages, fetch: keyEcho, at: AT }), /^Error: groq HTTP 401: bad key \[key\]$/);
});

// 3.1.7 final review: the text was cut to 200 chars before the key was redacted, so a key echoed
// near the cut left its start in the error. Redact first, then cut.
test('a key echoed across the 200-char cut is not leaked in part', async () => {
  const key = 'gsk_SECRETSECRETSECRET';
  const fetch = async () => new Response(JSON.stringify({ error: { message: `${'x'.repeat(190)} ${key}` } }), { status: 401 });
  await assert.rejects(groqChat({ key, messages: [{ role: 'user', content: 't' }], fetch, at: AT }), (e) => !e.message.includes('gsk_SEC'));
});

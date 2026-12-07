'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  API_WORKERS, ALIBABA_WARNING, apiWorker, apiChat, rateSnapshot, createSerialQueue,
} = require('../api-workers');
const { createAdapters } = require('../job-adapters');

const AT = Date.parse('2026-11-04T12:00:00.000Z');
const RATE_HEADERS = {
  'x-ratelimit-limit-requests': '50',
  'x-ratelimit-remaining-requests': '44',
  'x-ratelimit-reset-requests': '2m',
  'x-ratelimit-limit-tokens': '20000',
  'x-ratelimit-remaining-tokens': '19000',
  'x-ratelimit-reset-tokens': '12s',
};

test('registry: Groq, Z.AI and optional Alibaba with the specified defaults', () => {
  // 3.1.6: four free providers join the registry after the original three.
  assert.deepStrictEqual(API_WORKERS.map((w) => w.id), ['groq', 'zai', 'alibaba', 'gemini', 'openrouter', 'mistral', 'freellmapi']);
  const zai = apiWorker('zai');
  assert.strictEqual(zai.baseUrl, 'https://api.z.ai/api/paas/v4');
  assert.strictEqual(zai.secretName, 'ZAI_API_KEY');
  assert.deepStrictEqual([...zai.models], ['glm-4.7-flash', 'glm-4.5-flash', 'glm-4.6v-flash']);
  assert.strictEqual(zai.defaultModel, 'glm-4.7-flash');
  assert.strictEqual(zai.readOnly, true);
  assert.strictEqual(zai.serial, true);
  const alibaba = apiWorker('alibaba');
  assert.strictEqual(alibaba.baseUrl, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.strictEqual(alibaba.defaultModel, 'qwen3.8-flash');
  assert.strictEqual(alibaba.enabledByDefault, false);
  assert.strictEqual(alibaba.warning, ALIBABA_WARNING);
  assert.strictEqual(ALIBABA_WARNING, 'Enable Free Quota Only in the Model Studio console first.');
  assert.strictEqual(apiWorker('groq').rateHeaderMap.requestsLimit, 'x-ratelimit-limit-requests');
});

test('Z.AI request shape: OpenAI-compatible URL, bearer key, model, n=1 and header snapshot', async () => {
  let call = null;
  const fetch = async (url, opts) => {
    call = { url, opts, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'reviewed' } }],
      usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
    }), { status: 200, headers: RATE_HEADERS });
  };
  const r = await apiChat({
    id: 'zai', key: 'secret', messages: [{ role: 'user', content: 'review this' }], fetch, at: AT,
    queue: createSerialQueue(),
  });
  assert.strictEqual(call.url, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.strictEqual(call.opts.method, 'POST');
  assert.strictEqual(call.opts.headers.Authorization, 'Bearer secret');
  assert.strictEqual(call.opts.headers['content-type'], 'application/json');
  assert.strictEqual(call.body.model, 'glm-4.7-flash');
  assert.strictEqual(call.body.n, 1);
  assert.deepStrictEqual(call.body.messages, [{ role: 'user', content: 'review this' }]);
  assert.strictEqual(r.text, 'reviewed');
  assert.deepStrictEqual(r.usage, { inputTokens: 7, outputTokens: 2, totalTokens: 9 });
  assert.strictEqual(r.snapshot.source, 'zai-usage');
  assert.deepStrictEqual(r.snapshot.data.windows.map((w) => [w.label, w.used, w.limit]), [
    ['Z.AI · requests today', 6, 50],
    ['Z.AI · tokens this minute', 1000, 20000],
  ]);
});

test('Z.AI accepts every listed model and rejects an unknown one', async () => {
  const seen = [];
  const fetch = async (_url, opts) => {
    seen.push(JSON.parse(opts.body).model);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  };
  for (const model of ['glm-4.5-flash', 'glm-4.6v-flash']) {
    await apiChat({ id: 'zai', key: 'k', model, messages: [{ role: 'user', content: 't' }], fetch });
  }
  assert.deepStrictEqual(seen, ['glm-4.5-flash', 'glm-4.6v-flash']);
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', model: 'glm-9', messages: [{ role: 'user', content: 't' }], fetch }),
    /unknown Z\.AI model/,
  );
});

test('Z.AI and Alibaba run one request at a time and queue the rest', async () => {
  for (const id of ['zai', 'alibaba']) {
    const queue = createSerialQueue();
    let inFlight = 0;
    let maxInFlight = 0;
    const releases = [];
    const fetch = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => releases.push(resolve));
      inFlight -= 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    };
    const run = () => apiChat({ id, key: 'k', messages: [{ role: 'user', content: 't' }], fetch, queue });
    const first = run();
    const second = run();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(releases.length, 1, `${id} started both requests`);
    assert.strictEqual(maxInFlight, 1);
    releases.shift()();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(releases.length, 1, `${id} did not start the queued request`);
    assert.strictEqual(maxInFlight, 1);
    releases.shift()();
    await Promise.all([first, second]);
    assert.strictEqual(maxInFlight, 1);
  }
});

test('the zai adapter is read-only, takes no powers, and uses the registry default', async () => {
  let body = null;
  const fetch = async (_url, opts) => {
    body = JSON.parse(opts.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  };
  const ad = createAdapters({ apiKeys: () => 'key', fetch, platform: 'linux', env: { PATH: 'x' } });
  const r = await ad.zai.run({ task: 'summarise', mode: 'read', cwd: '/p', signal: new AbortController().signal, onLine() {} });
  assert.strictEqual(body.model, 'glm-4.7-flash');
  assert.strictEqual(r.result, 'ok');
  assert.strictEqual(r.readOnly, true);
  await assert.rejects(ad.zai.run({ task: 't', mode: 'edit', cwd: '/p', signal: new AbortController().signal, onLine() {} }), /read-only/);
  await assert.rejects(ad.zai.run({ task: 't', mode: 'read', powers: ['capture'], cwd: '/p', signal: new AbortController().signal, onLine() {} }), /no powers/);
});

test('a provider with no rate-limit headers yields no snapshot, so the gauge stays a dash', () => {
  assert.strictEqual(rateSnapshot(apiWorker('zai'), {}), null);
  assert.strictEqual(rateSnapshot(apiWorker('alibaba'), {}), null);
});

test('a 429 records status, Retry-After, request id and a redacted body', async () => {
  const fetch = async () => new Response('{"error":{"message":"slow down"},"api_key":"sk-live-secret"}', {
    status: 429,
    headers: { 'retry-after': '17', 'x-request-id': 'req_123' },
  });
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() }),
    (e) => {
      assert.strictEqual(e.rateLimit.status, 429);
      assert.strictEqual(e.rateLimit.retryAfter, '17');
      assert.strictEqual(e.rateLimit.retryAfterMs, 17_000);
      assert.strictEqual(e.rateLimit.requestId, 'req_123');
      assert.match(e.rateLimit.body, /\[redacted\]/);
      assert.doesNotMatch(e.rateLimit.body, /sk-live-secret/);
      return true;
    },
  );
});

test('a 429 names what the provider said, so an overloaded service is not read as our own limit', async () => {
  // 30 Nov: both Z.AI failures were code 1305, "The service may be temporarily overloaded", shown only as "rate limit".
  // 1 Dec: an overload is retried twice first (spec change); the error after that is unchanged.
  let calls = 0;
  const waits = [];
  const fetch = async () => { calls++; return new Response('{"error":{"code":"1305","message":"The service may be temporarily overloaded, please try again later"}}', { status: 429 }); };
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), sleep: async (ms) => { waits.push(ms); } }),
    (e) => {
      assert.match(e.message, /^zai rate limit \(429\): cooling down/, 'the cooldown still matches');
      assert.match(e.message, /provider says: "The service may be temporarily overloaded, please try again later" \(code 1305\)/);
      return true;
    },
  );
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(waits, [20000, 60000]);
});

test('an overloaded provider that recovers on retry returns its reply', async () => {
  let calls = 0;
  const lines = [];
  const fetch = async () => (++calls === 1
    ? new Response('{"error":{"code":"1305","message":"The service may be temporarily overloaded"}}', { status: 429 })
    : new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
  const r = await apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), sleep: async () => {}, onRetry: (l) => lines.push(l) });
  assert.strictEqual(r.text, 'ok');
  assert.deepStrictEqual(lines, ['Z.AI is overloaded; trying again in 20s']);
});

test('a plain 429 (our own limit) is not retried', async () => {
  let calls = 0;
  const fetch = async () => { calls++; return new Response('{"error":{"code":"1302","message":"Rate limit reached"}}', { status: 429 }); };
  await assert.rejects(apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), sleep: async () => {} }), /rate limit \(429\)/);
  assert.strictEqual(calls, 1);
});

test('a failed request names its cause instead of a bare "fetch failed"', async () => {
  // 30 Nov, job 8db9b4d1: Z.AI sent no reply for 5 min and the job said only "fetch failed".
  const fetch = async () => { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }); throw e; };
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() }),
    /zai request failed: no reply within 5 min \(UND_ERR_HEADERS_TIMEOUT\)/,
  );
  const refused = async () => { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); throw e; };
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch: refused, at: AT, queue: createSerialQueue() }),
    /zai request failed: connect ECONNREFUSED \(ECONNREFUSED\)/,
  );
});

test('API workers ask for a streamed reply and fold it, keeping only answer text', async () => {
  // 1 Dec, job cd910ab5: a non-streamed Z.AI call sent no headers for 5 min and Node gave up.
  let body = null;
  const chunks = [
    'data: {"id":"c1","model":"glm-4.7-flash","choices":[{"delta":{"reasoning_content":"thinking..."}}]}\n',
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"de',
    'lta":{"content":"lo"}}]}\n',
    'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n',
    'data: [DONE]\n',
  ];
  const fetch = async (_url, opts) => {
    body = JSON.parse(opts.body);
    const stream = new ReadableStream({ start(c) { for (const s of chunks) c.enqueue(new TextEncoder().encode(s)); c.close(); } });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const r = await apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() });
  assert.strictEqual(body.stream, true);
  assert.strictEqual(r.text, 'Hello');
  assert.strictEqual(r.id, 'c1');
  assert.strictEqual(r.model, 'glm-4.7-flash');
  assert.deepStrictEqual(r.usage, { inputTokens: 5, outputTokens: 2, totalTokens: 7 });
});

test('the real overload wait works with an abort signal (3.1.4 shipped "abort is not defined")', async () => {
  let calls = 0;
  const fetch = async () => (++calls === 1
    ? new Response('{"error":{"code":"1305","message":"The service may be temporarily overloaded"}}', { status: 429 })
    : new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
  const ctl = new AbortController();
  const r = await apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), signal: ctl.signal, overloadWaits: [5] });
  assert.strictEqual(r.text, 'ok');
  assert.strictEqual(calls, 2);
});

// 3.1.6: free providers and key recognition (plan 2026-12-02-free-providers, Task 1).
test('recognizeKey names a provider by key format only', () => {
  const { recognizeKey } = require('../api-workers');
  assert.deepStrictEqual(recognizeKey(`gsk_${'A1b2'.repeat(12)}`), ['groq']);
  assert.deepStrictEqual(recognizeKey(`  sk-or-v1-${'ab12'.repeat(16)} `), ['openrouter']);
  assert.deepStrictEqual(recognizeKey(`${'0f'.repeat(16)}.AbCdEfGh12345678`), ['zai']);
  assert.deepStrictEqual(recognizeKey(`AIza${'Sy_x-'.repeat(7)}`), ['gemini']);
  assert.deepStrictEqual(recognizeKey(`freellmapi-${'aB3_'.repeat(5)}`), ['freellmapi']);
  assert.deepStrictEqual(recognizeKey('0f'.repeat(24) + 'a'), [], 'a long hex key with no dot is not Z.AI');
  assert.deepStrictEqual(recognizeKey('a'.repeat(32)), [], 'a Mistral-style key has no unique prefix');
  assert.deepStrictEqual(recognizeKey(''), []);
  assert.deepStrictEqual(recognizeKey(null), []);
});

test('every API worker is read-only, serial-safe and labelled for training', () => {
  const ids = API_WORKERS.map((w) => w.id);
  for (const id of ['gemini', 'openrouter', 'mistral', 'freellmapi']) assert.ok(ids.includes(id), id);
  const accents = new Set();
  for (const w of API_WORKERS) {
    assert.strictEqual(w.readOnly, true, w.id);
    assert.strictEqual(typeof w.serial, 'boolean', w.id);
    assert.strictEqual(new URL(w.keyUrl).protocol, 'https:', w.id);
    assert.strictEqual(typeof w.trains, 'boolean', w.id);
    assert.ok(w.models.length >= 1 && w.models.length <= 4 && w.models.includes(w.defaultModel), w.id);
    const base = new URL(w.baseUrl);
    assert.ok(base.protocol === 'https:' || (base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)), w.id);
    assert.match(w.accent, /^#[0-9a-f]{6}$/, w.id);
    assert.ok(!['#a78bfa', '#5eead4'].includes(w.accent), `${w.id} uses a brand colour`);
    assert.ok(!accents.has(w.accent), `${w.id} shares an accent`);
    accents.add(w.accent);
    assert.match(w.initials, /^[A-Z0-9.]{1,2}$/, w.id);
    assert.strictEqual(typeof w.limits, 'string', w.id);
  }
  assert.deepStrictEqual(API_WORKERS.filter((w) => w.trains).map((w) => w.id).sort(), ['freellmapi', 'gemini', 'mistral']);
  for (const id of ['gemini', 'openrouter', 'mistral', 'freellmapi']) {
    const w = apiWorker(id);
    assert.strictEqual(w.serial, true, id);
    assert.strictEqual(w.enabledByDefault, false, id);
  }
  assert.ok(apiWorker('openrouter').models.every((m) => m.endsWith(':free')));
  assert.deepStrictEqual([...apiWorker('freellmapi').models], ['auto']);
  assert.strictEqual(apiWorker('freellmapi').label, 'FreeLLMAPI (local)');
  assert.strictEqual(new URL(apiWorker('freellmapi').baseUrl).port, '31415');
});

// 3.1.6: a registry entry is all a new provider needs; the worker list fills itself in.
test('withApiWorkers adds a missing API worker, off, and keeps listed ones as they are', () => {
  const { withApiWorkers } = require('../api-workers');
  const listed = [{ id: 'zai', label: 'Z.AI (GLM 4.7 Flash)', launch: { command: 'zai', args: [] }, enabled: true }];
  const out = withApiWorkers(listed);
  assert.strictEqual(out[0], listed[0]);
  assert.deepStrictEqual(out.map((w) => w.id), ['zai', 'groq', 'alibaba', 'gemini', 'openrouter', 'mistral', 'freellmapi']);
  const gem = out.find((w) => w.id === 'gemini');
  assert.strictEqual(gem.enabled, false);
  assert.strictEqual(gem.label, 'Gemini');
  assert.strictEqual(gem.model, 'gemini-3.8-flash');
  assert.deepStrictEqual(gem.launch, { command: 'gemini', args: [] });
});

// 3.1.6: no hand-written provider lists elsewhere in the main process.
test('a new registry provider is persisted, projected, migrated and takes no powers', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { workerPowers } = require('../powers');
  const { FILES } = require('../migrate');
  const { writeSavedSnapshots, readSavedSnapshots } = require('../snapshots');
  const { projectSnapshot } = require('../wall-state');
  for (const w of API_WORKERS) {
    assert.deepStrictEqual(workerPowers(w.id), [], w.id);
    assert.ok(FILES.includes(w.keyFile), w.keyFile);
  }
  const s = { source: 'openrouter-usage', at: AT, data: { windows: [{ label: 'OpenRouter · requests today', percentUsed: 10 }] } };
  assert.ok(projectSnapshot(s), 'wall shows it');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
  const file = path.join(dir, 's.json');
  writeSavedSnapshots(file, [s]);
  assert.deepStrictEqual(readSavedSnapshots(file).map((x) => x.source), ['openrouter-usage']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// 3.1.7 (R4): the whitespace regex was /s+/, which removed every "s" from provider error text.
test('provider error text keeps its letters (R4)', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: 'Request  too large   for model' } }), { status: 400 });
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() }),
    /zai HTTP 400: Request too large for model$/,
  );
});

// 3.1.7 (R6): two Z.AI jobs ran 10-15 min and failed with a bare "empty response". The stream
// reader now says why: an in-band error, output spent on reasoning, or the finish reason.
test('an empty API stream says why it was empty (R6)', async () => {
  const streamOf = (chunks) => async () => new Response(new ReadableStream({ start(c) { for (const s of chunks) c.enqueue(new TextEncoder().encode(s)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const run = (chunks) => apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch: streamOf(chunks), at: AT, queue: createSerialQueue() });
  await assert.rejects(run([
    'data: {"choices":[{"delta":{"reasoning_content":"aaaa"}}]}\n',
    'data: {"error":{"message":"context too long","code":"1261"}}\n',
  ]), /^Error: zai stream error: context too long$/);
  await assert.rejects(run([
    'data: {"choices":[{"delta":{"reasoning_content":"abcde"}}]}\n',
    'data: {"choices":[{"delta":{"reasoning_content":"fgh"},"finish_reason":"length"}]}\n',
    'data: [DONE]\n',
  ]), /^Error: zai used its whole output on reasoning \(finish_reason length, 8 reasoning chars\)$/);
  await assert.rejects(run([
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
    'data: [DONE]\n',
  ]), /^Error: zai returned an empty response \(finish_reason stop\)$/);
  await assert.rejects(run(['data: [DONE]\n']), /^Error: zai returned an empty response \(finish_reason none\)$/);
});

// 3.1.7 final review: provider text was cut before the key was redacted (HTTP error and stream error),
// and the 429 path quoted the provider without redaction at all.
test('a key echoed by the provider never reaches the error, even in part', async () => {
  const key = 'zk_SECRETSECRETSECRET';
  const call = (fetch) => apiChat({ id: 'zai', key, messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() });
  const leaks = (e) => !e.message.includes('zk_SEC');
  const long = `${'x'.repeat(190)} ${key}`;
  await assert.rejects(call(async () => new Response(JSON.stringify({ error: { message: long } }), { status: 400 })), leaks);
  await assert.rejects(call(async () => new Response(JSON.stringify({ error: { message: `bad ${key}` } }), { status: 429 })), leaks);
  const stream = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ error: { message: long } })}\n`)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(call(stream), leaks);
});

// 7 Dec: the desktop app listens on 31415, so Cortex (3001 only) never found it. Docker installs use 3001,
// maybe on IPv6 loopback only. Try each in turn; the error says what to do.
test('FreeLLMAPI tries the desktop port, then 3001 on both loopbacks', async () => {
  const urls = [];
  const refused = () => { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); return e; };
  const sse = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\ndata: [DONE]\n')); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const call = (fetch) => apiChat({ id: 'freellmapi', key: `freellmapi-${'aB3_'.repeat(5)}`, messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue() });
  const r = await call(async (url) => { urls.push(url); if (url.startsWith('http://127.0.0.1')) throw refused(); return sse(); });
  assert.strictEqual(r.text, 'hi');
  assert.deepStrictEqual(urls, ['http://127.0.0.1:31415/v1/chat/completions', 'http://127.0.0.1:3001/v1/chat/completions', 'http://[::1]:3001/v1/chat/completions']);
  await assert.rejects(call(async () => { throw refused(); }), /^Error: FreeLLMAPI is not running \(tried ports 31415 and 3001\): start the FreeLLMAPI app$/);
});

test('freeLlmApiPort finds the running app with no key, and ignores another app on the port', async () => {
  const { freeLlmApiPort } = require('../api-workers');
  const seen = [];
  const ping = () => new Response('{"status":"ok","timestamp":"2026-12-07T01:51:22.224Z"}');
  assert.strictEqual(await freeLlmApiPort({ fetch: async (url, o) => { seen.push([url, o.headers]); return ping(); } }), 31415);
  assert.deepStrictEqual(seen, [['http://127.0.0.1:31415/api/ping', undefined]]);
  assert.strictEqual(await freeLlmApiPort({ fetch: async (url) => { if (url.includes('31415')) throw new TypeError('fetch failed'); return ping(); } }), 3001);
  assert.strictEqual(await freeLlmApiPort({ fetch: async () => new Response('<!doctype html>') }), null);
});

// 7 Dec, job 6fc9dd23: 233823 reasoning chars over 15 min, then finish_reason length and no answer.
test('Z.AI is asked once more with thinking off when reasoning used the whole output', async () => {
  const bodies = [];
  const lines = [];
  const out = () => new Response(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }), { status: 200 });
  const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  const call = (id, reply) => apiChat({ id, key: 'k', messages: [{ role: 'user', content: 't' }], fetch: async (u, o) => { bodies.push(JSON.parse(o.body)); return reply(); }, at: AT, queue: createSerialQueue(), overloadWaits: [], onRetry: (l) => lines.push(l) });
  assert.strictEqual((await call('zai', () => (bodies.length === 1 ? out() : ok()))).text, 'ok');
  assert.deepStrictEqual(bodies.map((b) => b.thinking), [undefined, { type: 'disabled' }]);
  assert.match(lines[0], /thinking off/);
  bodies.length = 0;
  await assert.rejects(call('zai', out), /whole output on reasoning/);
  assert.strictEqual(bodies.length, 2, 'only one extra go');
  bodies.length = 0;
  await assert.rejects(call('mistral', out), /whole output on reasoning/);
  assert.strictEqual(bodies.length, 1, 'no such switch for this provider');
});

// 3.1.7: on 6 Dec Z.AI failed 2 of 9 jobs with HTTP 500 ("Network error ... try again later",
// "Operation failed") and one job held its stream open for 13 min with nothing, then ended empty.
test('apiChat retries a provider server error (5xx) like an overload, not a client error', async () => {
  let calls = 0;
  const lines = [];
  const fetch = async () => (++calls === 1
    ? new Response('{"error":{"message":"Operation failed"}}', { status: 500 })
    : new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
  const r = await apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), overloadWaits: [5], onRetry: (l) => lines.push(l) });
  assert.strictEqual(r.text, 'ok');
  assert.strictEqual(calls, 2);
  assert.match(lines[0], /server error \(HTTP 500\); trying again in/);
  let bad = 0;
  const fetch400 = async () => { bad++; return new Response('{"error":{"message":"bad model"}}', { status: 400 }); };
  await assert.rejects(apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch: fetch400, at: AT, queue: createSerialQueue(), overloadWaits: [5] }), /HTTP 400/);
  assert.strictEqual(bad, 1, 'a 400 is our request, retrying will not help');
});

test('apiChat gives up on a stream that sends nothing for the stall window, and retries it', async () => {
  let calls = 0;
  const hung = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n')); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  const fetch = async () => (++calls === 1 ? hung() : ok());
  const r = await apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch, at: AT, queue: createSerialQueue(), overloadWaits: [5], stallMs: 30 });
  assert.strictEqual(r.text, 'ok');
  assert.strictEqual(calls, 2);
  await assert.rejects(
    apiChat({ id: 'zai', key: 'k', messages: [{ role: 'user', content: 't' }], fetch: async () => hung(), at: AT, queue: createSerialQueue(), overloadWaits: [], stallMs: 30 }),
    /zai stream stalled: no data for \d+ min \(3 reasoning chars so far\)/,
  );
});

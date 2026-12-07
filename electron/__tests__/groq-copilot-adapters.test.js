'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createAdapters } = require('../job-adapters');
const { createJobRunner, RATE_RE } = require('../jobs');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'jobs', n), 'utf8');
const sig = () => new AbortController().signal;
const HOST = { PATH: 'x' };

function fakeSpawn({ stdout = '', stderr = '', code = 0 } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 4242;
    child.kill = () => {};
    calls.push({ cmd, args, opts, child });
    setImmediate(() => {
      child.stderr.end(stderr);
      child.stdout.end(stdout);
      setTimeout(() => child.emit('close', code), 5);
    });
    return child;
  };
  return { spawn, calls };
}

test('Groq request uses gpt-oss-120b, n=1, no banned sampling fields, and emits header usage', async () => {
  const calls = [];
  const snapshots = [];
  const fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }), {
      status: 200,
      headers: {
        'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '999', 'x-ratelimit-reset-requests': '2m',
        'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '7999', 'x-ratelimit-reset-tokens': '10s',
      },
    });
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, resolve: (c) => c, env: HOST, platform: 'linux', fetch, groqKey: 'key', groqUsage: (s) => snapshots.push(s) });
  const lines = [];
  const r = await ad.groq.run({ task: 'explain this diff', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.strictEqual(calls[0].opts.headers.Authorization, 'Bearer key');
  assert.strictEqual(calls[0].body.model, 'openai/gpt-oss-120b');
  assert.strictEqual(calls[0].body.n, 1);
  for (const k of ['logprobs', 'logit_bias', 'top_logprobs']) assert.ok(!(k in calls[0].body), k);
  assert.ok(calls[0].body.messages.every((m) => !('name' in m)));
  assert.deepStrictEqual(lines, ['ok']);
  assert.deepStrictEqual(r.usage, { inputTokens: 4, outputTokens: 1, totalTokens: 5 });
  assert.strictEqual(snapshots.length, 1);
  assert.strictEqual(snapshots[0].data.windows.length, 2);
});

test('Groq is read-only and rejects powers; 429 has a rate-limit message and cools the worker', async () => {
  const fetch = async () => new Response('{}', { status: 429, headers: { 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '2m', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '10s' } });
  const ad = createAdapters({ spawn: fakeSpawn().spawn, resolve: (c) => c, env: HOST, platform: 'linux', groqKey: 'key', fetch });
  await assert.rejects(ad.groq.run({ task: 't', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} }), /read-only/);
  await assert.rejects(ad.groq.run({ task: 't', mode: 'read', powers: ['capture'], cwd: '/p', signal: sig(), onLine() {} }), /no powers/);
  assert.strictEqual(RATE_RE.test('groq rate limit (429): cooling down'), true);
  const runner = createJobRunner({
    adapters: { groq: ad.groq },
    getProjectPath: () => '/p',
    gitChanged: async () => [],
  });
  const done = new Promise((resolve) => runner.onUpdate((j) => { if (j.state === 'error') resolve(j); }));
  runner.start({ worker: 'groq', task: 't', mode: 'read' });
  await done;
  assert.ok(runner.coolingUntil('groq') > Date.now());
});

test('Copilot parses final text, resolved model and usage; write is allowed only for edits', async () => {
  const f = fakeSpawn({ stdout: fx('copilot-ok.jsonl') });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux' });
  const lines = [];
  const r = await ad.copilot.run({ task: 'review this', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  const a = f.calls[0].args;
  assert.match(a[a.indexOf('-p') + 1], /^review this/);
  assert.strictEqual(a[a.indexOf('--model') + 1], 'auto');
  assert.strictEqual(a[a.indexOf('--output-format') + 1], 'json');
  const pairs = (args, flag) => args.flatMap((x, i) => (x === flag ? [args[i + 1]] : []));
  assert.deepStrictEqual(pairs(a, '--deny-tool'), ['shell', 'write']);
  assert.ok(!pairs(a, '--allow-tool').includes('write'));
  assert.deepStrictEqual(lines, ['ok']);
  assert.strictEqual(r.result, 'ok');
  assert.strictEqual(r.model, 'gpt-6-luna');
  assert.strictEqual(r.usage.inputTokens, 18473);
  assert.strictEqual(r.usage.outputTokens, 5);
  assert.strictEqual(r.usage.premiumRequests, 1);
  assert.strictEqual(r.usage.totalNanoAiu, 208039500);
  const edit = await ad.copilot.run({ task: 'edit this', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  const e = f.calls[1].args;
  assert.deepStrictEqual(pairs(e, '--deny-tool'), ['shell']);
  assert.ok(pairs(e, '--allow-tool').includes('write'));
  assert.strictEqual(edit.model, 'gpt-6-luna');
  await assert.rejects(ad.copilot.run({ task: 't', mode: 'read', model: 'gpt-5.4', cwd: '/p', signal: sig(), onLine() {} }), /unknown copilot model/);
  await ad.copilot.run({ task: 't', mode: 'read', model: 'claude-sonnet-5.5', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(pairs(f.calls[2].args, '--model')[0], 'claude-sonnet-5.5');
});

test('Copilot is told it has no shell, so it does not plan checks it cannot run', async () => {
  // jobs 97ef8c46, ced39eb1, 1b666880 (22 Nov): told to run py_compile, denied, reported partial
  const f = fakeSpawn({ stdout: fx('copilot-ok.jsonl') });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux' });
  await ad.copilot.run({ task: 'fix it', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args;
  const prompt = a[a.indexOf('-p') + 1];
  assert.match(prompt, /^fix it/);
  assert.match(prompt, /no shell/i);
  assert.match(prompt, /remaining/);
  assert.match(prompt, /does not make the job partial/, 'doc edits were all partial over the validator alone');
});

test('local-llm sends the task to llama-server, strips thinking, and is read-only', async () => {
  const { createAdapters, probeWorkers } = require('../job-adapters');
  const calls = [];
  const fetch = async (url, init) => {
    if (url.endsWith('/v1/models')) return { ok: true, json: async () => ({ data: [{ id: 'other', status: { value: 'unloaded' } }, { id: 'qwen3:4B', status: { value: 'loaded' } }] }) };
    calls.push([url, JSON.parse(init.body)]); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '<think>hmm</think>\nThree maps fail cover checks.' } }], usage: { prompt_tokens: 40, completion_tokens: 6 } }) }; };
  let up = 'http://127.0.0.1:8080';
  const a = createAdapters({ fetch, localLlm: () => up })['local-llm'];
  const lines = [];
  const r = await a.run({ task: 'Summarise: ...', mode: 'read', signal: new AbortController().signal, onLine: (l) => lines.push(l) });
  assert.strictEqual(calls[0][0], 'http://127.0.0.1:8080/v1/chat/completions');
  assert.strictEqual(calls[0][1].chat_template_kwargs.enable_thinking, false);
  assert.strictEqual(calls[0][1].model, 'qwen3:4B', 'a router server gets the loaded model');
  assert.deepStrictEqual(r, { result: 'Three maps fail cover checks.', readOnly: true, usage: { inputTokens: 40, outputTokens: 6 } });
  assert.deepStrictEqual(lines, ['Three maps fail cover checks.']);
  await assert.rejects(a.run({ task: 'x', mode: 'edit', signal: new AbortController().signal, onLine() {} }), /read-only/);
  up = null;
  await assert.rejects(a.run({ task: 'x', mode: 'read', signal: new AbortController().signal, onLine() {} }), /not reachable/);
  let live = false;
  const p = probeWorkers({ execFile: (c, a2, o, cb) => cb(null, ''), resolve: (c) => c, exists: () => false, launch: (cmd, args) => ({ command: cmd, args }), localLlmUp: () => live });
  assert.strictEqual(p.isAvailable('local-llm'), false);
  assert.match(p.reasonFor('local-llm'), /llama-server/);
  live = true;
  assert.strictEqual(p.isAvailable('local-llm'), true);
});

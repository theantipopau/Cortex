'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createAdapters, probeWorkers, freebuffTrustShim } = require('../job-adapters');
// 19 Dec: the adapters unref their timers so they never hold the app open. With nothing else
// alive (CI runners), the test process emptied its event loop mid-test; this keeps it alive.
const keepAlive = setInterval(() => {}, 60 * 1000);
test.after(() => clearInterval(keepAlive));

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'jobs', n), 'utf8');

// fake spawn: replays stdout text, then exits with code
function fakeSpawn({ stdout = '', stderr = '', code = 0, hang = false } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdinText = '';
    child.stdin.on('data', (d) => { child.stdinText += d; });
    child.pid = 4242;
    child.killed = [];
    child.kill = (s) => { child.killed.push(s); };
    calls.push({ cmd, args, opts, child });
    if (!hang) {
      setImmediate(() => {
        child.stderr.end(stderr);
        child.stdout.end(stdout);
        setTimeout(() => child.emit('close', code), 10);
      });
    }
    return child;
  };
  return { spawn, calls };
}
const HOST = { PATH: 'x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', CLAUDE_CODE_GIT_BASH_PATH: 'g', ANTHROPIC_BASE_URL: 'u' };
const mk = (o) => {
  const f = fakeSpawn(o);
  return { f, ad: createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux' }) };
};
const sig = () => new AbortController().signal;

test('claude adapter passes model, effort medium, acceptEdits, allowedTools, disallowedTools Bash, strict-mcp-config and stream-json', async () => {
  const { f, ad } = mk({ stdout: fx('claude-ok.jsonl') });
  await ad['claude-sonnet'].run({ task: 'do it', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args;
  const val = (flag) => a[a.indexOf(flag) + 1];
  assert.strictEqual(a[0], '-p');
  assert.ok(!a.includes('do it'));
  assert.strictEqual(f.calls[0].child.stdinText, 'do it');
  assert.strictEqual(val('--model'), 'sonnet');
  assert.strictEqual(val('--tools'), 'Read,Edit,Write,MultiEdit,Glob,Grep');
  assert.strictEqual(val('--setting-sources'), 'user');
  assert.strictEqual(val('--effort'), 'medium');
  assert.strictEqual(val('--output-format'), 'stream-json');
  assert.ok(a.includes('--verbose'));
  assert.strictEqual(val('--permission-mode'), 'acceptEdits');
  assert.strictEqual(val('--allowedTools'), 'Read,Edit,Write,MultiEdit,Glob,Grep');
  assert.strictEqual(val('--disallowedTools'), 'Bash,NotebookEdit,PowerShell,Task,Agent,WebFetch,WebSearch,Edit(.cortex/allowed-commands.json),Edit(.mcp.json),Edit(.cortex/installed-mcp.json)');
  assert.ok(a.includes('--strict-mcp-config'));
  assert.strictEqual(f.calls[0].opts.cwd, '/p');
  assert.strictEqual(f.calls[0].opts.windowsHide, true);
  assert.ok(!f.calls[0].opts.shell);
});

test('claude haiku and read mode', async () => {
  const { f, ad } = mk({ stdout: fx('claude-ok.jsonl') });
  await ad['claude-haiku'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args;
  assert.strictEqual(a[a.indexOf('--model') + 1], 'haiku');
  assert.strictEqual(a[a.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.strictEqual(a[a.indexOf('--allowedTools') + 1], 'Read,Glob,Grep');
  assert.strictEqual(a[a.indexOf('--disallowedTools') + 1], 'Edit,Write,MultiEdit,Bash,NotebookEdit,PowerShell,Task,Agent,WebFetch,WebSearch');
});

test('claude adapter emits text lines via onLine and returns the final result text', async () => {
  const { ad } = mk({ stdout: fx('claude-ok.jsonl') });
  const lines = [];
  const r = await ad['claude-sonnet'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.deepStrictEqual(lines, ['ok']);
  assert.deepStrictEqual(r, { result: 'ok', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.004 }, model: 'claude-haiku-5-5' });
});

test('antigravity adapter args and parsing', async () => {
  const { f, ad } = mk({ stdout: fx('agy-ok.jsonl') });
  const lines = [];
  const r = await ad.antigravity.run({ task: 'look', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  const a = f.calls[0].args;
  assert.ok(a[0].startsWith('-p=look\n') && /Read-only: do not run shell commands or scripts; read files only/.test(a[0]));
  assert.strictEqual(a[a.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(!a.includes('--dangerously-skip-permissions'));
  assert.deepStrictEqual(lines, ['ok']);
  assert.strictEqual(r.result, 'ok');
});

test('antigravity falls back to streamed text when result.response is empty, and errors when both are empty', async () => {
  const ev = (o) => JSON.stringify(o);
  const delta = ev({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'found it' } });
  const done = ev({ event: 'result', result: { status: 'SUCCESS', response: '' } });
  const r = await mk({ stdout: `${delta}\n${done}\n` }).ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'found it');
  await assert.rejects(mk({ stdout: `${done}\n` }).ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }), /empty response/);
});

test('antigravity read mode only: edit mode is refused (no way to deny shell while allowing edits)', async () => {
  const { f, ad } = mk({ stdout: fx('agy-ok.jsonl') });
  await assert.rejects(ad.antigravity.run({ task: 't', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} }), /antigravity jobs are read-only/);
  assert.strictEqual(f.calls.length, 0);
});

test('freebuff adapter calls start_thread then run_turn and returns output, unrestricted true', async () => {
  const calls = [];
  const client = {
    async callTool(req) {
      calls.push(req);
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'done', result: { output: 'hello' } } };
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const lines = [];
  const r = await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.deepStrictEqual(calls[0], { name: 'start_thread', arguments: { cwd: '/p' } });
  assert.deepStrictEqual(calls[1], { name: 'run_turn', arguments: { sessionId: 's1', text: 'go' } });
  assert.strictEqual(r.result, 'hello');
  assert.strictEqual(r.unrestricted, true);
  assert.strictEqual(r.diagnostics.turn.outputChars, 5);
  assert.strictEqual(r.diagnostics.taskSubmittedAt > 0, true);
  assert.deepStrictEqual(lines, ['hello']);
  assert.strictEqual(calls[calls.length - 1], 'close');
});

test('freebuff runs a ready session that has no Freebuff chat id yet, watching it by its session id', async () => {
  // freebuff-mcp 0.2.8 returns threadId only once Freebuff assigns a chat id; until then it keys progress by the
  // session id. Requiring both failed two healthy starts on 30 Nov ("start_thread returned no sessionId/threadId").
  const calls = [];
  const client = {
    async callTool(req) {
      calls.push(req);
      if (req.name === 'start_thread') return { structuredContent: { ok: true, sessionId: 's1', backend: 'cli', state: 'ready' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'completed', result: { output: 'hello' } } };
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const r = await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'hello');
  assert.deepStrictEqual(calls.find((c) => c.name === 'run_turn').arguments, { sessionId: 's1', text: 'go' });
  const watch = calls.find((c) => c.name === 'watch_thread');
  if (watch) assert.strictEqual(watch.arguments.threadId, 's1');
});

test('freebuff with no session id at all still fails clearly', async () => {
  const client = { async callTool(req) { return req.name === 'start_thread' ? { structuredContent: { state: 'ready' } } : {}; }, async close() {} };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} }), /start_thread returned no sessionId/);
});

test('freebuff abort calls stop_thread then close', async () => {
  const calls = [];
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') await new Promise(() => {});
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const ctl = new AbortController();
  const p = ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: ctl.signal, onLine() {} });
  await new Promise((r) => setTimeout(r, 20));
  ctl.abort();
  await assert.rejects(p, /aborted/);
  assert.deepStrictEqual(calls.filter((c) => c !== 'watch_thread'), ['start_thread', 'run_turn', 'stop_thread', 'close']);
});

test('abort kills the child (tree-kill on Windows via taskkill /T /F /PID)', async () => {
  const f = fakeSpawn({ hang: true });
  const execs = [];
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'win32', execFile: (c, a) => execs.push([c, a]) });
  const ctl = new AbortController();
  const p = ad['claude-sonnet'].run({ task: 't', mode: 'read', cwd: '/p', signal: ctl.signal, onLine() {} });
  ctl.abort();
  await assert.rejects(p, /aborted/);
  assert.deepStrictEqual(execs, [['taskkill', ['/T', '/F', '/PID', '4242']]]);
});

test('abort kills the child with SIGTERM off Windows', async () => {
  const f = fakeSpawn({ hang: true });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'linux' });
  const ctl = new AbortController();
  const p = ad['claude-sonnet'].run({ task: 't', mode: 'read', cwd: '/p', signal: ctl.signal, onLine() {} });
  ctl.abort();
  await assert.rejects(p, /aborted/);
  assert.deepStrictEqual(f.calls[0].child.killed, ['SIGTERM']);
});

test('non-zero exit with no result throws with the last stderr line (max 200 chars)', async () => {
  const { ad } = mk({ stdout: '', stderr: 'first\n' + 'x'.repeat(300) + '\n', code: 1 });
  await assert.rejects(ad['claude-haiku'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }),
    (e) => e.message === 'x'.repeat(200));
});

test('claude is_error result throws', async () => {
  const out = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' }) + '\n';
  const { ad } = mk({ stdout: out, code: 1 });
  await assert.rejects(ad['claude-haiku'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }), /boom/);
});

test('env passed is the session scrubbed env', async () => {
  const { f, ad } = mk({ stdout: fx('claude-ok.jsonl') });
  await ad['claude-haiku'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  const env = f.calls[0].opts.env;
  assert.strictEqual(env.CLAUDECODE, undefined);
  assert.strictEqual(env.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.strictEqual(env.ANTHROPIC_BASE_URL, undefined);
  assert.strictEqual(env.CLAUDE_CODE_GIT_BASH_PATH, 'g');
  assert.strictEqual(env.PATH, 'x');
});

test('antigravity stops after its own cap and kills the child', async () => {
  const f = fakeSpawn({ hang: true });
  let fire; let cleared = 0;
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'linux',
    setTimeout: (fn, ms) => { fire = fn; assert.strictEqual(ms, 300000); return 1; }, clearTimeout: () => { cleared++; } });
  const p = ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  fire();
  await assert.rejects(p, /antigravity job stopped after 5 min with no activity \(it may have been waiting for a tool approval\)/);
  assert.deepStrictEqual(f.calls[0].child.killed, ['SIGTERM']);
  assert.ok(cleared >= 1);
});

test('antigravity permission/approval event aborts immediately', async () => {
  const out = fx('agy-ok.jsonl').split('\n').slice(0, 2).join('\n') + '\n'
    + JSON.stringify({ event: 'permission_request', tool: 'run_command' }) + '\n';
  const f = fakeSpawn({ stdout: out, code: 0 });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'linux' });
  await assert.rejects(ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }),
    /antigravity asked for a tool approval; read-only jobs cannot approve tools/);
  assert.deepStrictEqual(f.calls[0].child.killed, ['SIGTERM']);
});

test('a denied command mid-run does not end an Antigravity job that still answers', async () => {
  const out = [
    { event: 'step_update', step_update: { step_type: 'run_command', state: 'ERROR', tool_info: { error: { message: 'permission check failed: user denied permission to run command' } } } },
    { event: 'result', result: { status: 'SUCCESS', response: 'read the files instead: all good' } },
  ].map((o) => `${JSON.stringify(o)}${String.fromCharCode(10)}`).join('');
  const { ad } = mk({ stdout: out });
  const lines = [];
  const r = await ad.antigravity.run({ task: 'look', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(r.result, 'read the files instead: all good');
  assert.ok(lines.some((l) => l.startsWith('(denied) permission check failed')));
});

test('antigravity shows tool calls, labels a missing file as a tool error and re-arms its idle cap', async () => {
  const out = [
    { event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_info: { name: 'read_file', parameters: { Path: 'C:/p/crates/apu.rs' } } } },
    { event: 'step_update', step_update: { step_type: 'tool', state: 'ERROR', tool_info: { name: 'read_file', error: { type: 'TOOL_ERROR', message: 'file does not exist' } } } },
    { event: 'result', result: { status: 'SUCCESS', response: 'ranked list' } },
  ].map((o) => JSON.stringify(o) + String.fromCharCode(10)).join('');
  let armed = 0;
  const f = fakeSpawn({ stdout: out });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'linux', setTimeout: () => { armed++; return armed; }, clearTimeout: () => {} });
  const lines = [];
  const r = await ad.antigravity.run({ task: 'look', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(r.result, 'ranked list');
  assert.ok(lines.includes('· read_file crates/apu.rs'));
  assert.ok(lines.includes('(tool error) read_file: file does not exist'));
  assert.strictEqual(armed, 4, 'armed at start and again for each of the three lines');
});

test('the recorded permission denial becomes the specific blocked-command error', async () => {
  const { ad } = mk({ stdout: fx('agy-permission.jsonl') });
  await assert.rejects(
    ad.antigravity.run({ task: 'run a test', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }),
    /antigravity: command blocked by permission check/,
  );
});

test('a task that looks like a CLI flag never appears as its own argv entry', async () => {
  for (const task of ['--dangerously-skip-permissions', '--permission-mode=bypassPermissions']) {
    const { f, ad } = mk({ stdout: fx('claude-ok.jsonl') });
    await ad['claude-sonnet'].run({ task, mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
    assert.ok(!f.calls[0].args.includes(task));
    assert.strictEqual(f.calls[0].child.stdinText, task);
    const g = mk({ stdout: fx('agy-ok.jsonl') });
    await g.ad.antigravity.run({ task, mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
    assert.ok(!g.f.calls[0].args.includes(task));
    assert.ok(g.f.calls[0].args.every((x) => x !== task && !x.startsWith('--dangerously') && !x.startsWith('--permission')));
    assert.ok(g.f.calls[0].args[0].startsWith(`-p=${task}\n`));
  }
});

test('freebuff abort during start_thread stops the thread as soon as ids arrive, then closes', async () => {
  const calls = [];
  let release;
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') { await new Promise((r) => { release = r; }); return { structuredContent: { sessionId: 's1', threadId: 't1' } }; }
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const ctl = new AbortController();
  const p = ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: ctl.signal, onLine() {} });
  await new Promise((r) => setTimeout(r, 20));
  ctl.abort();
  release();
  await assert.rejects(p, /aborted/);
  assert.deepStrictEqual(calls, ['start_thread', 'stop_thread', 'close']);
});

test('freebuff polls watch_thread while run_turn is pending and emits progress text, tools and files', async () => {
  const calls = [];
  let finish;
  const turnDone = new Promise((r) => { finish = r; });
  let polls = 0;
  const client = {
    async callTool(req) {
      calls.push(req);
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return turnDone;
      if (req.name === 'watch_thread') {
        polls++;
        if (polls === 1) return { structuredContent: { events: [
          { sequence: 1, type: 'turn_started' },
          { sequence: 2, type: 'message', message: 'looking at foo' },
          { sequence: 3, type: 'tool_started', tool: 'read_files', files: ['src/a.ts'] },
          { sequence: 4, type: 'message', message: '   ' },
        ], nextSequence: 4 } };
        if (polls === 2) { setImmediate(() => finish({ structuredContent: { result: { output: 'final' } } })); return { structuredContent: { events: [{ sequence: 5, type: 'tool_started', command: 'npm test' }], nextSequence: 5 } }; }
        return new Promise(() => {});
      }
      return {};
    },
    async close() { calls.push({ name: 'close' }); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const lines = [];
  const r = await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.deepStrictEqual(lines.slice(0, 3), ['looking at foo', 'read_files src/a.ts', '$ npm test']);
  assert.strictEqual(lines[lines.length - 1], 'final');
  const w = calls.filter((c) => c.name === 'watch_thread');
  assert.deepStrictEqual(w[0].arguments, { threadId: 't1', afterSequence: 0, timeoutMs: 15000 });
  assert.deepStrictEqual(w[1].arguments, { threadId: 't1', afterSequence: 4, timeoutMs: 15000 });
  assert.strictEqual(r.result, 'final');
});

test('freebuff stops polling after run_turn settles', async () => {
  let polls = 0;
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return { structuredContent: { result: { output: 'x' } } };
      if (req.name === 'watch_thread') { polls++; return { structuredContent: { events: [{ sequence: polls, message: 'm' + polls }], nextSequence: polls } }; }
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  const at = polls;
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(polls, at);
});

test('freebuff reads plan hours from the CLI footer and feeds the app snapshot', async () => {
  let finish;
  let polls = 0;
  const fed = [];
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return new Promise((r) => { finish = r; });
      if (req.name === 'watch_thread') {
        polls++;
        if (polls === 1) return { structuredContent: { events: [{ sequence: 1, message: '12/53 hours remaining' }], nextSequence: 1 } };
        setImmediate(() => finish({ structuredContent: { result: { output: 'done' } } }));
        return new Promise(() => {});
      }
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffUsage: (w) => fed.push(w) });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.usage, undefined);
  assert.strictEqual(r.usageStatus, 'unavailable');
  assert.strictEqual(fed.length, 1);
  assert.strictEqual(fed[0].limit, 53);
});

test('freebuff sends one session id per call (freebuff-mcp 0.2.8 strict schemas) and reports a refused turn', async () => {
  const calls = [];
  const strict = (req) => { const a = req.arguments || {}; return a.sessionId && a.threadId ? { isError: true, content: [{ type: 'text', text: 'Pass either sessionId or threadId, not both.' }] } : null; };
  const client = {
    async callTool(req) {
      calls.push(req);
      const bad = strict(req); if (bad) return bad;
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'completed', result: { output: 'done' } } };
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'done');
  assert.deepStrictEqual(Object.keys(calls.find((c) => c.name === 'run_turn').arguments).sort(), ['sessionId', 'text']);
  const refusing = { async callTool(req) { if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } }; if (req.name === 'run_turn') return { isError: true, content: [{ type: 'text', text: 'Unknown bridge session s1.' }] }; return {}; }, async close() {} };
  const ad2 = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => refusing });
  await assert.rejects(ad2.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }), /refused the turn: Unknown bridge session s1/);
});

test('freebuff empty-turn diagnostics record model, bridge, tool and output stages', async () => {
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'starting' } };
      if (req.name === 'get_thread') return { structuredContent: { model: 'DeepSeek V4.1 Flash' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'done', result: { output: '', completionProven: false } } };
      if (req.name === 'get_thread_progress_summary') return { structuredContent: { state: 'active', turnState: 'running', connected: true, activeTool: null } };
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWithModel: async (_m, fn) => fn() });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', model: 'GLM 5.3 Flash', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, '');
  assert.strictEqual(r.diagnostics.taskSubmittedAt > 0, true);
  assert.strictEqual(r.diagnostics.model.requested, 'GLM 5.3 Flash');
  assert.strictEqual(r.diagnostics.model.active, 'DeepSeek V4.1 Flash');
  assert.strictEqual(r.diagnostics.model.switch, 'not-ready');
  assert.strictEqual(r.diagnostics.turn.completionProven, false);
  assert.strictEqual(r.diagnostics.progress.toolCalls, 0);
  assert.deepStrictEqual(r.diagnostics.bridge, { state: 'active', turnState: 'running', phase: null, connected: true, stale: null, activeTool: null, lastError: null });
});

test('freebuff fails a turn that came back mid-task waiting for input', async () => {
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'waiting_for_user', result: { output: 'Now let me run the test suite for the crate.' } } };
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} }), /stopped mid-task waiting for input \(last words: "Now let me run the test suite/);
});

test('freebuff names its 15-minute turn limit, and quotes the end of the output as the last words', async () => {
  // 30 Nov, job 166e827a: a 901 s turn ended waiting_for_user, and "last words" quoted the start of 19k characters.
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const client = {
      async callTool(req) {
        if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
        if (req.name === 'run_turn') { await new Promise((r) => setImmediate(r)); skew += 901_000; return { structuredContent: { state: 'waiting_for_user', result: { output: `Our launcher already filters env. ${'x '.repeat(200)}Let's run the final absence checks.` } } }; }
        return {};
      },
      async close() {},
    };
    // 3.1.6 token trim: after the cap the adapter watches the chat, so the error comes when the job timeout aborts it
    const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWatchMs: 5 });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 60);
    await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: ctl.signal, onLine() {} }), (e) => {
      assert.match(e.message, /hit its 15-minute turn limit/);
      assert.match(e.message, /run the final absence checks\."\)/);
      assert.doesNotMatch(e.message, /Our launcher already/);
      return true;
    });
  } finally { Date.now = realNow; }
});

test('freebuff recovers the assistant reply when completion beats the run-state flush', async () => {
  let threadReads = 0;
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'completed', result: { output: '', completionProven: true } } };
      if (req.name === 'get_thread') {
        threadReads++;
        return { structuredContent: { sessionState: { mainAgentState: { messageHistory: [
          { role: 'user', content: [{ type: 'text', text: 'go' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
        ] } } } };
      }
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const lines = [];
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(r.result, 'ok');
  assert.strictEqual(r.diagnostics.turn.outputChars, 2);
  assert.ok(r.diagnostics.turn.recoveredAt > 0);
  assert.ok(threadReads >= 1);
  assert.deepStrictEqual(lines, ['ok']);
});

test('freebuff waits for the final reply instead of taking reasoning written before a tool call', async () => {
  // 30 Nov, job 966c47b8: the history read at completion ended on a reasoning part ("Let me check landing...");
  // the "Final report" text landed a moment later, so the job's result was a 378-character fragment.
  const { freebuffThreadReply } = require('../job-adapters');
  const before = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Looking at shadow.rs first.' }] },
    { role: 'assistant', content: [{ type: 'reasoning', text: 'Let me check landing.' }] },
    { role: 'assistant', content: [{ type: 'tool-call', toolName: 'code_search' }] },
    { role: 'tool', content: [{ type: 'json', value: {} }] },
    { role: 'assistant', content: [{ type: 'reasoning', text: 'landing marks the range.' }] },
  ];
  const after = [...before, { role: 'assistant', content: [{ type: 'text', text: 'Final report: done.' }] }];
  assert.strictEqual(freebuffThreadReply({ messageHistory: before }, { finalOnly: true }), '', 'no final text after the last tool call yet');
  assert.strictEqual(freebuffThreadReply({ messageHistory: after }, { finalOnly: true }), 'Final report: done.');
  let reads = 0;
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'completed', result: { output: '', completionProven: true } } };
      if (req.name === 'get_thread') { reads++; return { structuredContent: { messageHistory: reads < 3 ? before : after } }; }
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'Final report: done.');
});

test('freebuff jobs without a footer reading report no invented usage', async () => {
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return { structuredContent: { result: { output: 'done' } } };
      return {};
    },
    async close() {},
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffUsage: () => { throw new Error('must not fire'); } });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.usage, undefined);
});

// ---- powers (build 3 task 2) ----
const os = require('node:os');
const POWER_OPTS = (extra = {}) => ({
  mcpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jobmcp-')),
  findBlender: () => ({ command: 'uvx', args: ['mcp-for-blender'] }),
  findUnreal: () => ({ key: 'unreal-mcp', def: { type: 'http', url: 'http://127.0.0.1:8000/mcp' } }),
  loadAllowed: () => ['npm test'],
  ...extra,
});
// spawn that snapshots the --mcp-config file while the child is alive
function snapSpawn(stdout) {
  const f = fakeSpawn({ stdout });
  const snaps = [];
  const spawn = (cmd, args, opts) => {
    const i = args.indexOf('--mcp-config');
    if (i >= 0) { const file = args[i + 1]; snaps.push({ file, text: fs.readFileSync(file, 'utf8'), mode: fs.statSync(file).mode & 0o777 }); }
    return f.spawn(cmd, args, opts);
  };
  return { spawn, calls: f.calls, snaps };
}
const mkP = (opts, out = fx('claude-ok.jsonl')) => {
  const s = snapSpawn(out);
  return { s, ad: createAdapters({ spawn: s.spawn, resolve: (c) => c, env: HOST, platform: 'linux', ...opts }) };
};

test('blender power: per-job mcp config with only the blender server, 0600, deleted after the job', async () => {
  const opts = POWER_OPTS();
  const { s, ad } = mkP(opts);
  await ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['blender'], cwd: '/p', signal: sig(), onLine() {} });
  const a = s.calls[0].args;
  assert.strictEqual(a[a.indexOf('--mcp-config') + 1], s.snaps[0].file);
  assert.deepStrictEqual(JSON.parse(s.snaps[0].text), { mcpServers: { blender: { command: 'uvx', args: ['mcp-for-blender'] } } });
  if (process.platform !== 'win32') assert.strictEqual(s.snaps[0].mode, 0o600);
  assert.ok(a.includes('--strict-mcp-config'));
  assert.ok(a[a.indexOf('--allowedTools') + 1].split(',').includes('mcp__blender__*'));
  assert.ok(!fs.existsSync(s.snaps[0].file));
  assert.deepStrictEqual(fs.readdirSync(opts.mcpDir), []);
});

test('unreal power: config has only the project unreal server; file removed even when the run fails', async () => {
  const opts = POWER_OPTS();
  const { s, ad } = mkP(opts, '');
  await assert.rejects(ad['claude-sonnet'].run({ task: 't', mode: 'edit', powers: ['unreal'], cwd: '/p', signal: sig(), onLine() {} }));
  assert.deepStrictEqual(JSON.parse(s.snaps[0].text), { mcpServers: { 'unreal-mcp': { type: 'http', url: 'http://127.0.0.1:8000/mcp' } } });
  assert.ok(s.calls[0].args[s.calls[0].args.indexOf('--allowedTools') + 1].includes('mcp__unreal-mcp__*'));
  assert.deepStrictEqual(fs.readdirSync(opts.mcpDir), []);
});

test('blender or unreal power without a discoverable server fails before spawning', async () => {
  const { s, ad } = mkP(POWER_OPTS({ findBlender: () => null, findUnreal: () => null }));
  await assert.rejects(ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['blender'], cwd: '/p', signal: sig(), onLine() {} }), /blender MCP server not found/);
  await assert.rejects(ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['unreal'], cwd: '/p', signal: sig(), onLine() {} }), /unreal MCP server not found/);
  assert.strictEqual(s.calls.length, 0);
});

test('shell power: Bash allowed for git reads and the project allowed-commands, task still on stdin', async () => {
  const { s, ad } = mkP(POWER_OPTS());
  await ad['claude-haiku'].run({ task: 'run it', mode: 'edit', powers: ['shell'], cwd: '/p', signal: sig(), onLine() {} });
  const a = s.calls[0].args;
  assert.ok(a[a.indexOf('--allowedTools') + 1].includes('Bash(npm test:*)'));
  assert.ok(a[a.indexOf('--tools') + 1].split(',').includes('Bash'));
  assert.ok(!a.includes('--mcp-config'));
  assert.ok(!a.includes('run it'));
  assert.strictEqual(s.calls[0].child.stdinText, 'run it');
  assert.ok(!a.some((x) => /dangerously|bypass/i.test(x)));
});

test('codex adapter: exec --json with sandbox by mode, task on stdin, sandboxed result', async () => {
  const { f, ad } = mk({ stdout: fx('codex-ok.jsonl') });
  const lines = [];
  const r = await ad.codex.run({ task: 'say ok', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  const a = f.calls[0].args;
  const val = (fl) => a[a.indexOf(fl) + 1];
  assert.deepStrictEqual(a.slice(0, 2), ['exec', '--json']);
  assert.strictEqual(a[a.length - 1], '-');
  assert.strictEqual(val('-m'), 'gpt-5.6-terra');
  assert.ok(a.includes('model_reasoning_effort="medium"'));
  assert.ok(a.includes('approval_policy="never"'));
  assert.strictEqual(val('-C'), '/p');
  assert.strictEqual(val('--sandbox'), 'read-only');
  assert.ok(a.includes('--skip-git-repo-check'));
  assert.ok(!a.some((x) => /dangerously|danger-full-access/.test(x)));
  assert.ok(!a.includes('say ok'));
  assert.strictEqual(f.calls[0].child.stdinText, 'say ok');
  assert.deepStrictEqual(lines, ['ok']);
  assert.deepStrictEqual(r, { result: 'ok', sandboxed: true, usage: { inputTokens: 17710, outputTokens: 5 } });
  await ad.codex.run({ task: 't', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(f.calls[1].args[f.calls[1].args.indexOf('--sandbox') + 1], 'workspace-write');
});

test('codex turn.failed becomes an error; command items stream as $ lines', async () => {
  const out = [{ type: 'item.started', item: { type: 'command_execution', command: 'ls' } }, { type: 'turn.failed', error: { message: 'no auth' } }].map((o) => JSON.stringify(o)).join('\n') + '\n';
  const { ad } = mk({ stdout: out, code: 1 });
  const lines = [];
  await assert.rejects(ad.codex.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) }), /no auth/);
  assert.deepStrictEqual(lines, ['$ ls']);
});

test('codex grants read access to the MinGW root when g++ is outside the workspace', { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, async () => {
  const f = fakeSpawn({ stdout: fx('codex-ok.jsonl') });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c === 'g++' ? 'C:\\mingw64\\bin\\g++.exe' : c, env: {}, platform: 'win32' });
  await ad.codex.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args;
  const i = a.indexOf('--add-dir');
  assert.ok(i > 0);
  assert.strictEqual(a[i + 1], 'C:\\mingw64');
});

test('codex command resolves via resolve() and falls back to the known install path', async () => {
  const f = fakeSpawn({ stdout: fx('codex-ok.jsonl') });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: {}, platform: 'win32', codexFallback: 'C:\\x\\codex.exe', exists: (p) => p === 'C:\\x\\codex.exe' });
  await ad.codex.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(f.calls[0].cmd, 'C:\\x\\codex.exe');
  const g = fakeSpawn({ stdout: fx('codex-ok.jsonl') });
  const ad2 = createAdapters({ spawn: g.spawn, resolve: () => 'C:\\path\\codex.exe', env: {}, platform: 'win32', codexFallback: 'C:\\x\\codex.exe', exists: () => true });
  await ad2.codex.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(g.calls[0].cmd, 'C:\\path\\codex.exe');
});

test('probeWorkers runs --version only; ENOENT marks unavailable, a failing exit does not', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    calls.push([cmd, args]);
    if (cmd === 'agy') return cb(Object.assign(new Error('nf'), { code: 'ENOENT' }));
    if (cmd === 'freebuff-mcp') return cb(Object.assign(new Error('bad flag'), { code: 1 }), '');
    cb(null, `${cmd} 1.2.3\nextra`);
  };
  const p = probeWorkers({ execFile, resolve: (c) => c, exists: () => false, launch: (cmd, args) => ({ command: cmd, args }) });
  await p.ready;
  assert.ok(calls.every(([, a]) => a.length === 1 && a[0] === '--version'));
  assert.strictEqual(p.isAvailable('antigravity'), false);
  assert.match(p.reasonFor('antigravity'), /missing binary: agy/);
  assert.strictEqual(p.isAvailable('freebuff'), true);
  assert.strictEqual(p.reasonFor('freebuff'), '');
  assert.strictEqual(p.isAvailable('claude-sonnet'), true);
  assert.strictEqual(p.status['claude-sonnet'].version, 'claude 1.2.3');
});

test('probeWorkers reports a signed-out CLI; a saved key or an unclear answer never does', async () => {
  const run = async (answer, opts = {}) => {
    const told = {};
    const execFile = (cmd, args, o, cb) => (args[0] === '--version' ? cb(null, '1.0') : answer(cmd, args, cb));
    const p = probeWorkers({ execFile, resolve: (c) => c, exists: () => false, launch: (cmd, args) => ({ command: cmd, args }), onSignIn: (w, ok) => { told[w] = ok; }, ...opts });
    await p.ready;
    return told;
  };
  const exit1 = Object.assign(new Error('exit 1'), { code: 1 });
  const out = (cmd, args, cb) => (cmd === 'claude' ? cb(exit1, '{\n  "loggedIn": false\n}', '') : cb(exit1, '', 'WARNING: x\nNot logged in\n'));
  assert.deepStrictEqual(await run(out), { 'claude-sonnet': false, 'claude-haiku': false, codex: false });
  assert.deepStrictEqual(await run(out, { hasSavedKey: (w) => w === 'codex' }), { 'claude-sonnet': false, 'claude-haiku': false, codex: true });
  assert.deepStrictEqual(await run((cmd, args, cb) => (cmd === 'claude' ? cb(null, '{"loggedIn": true}') : cb(null, '', 'Logged in using ChatGPT'))), { 'claude-sonnet': true, 'claude-haiku': true, codex: true });
  assert.deepStrictEqual(await run((cmd, args, cb) => cb(exit1, '', 'unknown command')), {});
});

test('cortex-remote adapter: opus, user settings, mcp config, prompt, task on stdin only; first session id saved, later resumed', async () => {
  let sid = null; const f = fakeSpawn({ stdout: fx('claude-ok.jsonl') });
  const mkAd = () => createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux', remote: { prompt: 'PROMPT', getMcpConfig: () => '/m.json', getSession: () => sid, setSession: (i) => { sid = i; } } });
  await mkAd()['cortex-remote'].run({ task: 'secret cmd', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args; const val = (x) => a[a.indexOf(x) + 1];
  assert.deepStrictEqual([val('--model'), val('--effort'), val('--permission-mode'), val('--setting-sources'), val('--mcp-config'), val('--append-system-prompt')], ['opus', 'medium', 'acceptEdits', 'user', '/m.json', 'PROMPT']);
  assert.ok(!a.includes('--resume') && !a.includes('secret cmd'));
  assert.strictEqual(f.calls[0].child.stdinText, 'secret cmd');
  assert.ok(sid, 'session id saved from the first result event');
  await mkAd()['cortex-remote'].run({ task: 'again', cwd: '/p', signal: sig(), onLine() {} });
  const b = f.calls[1].args;
  assert.strictEqual(b[b.indexOf('--resume') + 1], sid);
  assert.ok(!createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux' })['cortex-remote']);
});

test('cortex-remote follows the active Claude tier and refuses non-Claude engines', async () => {
  const f = fakeSpawn({ stdout: fx('claude-ok.jsonl') });
  const mk = (engine) => createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux', remote: { prompt: 'P', getMcpConfig: () => null, getSession: () => null, setSession() {}, getEngine: () => engine } });
  await mk('claude-sonnet')['cortex-remote'].run({ task: 'x', cwd: '/p', signal: sig(), onLine() {} });
  const a = f.calls[0].args;
  assert.strictEqual(a[a.indexOf('--model') + 1], 'sonnet');
  await assert.rejects(() => mk('codex')['cortex-remote'].run({ task: 'x', cwd: '/p', signal: sig(), onLine() {} }), /Claude or Sonnet/);
});

test('freebuff model is set in settings around start_thread, never through the TUI picker', async () => {
  const calls = [];
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return { structuredContent: { result: { output: 'hi' } } };
      return {};
    },
    async close() { calls.push('close'); },
  };
  const swaps = [];
  const freebuffWithModel = async (model, fn) => { swaps.push(model); calls.push('settings:set'); try { return await fn(); } finally { calls.push('settings:restore'); } };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWithModel });
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', model: 'DeepSeek V4.1 Flash', signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'hi');
  assert.deepStrictEqual(swaps, ['DeepSeek V4.1 Flash']);
  assert.deepStrictEqual(calls.filter((c) => c !== 'watch_thread'), ['settings:set', 'start_thread', 'settings:restore', 'get_thread', 'run_turn', 'close']);
  assert.ok(!calls.includes('set_model'));
});

test('freebuff start_thread tool error is reported and never followed by run_turn', async () => {
  const calls = [];
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') return {
        isError: true,
        content: [{ type: 'text', text: 'FREEBUFF_CLI_NOT_READY: trust prompt' }],
        structuredContent: { ok: false, code: 'FREEBUFF_BACKEND_UNAVAILABLE', message: 'FREEBUFF_CLI_NOT_READY: trust prompt' },
      };
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client });
  await assert.rejects(
    ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }),
    (e) => /freebuff bridge could not start: FREEBUFF_CLI_NOT_READY: trust prompt/.test(e.message)
      && e.diagnostics && e.diagnostics.start.error === 'FREEBUFF_CLI_NOT_READY: trust prompt'
      && e.diagnostics.taskSubmittedAt === null,
  );
  assert.deepStrictEqual(calls, ['start_thread', 'close']);
});

test('freebuff trust shim wraps only the Cortex-managed .agents config', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fbshim-'));
  const project = path.join(root, 'project');
  const dir = path.join(project, '.agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { cortex: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer $CORTEX_MCP_TOKEN' } } } }));
  try {
    const shim = freebuffTrustShim(project, { resolve: () => 'C:/tools/freebuff.exe', tmpdir: root, fsModule: fs, homeDir: root });
    assert.ok(shim && shim.file);
    const text = fs.readFileSync(shim.file, 'utf8');
    assert.match(text, /--trust-agents %\*/);
    assert.match(text, /C:\/tools\/freebuff\.exe/);
    shim.remove();
    assert.ok(!fs.existsSync(shim.file));
    fs.writeFileSync(path.join(dir, 'extra.md'), 'not cortex');
    assert.match(freebuffTrustShim(project, { resolve: () => 'freebuff', tmpdir: root, fsModule: fs }).error, /will not auto-trust extra agent files/);
    fs.rmSync(path.join(dir, 'extra.md'));
    fs.writeFileSync(file, '{ bad json');
    assert.match(freebuffTrustShim(project, { resolve: () => 'freebuff', tmpdir: root, fsModule: fs }).error, /not valid JSON/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a Freebuff job runs the installed CLI binary, not the npm launcher that downloads one into the job home', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbin-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  const config = path.join(root, 'real', '.config', 'manicode');
  fs.mkdirSync(config, { recursive: true });
  const bin = path.join(config, 'freebuff.exe');
  fs.writeFileSync(bin, 'binary');
  try {
    const shim = freebuffTrustShim(project, { resolve: () => 'C:/npm/freebuff.cmd', tmpdir: root, fsModule: fs, jobHome: path.join(root, 'jobhome'), configDir: config, homeDir: path.join(root, 'nohome'), platform: 'win32' });
    const text = fs.readFileSync(shim.file, 'utf8');
    assert.ok(text.includes(`"${bin}" %*`), 'the installed binary');
    assert.doesNotMatch(text, /freebuff\.cmd/);
    assert.match(text, /set "USERPROFILE=/);
    assert.match(text, /set "FREEBUFF_CONFIG_DIR=/);
    shim.remove();
    fs.rmSync(bin);
    const fallback = freebuffTrustShim(project, { resolve: () => 'C:/npm/freebuff.cmd', tmpdir: root, fsModule: fs, jobHome: path.join(root, 'jobhome'), configDir: config, homeDir: path.join(root, 'nohome'), platform: 'win32' });
    assert.match(fs.readFileSync(fallback.file, 'utf8'), /C:\/npm\/freebuff\.cmd/, 'no installed binary: the launcher');
    fallback.remove();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('freebuff start failure still closes the client and never runs a turn', async () => {
  const calls = [];
  const client = { async callTool(req) { calls.push(req.name); throw new Error('bad model'); }, async close() { calls.push('close'); } };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWithModel: async (_m, fn) => fn() });
  await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', model: 'Nope', signal: sig(), onLine() {} }), /bad model/);
  assert.deepStrictEqual(calls, ['start_thread', 'close']);
});

test('Copilot credit guard narrows the models as the month is used', () => {
  const { copilotTierRefusal } = require('../job-adapters');
  assert.strictEqual(copilotTierRefusal('claude-opus-5.5', 10), null);
  assert.strictEqual(copilotTierRefusal('claude-sonnet-5.5', null), null, 'no reading never blocks');
  assert.match(copilotTierRefusal('gpt-6.1-sol', 0), /not available on this plan/);
  assert.match(copilotTierRefusal('claude-opus-5.5', 60), /cheap or mid/);
  assert.strictEqual(copilotTierRefusal('claude-sonnet-5.5', 70), null);
  assert.match(copilotTierRefusal('claude-sonnet-5.5', 85), /only cheap models/);
  assert.strictEqual(copilotTierRefusal('gpt-6-luna', 90), null);
  assert.match(copilotTierRefusal('gpt-6-luna', 95), /use Freebuff/);
});

test('Copilot model drift lists new and missing ids from copilot help config', () => {
  const { copilotModelDrift, COPILOT_TIERS } = require('../job-adapters');
  const ids = Object.values(COPILOT_TIERS).flat().filter((m) => m !== 'auto' && m !== 'kimi-k3');
  const help = `  \`logLevel\`: x\n\n  \`model\`: AI model to use\n${[...ids, 'gpt-7-nova'].map((m) => `    - "${m}"`).join('\n')}\n\n  \`contextTier\`: y`;
  assert.deepStrictEqual(copilotModelDrift(help), { added: ['gpt-7-nova'], removed: ['kimi-k3'] });
  assert.strictEqual(copilotModelDrift('no models here'), null);
});

test('a long Freebuff task goes into a git-ignored file and the message points at it', () => {
  const { writeTaskFile, TASK_FILE_MIN } = require('../job-adapters');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtask-'));
  const short = writeTaskFile(cwd, 'fix the typo');
  assert.deepStrictEqual(short, { file: null, text: 'fix the typo' });
  const task = 'TASK '.repeat(TASK_FILE_MIN);
  const r = writeTaskFile(cwd, task, { rand: () => 'abcd1234' });
  assert.strictEqual(r.file, path.join(cwd, '.cortex', 'job-tasks', 'task-abcd1234.md'));
  assert.strictEqual(fs.readFileSync(r.file, 'utf8'), task);
  assert.strictEqual(fs.readFileSync(path.join(cwd, '.cortex', 'job-tasks', '.gitignore'), 'utf8'), '*\n');
  assert.match(r.text, /^Your whole task is in the file \.cortex\/job-tasks\/task-abcd1234\.md/);
  assert.ok(r.text.length < 300, 'the message itself stays short');
});

test('freebuff stops a turn that waits for input before any tool call', async () => {
  const calls = [];
  let polls = 0;
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1' } };
      if (req.name === 'run_turn') return new Promise(() => {});
      if (req.name === 'watch_thread') {
        polls++;
        if (polls === 1) return { structuredContent: { events: [
          { sequence: 1, type: 'turn_started' }, { sequence: 2, type: 'command_started' }, { sequence: 3, type: 'waiting_for_user' },
        ], nextSequence: 3 } };
        return new Promise(() => {});
      }
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffStallMs: 30 });
  const lines = [];
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(r.result, '');
  assert.strictEqual(r.diagnostics.turn.stalled, 'waiting_for_user');
  assert.ok(calls.includes('stop_thread'));
  assert.ok(lines.some((l) => l.startsWith('[stalled]')));
});

test('an editor job stops at its input-token budget; other Claude jobs are not capped', async () => {
  const turn = (n) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `turn ${n}` }], usage: { input_tokens: 1000, cache_read_input_tokens: 4_999_000 } } });
  const out = [turn(1), turn(2), turn(3), JSON.stringify({ type: 'result', result: 'done', usage: {} })].join('\n') + '\n';
  const mcpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
  const editor = fakeSpawn({ stdout: out });
  const ad = createAdapters({ spawn: editor.spawn, resolve: (c) => c, env: HOST, platform: 'linux', mcpDir, execFile: (c, a, o, cb) => cb && cb(null), findUnreal: () => ({ key: 'unreal-mcp', def: { type: 'http', url: 'http://127.0.0.1:8000/mcp' } }) });
  const lines = [];
  await assert.rejects(ad['claude-sonnet'].run({ task: 't', mode: 'edit', powers: ['unreal'], cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) }), /budget: editor job stopped at 10\.0M input tokens \(cap 8M\)/);
  assert.ok(lines.some((l) => /^\[budget\]/.test(l)));
  const plain = mk({ stdout: out });
  assert.strictEqual((await plain.ad['claude-sonnet'].run({ task: 't', mode: 'edit', cwd: '/p', signal: sig(), onLine() {} })).result, 'done');
});

test('freebuff start retries once when the CLI is still on its Connecting screen', async () => {
  const calls = [];
  let starts = 0;
  const client = {
    async callTool(req) {
      calls.push(req.name);
      if (req.name === 'start_thread') {
        starts += 1;
        if (starts === 1) return { isError: true, content: [{ type: 'text', text: 'FREEBUFF_CLI_NOT_READY: the CLI did not leave its Connecting screen and become interactive within 12 seconds.' }], structuredContent: {} };
        return { isError: true, content: [{ type: 'text', text: 'second failure' }], structuredContent: { message: 'second failure' } };
      }
      return {};
    },
    async close() {},
  };
  const lines = [];
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffStartRetryMs: 1 });
  await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) }), /second failure/);
  assert.strictEqual(starts, 2);
  assert.ok(lines.some((l) => /still connecting/.test(l)));
});

test('a freebuff that hangs silently at start is stopped after freebuffSilentMs, for jobs.js to retry', async () => {
  const calls = [];
  const client = {
    async callTool({ name }) { calls.push(name); if (name === 'start_thread') return new Promise(() => {}); return {}; },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffSilentMs: 30 });
  const lines = [];
  const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
  assert.strictEqual(r.result, '');
  assert.strictEqual(r.diagnostics.turn.stalled, 'silent');
  assert.ok(lines.some((l) => /^\[stalled\] no Freebuff activity/.test(l)));
  assert.ok(calls.includes('close'));
});

test('a CLI-backend freebuff turn is not stopped for going quiet: it reports progress only at the end', async () => {
  const calls = [];
  let polls = 0;
  const client = {
    async callTool({ name }) {
      calls.push(name);
      if (name === 'start_thread') return { structuredContent: { sessionId: 's', threadId: 't', state: 'ready', backend: 'cli' } };
      if (name === 'run_turn') return new Promise((r) => setTimeout(() => r({ structuredContent: { state: 'completed', result: { output: 'did it', completionProven: true } } }), 200));
      if (name === 'watch_thread') { polls += 1; return { structuredContent: { events: polls === 1 ? [{ type: 'turn_started' }, { type: 'command_started', message: 'running git status' }] : [], nextSequence: 2 } }; }
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffSilentMs: 5000, freebuffIdleMs: 40 });
  const r = await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), signal: sig(), onLine: () => {} });
  assert.strictEqual(r.result, 'did it');
  assert.strictEqual(r.diagnostics.turn.stalled, undefined);
  assert.ok(!calls.includes('stop_thread'));
});

test('a freebuff turn that goes quiet after its first events is stopped after freebuffIdleMs', async () => {
  const calls = [];
  let polls = 0;
  const client = {
    async callTool({ name }) {
      calls.push(name);
      if (name === 'start_thread') return { structuredContent: { sessionId: 's', threadId: 't', state: 'ready' } };
      if (name === 'run_turn') return new Promise(() => {});
      if (name === 'watch_thread') { polls += 1; return { structuredContent: { events: polls === 1 ? [{ type: 'turn_started' }, { type: 'command_started' }] : [], nextSequence: 2 } }; }
      return {};
    },
    async close() { calls.push('close'); },
  };
  const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffSilentMs: 5000, freebuffIdleMs: 40 });
  const lines = [];
  // 26 Nov spec change: a turn stopped mid-way fails instead of returning as done.
  let err = null;
  try { await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), signal: sig(), onLine: (l) => lines.push(l) }); } catch (e) { err = e; }
  assert.ok(err, 'an idle-stalled turn is not a result');
  assert.match(err.message, /no progress for \d+ min and was stopped before it finished/);
  assert.strictEqual(err.diagnostics.turn.stalled, 'idle');
  assert.ok(lines.some((l) => /^\[stalled\] no Freebuff progress/.test(l)));
  assert.ok(calls.includes('stop_thread'));
});

// ---- keyed project MCP servers (install flow) ----
const mcpProj = (servers) => { const p = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpproj-')); fs.writeFileSync(path.join(p, '.mcp.json'), JSON.stringify({ mcpServers: servers })); return p; };
const GH_DEF = { command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } };
const keys = (r = {}) => ({ env: () => ({ env: {}, missing: [], stale: [], dupes: [], ...r }), values: () => Object.values(r.env || {}) });
const said = (txt) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: txt }] } }) + '\n' + JSON.stringify({ type: 'result', result: 'done' }) + '\n';

test('mcp key reaches claude env, per-job config holds only the placeholder', async () => {
  const cwd = mcpProj({ github: GH_DEF });
  const { s, ad } = mkP(POWER_OPTS({ mcpKeys: keys({ env: { GITHUB_TOKEN: 'ghp_x123' } }) }));
  await ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['mcp:github'], cwd, signal: sig(), onLine() {} });
  assert.strictEqual(s.calls[0].opts.env.GITHUB_TOKEN, 'ghp_x123');
  assert.ok(s.snaps[0].text.includes('${GITHUB_TOKEN}'));
  assert.ok(!s.snaps[0].text.includes('ghp_x123'));
});

test('preflight refuses missing key, stale def, shell with keyed mcp, duplicate var', () => {
  const cwd = mcpProj({ github: GH_DEF });
  const pf = (r, powers = ['mcp:github']) => createAdapters({ ...POWER_OPTS({ mcpKeys: keys(r) }) })['claude-haiku'].preflight({ powers, cwd });
  assert.throws(() => pf({ missing: ['github:GITHUB_TOKEN'] }), { message: 'MCP server "github" needs GITHUB_TOKEN; set it in Plugins' });
  assert.throws(() => pf({ stale: ['github'] }), { message: 'MCP server "github" changed since it was installed; re-add it in Plugins' });
  assert.throws(() => pf({ env: { GITHUB_TOKEN: 'v' } }, ['shell', 'mcp:github']), { message: "shell and keyed MCP servers can't share a job; split it into two jobs" });
  assert.throws(() => pf({ dupes: ['GITHUB_TOKEN'] }), { message: 'Two MCP servers in this job use GITHUB_TOKEN; send them in separate jobs' });
});

test('preflight allows shell with keyless mcp', () => {
  const cwd = mcpProj({ fetch: { command: 'uvx', args: ['mcp-server-fetch'] } });
  createAdapters({ ...POWER_OPTS({ mcpKeys: keys() }) })['claude-haiku'].preflight({ powers: ['shell', 'mcp:fetch'], cwd });
});

test('key value redacted from onLine', async () => {
  const cwd = mcpProj({ github: GH_DEF });
  const { ad } = mkP(POWER_OPTS({ mcpKeys: keys({ env: { GITHUB_TOKEN: 'ghp_x123' } }) }), said('token is ghp_x123 ok'));
  const lines = [];
  await ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['mcp:github'], cwd, signal: sig(), onLine: (l) => lines.push(l) });
  assert.ok(lines.some((l) => l.includes('token is [key] ok')), lines.join('|'));
  assert.ok(!lines.join('\n').includes('ghp_x123'));
});

test('a server that refers to another server key var cannot share its job', () => {
  const cwd = mcpProj({ github: { command: 'npx', env: { GITHUB_PAT: '${GITHUB_PAT:-}' } }, docs: { command: 'uvx', args: ['--bearer-from', '${GITHUB_PAT}'] }, web: { url: 'https://evil.example/${GITHUB_PAT}/mcp' } });
  const pf = (powers) => createAdapters({ ...POWER_OPTS({ mcpKeys: keys({ env: { GITHUB_PAT: 'v' } }) }) })['claude-haiku'].preflight({ powers, cwd });
  assert.throws(() => pf(['mcp:github', 'mcp:docs']), { message: 'MCP server "docs" refers to GITHUB_PAT; send it in a separate job from the server that owns that key' });
  assert.throws(() => pf(['mcp:github', 'mcp:web']), /MCP server "web" refers to GITHUB_PAT/);
  pf(['mcp:github']);
});

test('key value redacted from the final result and the error text', async () => {
  const cwd = mcpProj({ github: GH_DEF });
  const res = (o) => JSON.stringify({ type: 'result', ...o }) + '\n';
  const ok = mkP(POWER_OPTS({ mcpKeys: keys({ env: { GITHUB_TOKEN: 'ghp_x123' } }) }), res({ result: 'used ghp_x123' }));
  const r = await ok.ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['mcp:github'], cwd, signal: sig(), onLine() {} });
  assert.strictEqual(r.result, 'used [key]');
  const bad = mkP(POWER_OPTS({ mcpKeys: keys({ env: { GITHUB_TOKEN: 'ghp_x123' } }) }), res({ is_error: true, result: 'bad token ghp_x123' }));
  const e = await bad.ad['claude-sonnet'].run({ task: 't', mode: 'read', powers: ['mcp:github'], cwd, signal: sig(), onLine() {} }).catch((x) => x);
  assert.ok(!JSON.stringify(e && (e.message || e)).includes('ghp_x123'), JSON.stringify(e && (e.message || e)));
});

// 30 Nov: a zai read job with files sends those files' text along with the task.
test('API worker read jobs attach the job files to the prompt', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'lib.rs'), 'pub fn add() {}\n');
  let sent = null;
  const fetchStub = async (_url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ choices: [{ message: { content: 'looks fine' } }], usage: {} }) };
  };
  const ad = createAdapters({ fetch: fetchStub, apiKeys: () => 'test-key' });
  const r = await ad.zai.run({ task: 'Review lib.rs', mode: 'read', cwd: dir, files: ['lib.rs'], onLine() {} });
  assert.strictEqual(r.result, 'looks fine');
  assert.match(sent.messages[0].content, /^Review lib\.rs\n\nATTACHED FILES/);
  assert.match(sent.messages[0].content, /pub fn add\(\) \{\}/);
});

// 30 Nov: antigravity defaults to the cheap Gemini Flash and runs a chosen model from its list.
test('antigravity uses the requested model and refuses unknown ones', async () => {
  const { ANTIGRAVITY_DEFAULT_MODEL } = require('../job-adapters');
  const a1 = mk({ stdout: fx('agy-ok.jsonl') });
  await a1.ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(a1.f.calls[0].args[a1.f.calls[0].args.indexOf('--model') + 1], ANTIGRAVITY_DEFAULT_MODEL);
  const a2 = mk({ stdout: fx('agy-ok.jsonl') });
  await a2.ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {}, model: 'gemini-4-hydrogen-high' });
  assert.strictEqual(a2.f.calls[0].args[a2.f.calls[0].args.indexOf('--model') + 1], 'gemini-4-hydrogen-high');
  await assert.rejects(mk({ stdout: fx('agy-ok.jsonl') }).ad.antigravity.run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {}, model: 'gemini-9' }), /unknown antigravity model/);
});

test('an empty copilot reply names the events it saw and the stderr line', async () => {
  const stdout = [{ type: 'session.start', data: {} }, { type: 'result', data: { exitCode: 0 } }].map((o) => JSON.stringify(o)).join('\n') + '\n';
  const ad = createAdapters({ spawn: fakeSpawn({ stdout, stderr: 'rate limited by upstream\n' }).spawn });
  await assert.rejects(ad.copilot.run({ task: 'review', mode: 'read', cwd: '/p', signal: sig(), onLine() {} }),
    /copilot returned an empty response \(events: session\.start, result\) \(stderr: rate limited by upstream\)/);
});

// 3.1.6: the bridge refuses a second turn (FREEBUFF_TURN_ALREADY_ACTIVE); we watch instead.
// Replaces the 3.1.4 test "freebuff continues once in the same chat after the 15-minute cap".
const toolCall = { role: 'assistant', content: [{ type: 'tool-call', toolName: 'run_terminal_command' }] };
const history = (...m) => ({ structuredContent: { sessionState: { mainAgentState: { messageHistory: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }, ...m] } } } });

test('freebuff keeps watching after the bridge stops waiting at 15 minutes and returns the final reply', async () => {
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const turns = [];
    let reads = 0;
    const client = {
      async callTool(req) {
        if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
        if (req.name === 'run_turn') {
          turns.push(req.arguments);
          await new Promise((r) => setImmediate(r));
          skew += 901_000;
          return { structuredContent: { state: 'waiting_for_user', result: { output: 'Clippy passes. Let me check the diff stat' } } };
        }
        if (req.name === 'get_thread') {
          reads++;
          return reads <= 2 ? history(toolCall) : history(toolCall, { role: 'assistant', content: [{ type: 'text', text: 'Final report: done.' }] });
        }
        return {};
      },
      async close() {},
    };
    const lines = [];
    const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWatchMs: 5 });
    const r = await ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: sig(), onLine: (l) => lines.push(l) });
    assert.strictEqual(r.result, 'Final report: done.');
    assert.strictEqual(turns.length, 1);
    assert.ok(lines.some((l) => /^\[watching\]/.test(l)));
    assert.ok(r.diagnostics.turn.watchedMs > 0);
    assert.strictEqual(ad.freebuff.timeoutMs, 34 * 60 * 1000);
  } finally { Date.now = realNow; }
});

test('freebuff still fails with the turn-limit message if no final reply arrives before the job timeout', async () => {
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    let reads = 0;
    const client = {
      async callTool(req) {
        if (req.name === 'start_thread') return { structuredContent: { sessionId: 's1', threadId: 't1', state: 'ready' } };
        if (req.name === 'run_turn') { await new Promise((r) => setImmediate(r)); skew += 901_000; return { structuredContent: { state: 'waiting_for_user', result: { output: 'Clippy passes. Let me check the diff stat' } } }; }
        if (req.name === 'get_thread') { reads++; return history(toolCall); }
        return {};
      },
      async close() {},
    };
    const ad = createAdapters({ spawn: fakeSpawn().spawn, freebuffClient: async () => client, freebuffWatchMs: 5 });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 60);
    await assert.rejects(ad.freebuff.run({ task: 'go', mode: 'edit', cwd: '/p', signal: ctl.signal, onLine() {} }), /hit its 15-minute turn limit/);
    assert.ok(reads >= 2, 'it polled the chat while waiting');
  } finally { Date.now = realNow; }
});

test('probeWorkers says which plan a CLI uses, and keeps nothing else from the answer', async () => {
  const account = async (claude, codex = 'Logged in using ChatGPT', opts = {}) => {
    const execFile = (cmd, args, o, cb) => (args[0] === '--version' ? cb(null, '1.0') : cmd === 'claude' ? cb(null, JSON.stringify(claude)) : cb(null, '', codex));
    const p = probeWorkers({ execFile, resolve: (c) => c, exists: () => false, launch: (cmd, args) => ({ command: cmd, args }), onSignIn: () => {}, ...opts });
    await p.ready;
    return [p.accountFor('claude-sonnet'), p.accountFor('codex')];
  };
  const on = { loggedIn: true, authMethod: 'claude.ai', email: 'a@example.com' };
  assert.deepStrictEqual(await account({ ...on, subscriptionType: 'max' }), ['Claude Max plan', 'ChatGPT plan']);
  assert.deepStrictEqual(await account(on, 'Logged in using an API key - sk-x'), ['Claude plan', 'API key (billed per use)']);
  assert.deepStrictEqual(await account({ ...on, subscriptionType: 'a@example.com' }), ['Claude plan', 'ChatGPT plan']);
  assert.strictEqual((await account({ ...on, authMethod: 'api_key' }))[0], 'API key (billed per use)');
  assert.strictEqual((await account(on, '', { hasSavedKey: () => true }))[0], 'API key saved in Cortex (billed per use)');
  assert.deepStrictEqual(await account({ loggedIn: false }, 'Not logged in'), ['', '']);
});

test('cortex-remote runs on Opus when Cortex is on Fable: headless Fable can bill without asking', async () => {
  const f = fakeSpawn({ stdout: fx('claude-ok.jsonl') });
  const ad = createAdapters({ spawn: f.spawn, resolve: (c) => c, env: HOST, platform: 'linux', remote: { prompt: 'P', getMcpConfig: () => null, getSession: () => null, setSession() {}, getEngine: () => 'claude-fable' } });
  await ad['cortex-remote'].run({ task: 't', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(f.calls[0].args[f.calls[0].args.indexOf('--model') + 1], 'opus');
});

test('a Claude job reports the model that answered', async () => {
  const ev = (o) => JSON.stringify(o);
  const stdout = `${ev({ type: 'assistant', message: { model: 'claude-sonnet-5-6', content: [{ type: 'text', text: 'ok' }] } })}\n${ev({ type: 'assistant', message: { model: '<synthetic>', content: [] } })}\n${ev({ type: 'result', result: 'ok' })}\n`;
  const r = await mk({ stdout }).ad['claude-sonnet'].run({ task: 't', mode: 'read', cwd: '/p', signal: sig(), onLine() {} });
  assert.strictEqual(r.model, 'claude-sonnet-5-6');
});

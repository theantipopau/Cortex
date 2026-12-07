'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSession: createSessionRaw, resolveCommand } = require('../session');
const { PROJECT_LOCK_MESSAGE } = require('../project-lock');
const recorded = require('./fixtures/cortex/freebuff-recorded-trace.json');
const live = require('./fixtures/cortex/live-2026-11-04-handshake.json');
const bb = require('./fixtures/cortex/live-2026-11-04-bb0c8a7-startup.json');
const live22 = require('./fixtures/cortex/live-2026-11-04T22-10-startup.json');
const liveAccepted = require('./fixtures/cortex/live-2026-11-04T22-41-startup-accepted.json');
const noLock = () => ({ release() {} });
const createSession = (options) => createSessionRaw({ lock: noLock, ...options });

const proj = { id: 'p1', name: 'one', path: '/work/one' };
const proj2 = { id: 'p2', name: 'two', path: '/work/two' };
const w = (id, extra = {}) => ({
  id, label: id.toUpperCase(), launch: { command: id, args: ['-x'], env: { K: id } },
  completion: 'idle', strengths: [], enabled: true, ...extra,
});

function setup(workers = [w('codex'), w('gemini', { enabled: false }), w('kimi')]) {
  const calls = [];
  const ptyManager = {
    open: (id, spec) => calls.push(['open', id, spec]),
    closeAll: () => calls.push(['closeAll']),
  };
  const projects = { get: (id) => ({ p1: proj, p2: proj2 })[id] || null };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'claude', args: [] } };
  const session = createSession({ projects, workers, advisor, ptyManager, resolve: (c) => c });
  return { calls, session, ptyManager };
}

test('project load starts only cortex and lists workers', () => {
  const { calls, session } = setup();
  const r = session.load('p1');
  const opens = calls.filter((c) => c[0] === 'open');
  assert.deepStrictEqual(opens.map((c) => c[1]), ['cortex']);
  assert.strictEqual(opens[0][2].cwd, '/work/one');
  assert.deepStrictEqual(r.panes, [{ paneId: 'cortex', workerId: 'cortex', label: 'Cortex', kind: 'advisor' }]);
  assert.deepStrictEqual(r.workers, [
    { workerId: 'codex', label: 'CODEX', enabled: true },
    { workerId: 'gemini', label: 'GEMINI', enabled: false },
    { workerId: 'kimi', label: 'KIMI', enabled: true },
  ]);
  assert.strictEqual(r.project, proj);
  assert.deepStrictEqual(session.current(), r);
});

test("openWorkerPane opens that worker's pane in the project folder, once, and current() lists it", () => {
  const { calls, session } = setup();
  session.load('p1');
  const p = session.openWorkerPane('kimi');
  assert.deepStrictEqual(p, { paneId: 'kimi', workerId: 'kimi', label: 'KIMI', kind: 'worker' });
  const opened = calls.filter((c) => c[0] === 'open' && c[1] === 'kimi');
  assert.strictEqual(opened.length, 1);
  assert.strictEqual(opened[0][2].cwd, '/work/one');
  assert.deepStrictEqual(opened[0][2].args, ['-x']);
  assert.deepStrictEqual(session.openWorkerPane('kimi'), p); // idempotent: no second spawn
  assert.strictEqual(calls.filter((c) => c[0] === 'open' && c[1] === 'kimi').length, 1);
  assert.deepStrictEqual(session.current().panes.map((x) => x.paneId), ['cortex', 'kimi']);
});

test('openWorkerPane rejects unknown and disabled workers, and no project', () => {
  const { calls, session } = setup();
  assert.throws(() => session.openWorkerPane('codex'), /no project/);
  session.load('p1');
  assert.throws(() => session.openWorkerPane('gemini'), /unknown worker/);
  assert.throws(() => session.openWorkerPane('nope'), /unknown worker/);
  assert.throws(() => session.openWorkerPane('cortex'), /unknown worker/);
  assert.strictEqual(calls.filter((c) => c[0] === 'open').length, 1);
});

test('second load calls closeAll, forgets opened worker panes, and reopens only cortex', () => {
  const { calls, session } = setup();
  session.load('p1');
  session.openWorkerPane('codex');
  const n = calls.length;
  const r = session.load('p2');
  assert.strictEqual(calls[n][0], 'closeAll');
  assert.ok(calls.slice(n + 1).every((c) => c[0] === 'open' && c[1] === 'cortex' && c[2].cwd === '/work/two'));
  assert.deepStrictEqual(r.panes.map((p) => p.paneId), ['cortex']);
  assert.strictEqual(session.openWorkerPane('codex').paneId, 'codex');
  assert.strictEqual(calls[calls.length - 1][2].cwd, '/work/two');
});

test('allowedCwd null before load, project path after (and set before open)', () => {
  const seen = [];
  const { session, ptyManager } = setup();
  assert.strictEqual(session.allowedCwd(), null);
  assert.strictEqual(session.current(), null);
  ptyManager.open = () => seen.push(session.allowedCwd());
  session.load('p1');
  assert.strictEqual(session.allowedCwd(), '/work/one');
  assert.ok(seen.length && seen.every((s) => s === '/work/one'));
});

test("unknown project id throws 'unknown project' and opens nothing", () => {
  const { calls, session } = setup();
  assert.throws(() => session.load('nope'), /unknown project/);
  assert.strictEqual(calls.length, 0);
});

test('a second session is refused before it opens Cortex or writes .cortex', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-owner-'));
  let held = false;
  const lock = () => {
    if (held) throw new Error(PROJECT_LOCK_MESSAGE);
    held = true;
    return { release() { held = false; } };
  };
  const project = { id: 'p1', name: 'one', path: dir };
  const opened = [];
  const ptyManager = { open: (id) => opened.push(id), closeAll() {} };
  const make = (content) => createSessionRaw({
    projects: { get: () => project }, workers: [], ptyManager, resolve: (c) => c, lock,
    advisor: { id: 'cortex', label: 'Cortex', launch: { command: 'claude', args: [], promptFile: { content } } },
  });
  const first = make('first owner');
  first.load('p1');
  const second = make('second owner');
  assert.throws(() => second.load('p1'), (e) => e.message === PROJECT_LOCK_MESSAGE);
  assert.deepStrictEqual(opened, ['cortex']);
  assert.match(fs.readFileSync(path.join(dir, '.cortex', 'CORTEX.md'), 'utf8'), /first owner/);
  first.stop();
  second.load('p1');
  assert.deepStrictEqual(opened, ['cortex', 'cortex']);
  assert.match(fs.readFileSync(path.join(dir, '.cortex', 'CORTEX.md'), 'utf8'), /second owner/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("launch.env passed through unchanged; command goes through resolve", () => {
  const { session, calls, ptyManager } = setup();
  const s2 = createSession({
    projects: { get: () => proj }, workers: [w('codex')],
    advisor: { id: 'cortex', label: 'C', launch: { command: 'claude', args: ['a'] } },
    ptyManager, resolve: (c) => `R:${c}`, env: {},
  });
  s2.load('p1');
  s2.openWorkerPane('codex');
  const codex = calls.find((c) => c[1] === 'codex')[2];
  assert.deepStrictEqual(codex.env, { K: 'codex' });
  assert.deepStrictEqual(codex.args, ['-x']);
  assert.strictEqual(codex.command, 'R:codex');
  assert.strictEqual(calls.find((c) => c[1] === 'cortex')[2].command, 'R:claude');
  void session;
});

test('cwd not allowed from manager propagates', () => {
  const { session, ptyManager } = setup();
  ptyManager.open = () => { throw new Error('cwd not allowed'); };
  assert.throws(() => session.load('p1'), /cwd not allowed/);
});

test('resolveCommand win32: prefers .exe over .cmd, finds on PATH', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-'));
  fs.writeFileSync(path.join(d, 'tool.exe'), '');
  fs.writeFileSync(path.join(d, 'tool.cmd'), '');
  fs.writeFileSync(path.join(d, 'only.cmd'), '');
  const env = { PATH: `${path.join(d, 'nope')}${path.delimiter}${d}` };
  assert.strictEqual(resolveCommand('tool', env, 'win32'), path.join(d, 'tool.exe'));
  assert.strictEqual(resolveCommand('only', env, 'win32'), path.join(d, 'only.cmd'));
});

test('resolveCommand: not found returns original; non-win32 returns original', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-'));
  fs.writeFileSync(path.join(d, 'tool.exe'), '');
  const env = { PATH: d };
  assert.strictEqual(resolveCommand('missing', env, 'win32'), 'missing');
  assert.strictEqual(resolveCommand('tool', env, 'linux'), 'tool');
});

test('pane env: host Claude vars scrubbed, launch.env wins, other host vars kept', () => {
  const calls = [];
  const ptyManager = { open: (id, spec) => calls.push(spec), closeAll() {} };
  const env = {
    PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', claude_code_foo: 'y', CLAUDE_PID: '1',
    CLAUDE_EFFORT: 'hi', CLAUDE_AGENT_SDK_VERSION: '1', ANTHROPIC_BASE_URL: 'u', K: 'host', ANTHROPIC_API_KEY: 'keep',
  };
  const s = createSession({
    projects: { get: () => proj }, workers: [w('codex')], advisor: { id: 'cortex', label: 'C', launch: { command: 'claude', args: [] } },
    ptyManager, resolve: (c) => c, env,
  });
  s.load('p1');
  s.openWorkerPane('codex');
  assert.deepStrictEqual(calls[1].env, { PATH: 'p', K: 'codex', ANTHROPIC_API_KEY: 'keep' });
  assert.strictEqual(env.CLAUDECODE, '1'); // input not mutated
});

test('pane env: CLAUDE_CODE_GIT_BASH_PATH kept; win32 launch.env replaces differently-cased host key', () => {
  const calls = [];
  const ptyManager = { open: (id, spec) => calls.push(spec), closeAll() {} };
  const mk = (platform) => createSession({
    projects: { get: () => proj }, workers: [w('codex', { launch: { command: 'c', args: [], env: { PATH: 'mine' } } })],
    advisor: { id: 'cortex', label: 'C', launch: { command: 'claude', args: [] } },
    ptyManager, resolve: (c) => c, platform,
    env: { Path: 'host', CLAUDE_CODE_GIT_BASH_PATH: 'C:\bash.exe', CLAUDE_CODE_SSE_PORT: '1' },
  });
  const s = mk('win32');
  s.load('p1');
  s.openWorkerPane('codex');
  assert.deepStrictEqual(calls[1].env, { CLAUDE_CODE_GIT_BASH_PATH: 'C:\bash.exe', PATH: 'mine' });
});
test('advisor prepare cleanup runs on engine restart and session stop', () => {
  const calls = [];
  const ptyManager = { open: (id) => calls.push('open:' + id), closeAll: () => {}, write: () => {}, onData: () => () => {}, state: () => 'running' };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [] }, prepare: () => () => calls.push('cleanup') };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c });
  s.load('p1');
  assert.deepStrictEqual(calls, ['open:cortex']);
  s.restartAdvisor(advisor);
  assert.deepStrictEqual(calls, ['open:cortex', 'cleanup', 'open:cortex']);
  s.stop();
  assert.deepStrictEqual(calls, ['open:cortex', 'cleanup', 'open:cortex', 'cleanup']);
});
test('a pending Freebuff startup prompt is cancelled when the session stops', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const ptyManager = { open: () => {}, closeAll: () => {}, write: (id, text) => writes.push([id, text]), onData: () => () => {}, state: () => 'running' };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: 'hello' } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c });
  s.load('p1');
  s.stop();
  t.mock.timers.tick(9000);
  assert.deepStrictEqual(writes, []);
});

test('the advisor handshake is typed, submitted separately, retried once and reported when unsent', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stuck = `${recorded.promptAtRetry}\r\n${recorded.handshakeEcho}`;
  const writes = [];
  const errors = [];
  let emit = null;
  const ptyManager = {
    open: () => {}, closeAll: () => {}, state: () => 'running',
    write: (id, text) => writes.push([id, text]),
    onData: (cb) => { emit = cb; return () => { emit = null; }; },
  };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: 'hello' } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, onPromptError: (detail) => errors.push(detail) });
  s.load('p1');
  emit('cortex', recorded.promptBeforeHandshake);
  t.mock.timers.tick(1200);
  assert.deepStrictEqual(writes, [['cortex', 'hello']]);
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', 'hello'], ['cortex', '\r']]);

  emit('cortex', stuck);
  t.mock.timers.tick(5000);
  t.mock.timers.tick(1000);
  assert.deepStrictEqual(writes, [['cortex', 'hello'], ['cortex', '\r'], ['cortex', '\r']]);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(errors, ['prompt not submitted']);
  s.stop();
});

test('a confirmed startup cancels the pending submit check and never emits a late error', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  const ptyManager = {
    open: () => {}, closeAll: () => {}, state: () => 'running',
    write: (id, text) => writes.push([id, text]),
  };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: 'hello' } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => ({ lines: [], text: '', composer: 'Enter a coding task or / for commands', composerStart: 0, idle: true, busy: false, empty: true }),
    onPromptError: (detail) => errors.push(detail),
  });
  s.load('p1');
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', 'hello'], ['cortex', '\r']]);
  s.onScreen({ lines: [recorded.derivedConfirmation], text: '', idle: false, busy: false });
  t.mock.timers.tick(12000);
  assert.deepStrictEqual(writes, [['cortex', 'hello'], ['cortex', '\r']], 'no retry Enter after readiness');
  assert.deepStrictEqual(errors, [], 'no late prompt-not-submitted event');
  s.stop();
});

test('the handshake-submitted hook waits for Enter, not pane spawn', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let submitted = 0;
  let started = 0;
  let emit = null;
  const ptyManager = {
    open: () => {}, closeAll: () => {}, state: () => 'running',
    write: (id, text) => writes.push([id, text]),
    onData: (cb) => { emit = cb; return () => { emit = null; }; },
  };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: 'hello' } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, onAdvisorStart: () => { started += 1; }, onHandshakeSubmitted: () => { submitted += 1; } });
  s.load('p1');
  assert.strictEqual(started, 1);
  assert.strictEqual(submitted, 0, 'spawn is not submission');
  emit('cortex', recorded.promptBeforeHandshake);
  t.mock.timers.tick(1200);
  assert.deepStrictEqual(writes, [['cortex', 'hello']]);
  assert.strictEqual(submitted, 0, 'typing is not submission');
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', 'hello'], ['cortex', '\r']]);
  assert.strictEqual(submitted, 1);
  s.stop();
});

test('live 2.5.0 trace: no acceptance evidence becomes uncertain without a blind retry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  const events = [];
  let submitted = 0;
  let view = live.startupScreen;
  const ptyManager = {
    open: () => {}, closeAll: () => {}, state: () => 'running',
    write: (id, text) => writes.push([id, text]),
  };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onHandshakeSubmitted: () => { submitted += 1; }, onPromptError: (d) => errors.push(d),
    onStartupEvent: (event) => events.push(event),
  });
  s.load('p1');
  s.onScreen(view);
  assert.deepStrictEqual(writes, [], 'the startup ad has no input box; nothing may be typed');

  view = live.idleScreen;
  s.onScreen(view);
  assert.deepStrictEqual(writes, [], 'an idle composer alone waits for the 750 ms stability window');
  t.mock.timers.tick(750);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText]], 'the handshake is typed only after the composer is stable');
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']]);
  assert.strictEqual(submitted, 1, 'the clock arms on the actual Enter');
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']], 'an empty idle composer is not the handshake draft');
  assert.deepStrictEqual(errors, [], 'no assistant reply after 5 seconds is not proof of a failed submission');
  assert.ok(events.some((event) => event.state === 'handshake-uncertain'));
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']], 'no duplicate Enter after acceptance/uncertainty');
  assert.deepStrictEqual(errors, []);
  s.stop();
});

test('bb0c8a7 trace: static welcome copy above an empty composer no longer blocks submission', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let submitted = 0;
  const view = bb.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: bb.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onHandshakeSubmitted: () => { submitted += 1; },
  });
  s.load('p1');
  s.onScreen(view);
  t.mock.timers.tick(749);
  assert.deepStrictEqual(writes, [], 'the composer still needs 750 ms of stability');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, [['cortex', bb.handshakeText]], 'static welcome/training copy does not block the handshake');
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', bb.handshakeText], ['cortex', '\r']], 'the Enter is still a separate write');
  assert.strictEqual(submitted, 1, 'the readiness clock arms on the actual Enter');
  s.stop();
});

test('the recorded live 22:10 screen: static welcome panel plus empty composer submits after stability', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let submitted = 0;
  const events = [];
  let view = live22.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onHandshakeSubmitted: () => { submitted += 1; },
    onStartupEvent: (event) => events.push(event),
  });
  s.load('p1');
  s.onScreen(view);
  assert.deepStrictEqual(writes, [], 'the welcome panel is not a reason to type immediately');
  assert.ok(events.some((e) => e.state === 'composer-detected'));
  assert.ok(events.some((e) => e.state === 'stable-window-started'));
  t.mock.timers.tick(749);
  assert.deepStrictEqual(writes, [], '749 ms is too early');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText]], '750 ms permits typing');
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']]);
  assert.strictEqual(submitted, 1);
  assert.ok(events.some((e) => e.state === 'handshake-submitted'));
  s.stop();
});

test('changing ad or clock text outside the composer does not reset stability', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let view = live22.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view,
  });
  s.load('p1');
  t.mock.timers.tick(500);
  view = live22.adChangedScreen;
  s.onScreen(view);
  t.mock.timers.tick(249);
  assert.deepStrictEqual(writes, [], 'the 750 ms window is not restarted by unrelated body chrome');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText]]);
  s.stop();
});

test('trust, login, and busy-turn screens block the handshake', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const reasons = [];
  let view = { ...live22.startupScreen, lines: [...live22.startupScreen.lines, 'Do you trust the files in this folder?'] };
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onStartupEvent: (event) => { if (event.state === 'blocking') reasons.push(event.reason); },
    onStartupBlocked: (reason) => reasons.push(`blocked:${reason}`),
  });
  s.load('p1');
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(writes, [], 'a trust prompt must never be auto-answered');
  assert.ok(reasons.includes('repository trust confirmation'));

  view = { ...live22.startupScreen, lines: ['Sign in to continue with Freebuff'] };
  s.onScreen(view);
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(writes, [], 'login is manual');
  assert.ok(reasons.includes('authentication required'));

  view = { ...live22.startupScreen, busy: true, idle: false };
  s.onScreen(view);
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(writes, [], 'an active turn is not an input prompt');
  assert.ok(reasons.includes('active model or tool turn'));
  s.stop();
});

test('a non-empty composer is preserved until the next empty idle composer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let view = { ...live22.startupScreen, composer: 'my own task', empty: false, idle: false };
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view,
  });
  s.load('p1');
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(writes, [], 'never overwrite or submit the user draft');
  view = live22.startupScreen;
  s.onScreen(view);
  t.mock.timers.tick(749);
  assert.deepStrictEqual(writes, [], 'the queued handshake starts a fresh stable window');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText]]);
  s.stop();
});

test('a missing composer becomes a bounded blocked state with manual recovery', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const blocked = [];
  const events = [];
  const view = { lines: ['Connecting to Freebuff…'], text: 'Connecting to Freebuff…', composer: '', composerStart: -1, idle: false, busy: false, empty: false };
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onStartupBlocked: (reason) => blocked.push(reason),
    onStartupEvent: (event) => events.push(event),
  });
  s.load('p1');
  t.mock.timers.tick(59999);
  assert.deepStrictEqual(blocked, [], 'still starting before the 60 s budget');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(blocked, ['connecting or loading without a usable composer']);
  assert.ok(events.some((e) => e.state === 'startup-blocked'));
  assert.deepStrictEqual(writes, [], 'the gate does not restart or interrupt automatically');
  s.stop();
});

test('confirmation after uncertainty cancels the pending submit checker without a retry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  let view = live.idleScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view, onPromptError: (detail) => errors.push(detail),
  });
  s.load('p1');
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']]);
  view = { ...live.idleScreen, lines: [recorded.derivedConfirmation], idle: false };
  s.onScreen(view);
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(errors, [], 'confirmation cancels the pending retry/error timer');
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']]);
  s.stop();
});

test('a user who types first keeps the handshake queued until the composer is empty', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let view = { ...live.idleScreen, composer: 'my own task', idle: false, empty: false };
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, readScreen: () => view });
  s.load('p1');
  s.onScreen(view);
  assert.deepStrictEqual(writes, [], 'do not type over the user\'s first message');
  view = live.idleScreen;
  s.onScreen(view);
  assert.deepStrictEqual(writes, [], 'the queued handshake still waits for a stable composer');
  t.mock.timers.tick(750);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText]], 'the queued handshake goes at the next stable idle composer');
  s.stop();
});

test('the re-send action queues exactly one handshake, even when clicked twice', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  let view = live.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, readScreen: () => view, onPromptError: (d) => errors.push(d) });
  s.load('p1');
  view = live.idleScreen;
  s.onScreen(view);
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(errors, []);
  const before = writes.filter(([, text]) => text === live.handshakeText).length;
  assert.strictEqual(s.resendHandshake(), true);
  assert.strictEqual(s.resendHandshake(), false, 'a second click while the first is queued or active is ignored');
  t.mock.timers.tick(750);
  assert.strictEqual(writes.filter(([, text]) => text === live.handshakeText).length, before + 1);
  s.stop();
});

test('live 22:41 trace: accepted at 13.5 s, still initialising at 11 s, confirmed at 28 s, never a false error', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  const events = [];
  let submitted = 0;
  let accepted = 0;
  let uncertain = 0;
  let view = liveAccepted.screens.beforeSubmit;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: liveAccepted.handshakeText } };
  const s = createSession({
    projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c,
    readScreen: () => view,
    onHandshakeSubmitted: () => { submitted += 1; },
    onHandshakeAccepted: () => { accepted += 1; },
    onHandshakeUncertain: () => { uncertain += 1; },
    onPromptError: (detail) => errors.push(detail),
    onStartupEvent: (event) => events.push(event),
  });
  s.load('p1');
  s.onScreen(view);
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes, [['cortex', liveAccepted.handshakeText], ['cortex', '\r']]);
  assert.strictEqual(submitted, 1);

  view = liveAccepted.screens.accepted;
  s.onScreen(view);
  assert.strictEqual(accepted, 1, 'the rendered saved-message panel is submission acceptance');
  assert.ok(events.some((event) => event.state === 'handshake-accepted' && event.evidence === 'accepted-message'));
  assert.strictEqual(uncertain, 0);

  t.mock.timers.tick(11000);
  view = liveAccepted.screens.atElevenSeconds;
  s.onScreen(view);
  assert.deepStrictEqual(errors, [], 'no prompt-not-submitted error at the old 11 s timer');
  assert.deepStrictEqual(writes, [['cortex', liveAccepted.handshakeText], ['cortex', '\r']], 'no duplicate Enter after acceptance');

  t.mock.timers.tick(17000);
  view = liveAccepted.screens.confirmation;
  s.onScreen(view);
  assert.ok(events.some((event) => event.state === 'confirmation'));
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(writes, [['cortex', liveAccepted.handshakeText], ['cortex', '\r']]);
  s.stop();
});

test('an unsent unchanged draft gets exactly one retry Enter', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  let view = live22.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, readScreen: () => view, onPromptError: (detail) => errors.push(detail) });
  s.load('p1');
  s.onScreen(view);
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  view = { ...live22.startupScreen, lines: [], text: '', composer: `${live.handshakeText}\nEnter a coding task or / for commands`, composerStart: 58, empty: false, busy: false, idle: false };
  s.onScreen(view);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r'], ['cortex', '\r']], 'the unchanged idle handshake draft is retried once');
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(errors, [], 'the retry still does not become a prompt-not-submitted failure');
  s.stop();
});

test('a user edit prevents the uncertain handshake from retrying', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  let view = live22.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, readScreen: () => view, onPromptError: (detail) => errors.push(detail) });
  s.load('p1');
  s.onScreen(view);
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  view = { ...live22.startupScreen, lines: [], text: '', composer: `${live.handshakeText} changed\nEnter a coding task or / for commands`, composerStart: 58, empty: false, busy: false, idle: false };
  s.onScreen(view);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']], 'never submit a user-edited draft');
  assert.deepStrictEqual(errors, []);
  s.stop();
});

test('a resize redraw without the accepted message is not submission evidence', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const errors = [];
  let accepted = 0;
  let view = live22.startupScreen;
  const ptyManager = { open: () => {}, closeAll: () => {}, state: () => 'running', write: (id, text) => writes.push([id, text]) };
  const advisor = { id: 'cortex', label: 'Cortex', launch: { command: 'freebuff', args: [], initial: live.handshakeText } };
  const s = createSession({ projects: { get: () => proj }, workers: [], advisor, ptyManager, resolve: (c) => c, readScreen: () => view, onHandshakeAccepted: () => { accepted += 1; }, onPromptError: (detail) => errors.push(detail) });
  s.load('p1');
  s.onScreen(view);
  t.mock.timers.tick(750);
  t.mock.timers.tick(400);
  view = { cols: 100, rows: 72, lines: ['Session active'], text: 'Session active', composer: '', composerStart: -1, empty: false, busy: false, idle: false };
  s.onScreen(view);
  t.mock.timers.tick(5000);
  assert.strictEqual(accepted, 0, 'a geometry change does not count as a cleared composer');
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(writes, [['cortex', live.handshakeText], ['cortex', '\r']]);
  s.stop();
});

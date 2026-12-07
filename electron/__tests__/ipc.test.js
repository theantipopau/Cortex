'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerIpc } = require('../ipc');
const { createAuthFailureStore } = require('../api-auth');

function setup(over = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const sent = [];
  const calls = [];
  let dataL; let stateL;
  const ptyManager = {
    write: (...a) => calls.push(['write', ...a]),
    resize: (...a) => calls.push(['resize', ...a]),
    read: (...a) => { calls.push(['read', ...a]); return { text: 't', cursor: 1, truncated: false }; },
    onData: (l) => { dataL = l; return () => {}; },
    onState: (l) => { stateL = l; return () => {}; },
    state: (id) => (over.states && over.states[id]) || 'running',
  };
  const session = {
    current: () => over.current || null,
    load: (id) => { calls.push(['load', id]); return { project: { id }, panes: [{ paneId: 'codex' }] }; },
    openWorkerPane: (id) => { calls.push(['openWorkerPane', id]); return { paneId: id, workerId: id, label: 'Codex', kind: 'worker' }; },
  };
  const projects = { list: () => [{ id: 'p1' }], add: (p) => { calls.push(['add', p]); return { id: 'p2', path: p }; } };
  const workers = [{ id: 'codex', label: 'Codex', launch: { command: 'secret', args: ['--k'] }, enabled: true }];
  const timers = [];
  const schedule = (fn) => { timers.push(fn); };
  const showOpenDialog = over.showOpenDialog || (async () => ({ canceled: false, filePaths: ['C:\\proj'] }));
  let jobL;
  const jobs = { a1b2: { id: 'a1b2', worker: 'codex', state: 'running', lastLine: 'hi', output: 'x'.repeat(300000) } };
  const runner = {
    list: () => Object.values(jobs),
    start: (v) => { calls.push(['start', v]); return { id: 'c3d4', state: 'queued', ...v }; },
    get: (id) => jobs[id] || null,
    cancel: (id) => calls.push(['cancel', id]),
    onUpdate: (l) => { jobL = l; return () => {}; },
  };
  registerIpc({ ipcMain, session, projects, workers, ptyManager, runner, runs: over.runs ?? null, refreshUsage: over.refreshUsage ?? null, refreshConnectors: over.refreshConnectors ?? null, isAvailable: over.isAvailable, workerProbeReason: over.workerProbeReason, clock: over.clock, send: (c, p) => sent.push([c, p]), showOpenDialog, schedule, isTrustedSender: (e) => !e || e.trusted !== false });
  return { handlers, sent, calls, timers, job: (j) => jobL(j), data: (...a) => dataL(...a), state: (...a) => stateL(...a) };
}

test('ipc app:info reports version, folders and packaged mode without exposing secrets', async () => {
  const handlers = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: { allowedCwd: () => 'C:\\proj' }, projects: {}, workers: [],
    ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    isTrustedSender: () => true,
    appInfo: () => ({ version: '2.5.3', dataDir: 'C:\\CortexData', isPackaged: true }),
  });
  assert.deepStrictEqual(await handlers['app:info']({}), { version: '2.5.3', dataDir: 'C:\\CortexData', projectPath: 'C:\\proj', packaged: true, dev: false });
  const missing = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { missing[ch] = fn; } },
    session: {}, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {}, isTrustedSender: () => true,
  });
  assert.strictEqual((await missing['app:info']({})).error, 'app info unavailable');
});

test('ipc project:load closes old panes via session and returns panes', async () => {
  const t = setup();
  const r = await t.handlers['project:load']({}, 'p1');
  assert.deepStrictEqual(t.calls[0], ['load', 'p1']);
  assert.deepStrictEqual(r.panes, [{ paneId: 'codex' }]);
});

test('ipc pty:write for a pane forwards text to ptyManager.write', async () => {
  const t = setup();
  await t.handlers['pty:write']({}, 'codex', 'ls\r');
  assert.deepStrictEqual(t.calls[0], ['write', 'codex', 'ls\r']);
});

test('ipc rejects an unknown channel arg shape (non-string paneId) without throwing', async () => {
  const t = setup();
  await t.handlers['pty:write']({}, { x: 1 }, 'hi');
  await t.handlers['pty:write']({}, 'codex', 5);
  await t.handlers['pty:resize']({}, 'codex', 1.5, 24);
  await t.handlers['pty:resize']({}, 'codex', 80, 99999);
  await t.handlers['pty:read']({}, 7, 0);
  await t.handlers['project:load']({}, 42);
  assert.strictEqual(t.calls.length, 0);
});

test('ipc pty:resize and pty:read forward valid args', async () => {
  const t = setup();
  await t.handlers['pty:resize']({}, 'codex', 100, 30);
  const r = await t.handlers['pty:read']({}, 'codex', 3);
  assert.deepStrictEqual(t.calls, [['resize', 'codex', 100, 30], ['read', 'codex', 3]]);
  assert.strictEqual(r.text, 't');
});

test('ipc project:add uses the main-process dialog, ignores renderer args, handles cancel', async () => {
  const t = setup();
  const r = await t.handlers['project:add']({}, 'C:\\evil');
  assert.deepStrictEqual(t.calls[0], ['add', 'C:\\proj']);
  assert.strictEqual(r.path, 'C:\\proj');
  const c = setup({ showOpenDialog: async () => ({ canceled: true, filePaths: [] }) });
  assert.strictEqual(await c.handlers['project:add']({}), null);
  assert.strictEqual(c.calls.length, 0);
});

test('ipc workers:list returns display fields only', async () => {
  const t = setup();
  const l = await t.handlers['workers:list']({});
  assert.deepStrictEqual(l, [{ id: 'codex', label: 'Codex', enabled: true, available: true, strengths: [], powers: ['shell', 'capture', 'image'], supportsUnreal: false, unrealConnected: null, supportsBlender: false, blenderConnected: null, connectors: [] }]);
});

test('ipc workers:list carries executable probe availability and reason', async () => {
  const t = setup({ isAvailable: () => false, workerProbeReason: () => 'missing binary: codex' });
  const l = await t.handlers['workers:list']({});
  assert.strictEqual(l[0].available, false);
  assert.strictEqual(l[0].reason, 'missing binary: codex');
});

test('ipc connectors:refresh clears diagnostics before returning workers', async () => {
  let refreshed = 0;
  const t = setup({ refreshConnectors: async () => { refreshed += 1; } });
  const l = await t.handlers['connectors:refresh']({});
  assert.strictEqual(refreshed, 1);
  assert.deepStrictEqual(l.map((w) => w.id), ['codex']);
  assert.strictEqual(await t.handlers['connectors:refresh']({ trusted: false }), null);
  assert.strictEqual(refreshed, 1);
});

test('pty:data is batched: 100 chunks in one tick produce one send per pane', () => {
  const t = setup();
  for (let i = 0; i < 100; i++) t.data('codex', 'a');
  for (let i = 0; i < 50; i++) t.data('kimi', 'b');
  assert.strictEqual(t.sent.length, 0);
  assert.strictEqual(t.timers.length, 2);
  t.timers.forEach((f) => f());
  assert.deepStrictEqual(t.sent, [
    ['pty:data', { paneId: 'codex', data: 'a'.repeat(100) }],
    ['pty:data', { paneId: 'kimi', data: 'b'.repeat(50) }],
  ]);
  t.data('codex', 'z'); // new flush window after the first
  assert.strictEqual(t.timers.length, 3);
});

test('pty:state forwards to send', () => {
  const t = setup();
  t.state('codex', 'exited', '0');
  assert.deepStrictEqual(t.sent[0], ['pty:state', { paneId: 'codex', state: 'exited', detail: '0' }]);
});

test('ipc rejects untrusted senders with no side effect', async () => {
  const t = setup();
  const bad = { trusted: false };
  await t.handlers['pty:write'](bad, 'codex', 'rm');
  await t.handlers['project:load'](bad, 'p1');
  assert.strictEqual(await t.handlers['project:add'](bad), null);
  assert.strictEqual(t.calls.length, 0);
});

test('ipc pty:write rejects text over 65536; pty:read coerces bad since to 0', async () => {
  const t = setup();
  await t.handlers['pty:write']({}, 'codex', 'a'.repeat(65537));
  assert.strictEqual(t.calls.length, 0);
  await t.handlers['pty:read']({}, 'codex', -5);
  await t.handlers['pty:read']({}, 'codex', 1.5);
  assert.deepStrictEqual(t.calls, [['read', 'codex', 0], ['read', 'codex', 0]]);
});

test('autopilot:start/stop call the existing run tracker and reject a second run', async () => {
  const calls = []; let active = null;
  const runs = {
    start(goal) { calls.push(['start', goal]); active = { goal, startedAt: 1, deadline: 7200001, remainingMs: 7200000 }; return { runId: 'r1', deadline: 7200001 }; },
    end() { calls.push(['end']); const previous = active; active = null; return previous; },
    status() { return active; },
  };
  const t = setup({ runs });
  assert.deepStrictEqual(await t.handlers['autopilot:start']({}, '  Ship it  '), { runId: 'r1', deadline: 7200001 });
  assert.deepStrictEqual(calls, [['start', 'Ship it']]);
  assert.deepStrictEqual(await t.handlers['autopilot:start']({}, 'another'), { error: 'autopilot already running' });
  assert.strictEqual(calls.length, 1);
  assert.ok((await t.handlers['autopilot:stop']({})).stopped);
  assert.deepStrictEqual(calls[1], ['end']);
  assert.strictEqual(await t.handlers['autopilot:stop']({}).then((r) => r.stopped), false);
  assert.ok((await t.handlers['autopilot:start']({}, '')).error);
});

test('usage:refresh calls the existing collector once and debounces for 30 seconds', async () => {
  let at = 1000; let calls = 0;
  const t = setup({ refreshUsage: async () => { calls++; }, clock: () => at });
  assert.deepStrictEqual(await t.handlers['usage:refresh']({}), { ok: true });
  assert.strictEqual(calls, 1);
  const throttled = await t.handlers['usage:refresh']({});
  assert.strictEqual(throttled.ok, false);
  assert.strictEqual(throttled.throttled, true);
  assert.strictEqual(throttled.retryInMs, 30000);
  assert.strictEqual(calls, 1);
  at += 30001;
  assert.deepStrictEqual(await t.handlers['usage:refresh']({}), { ok: true });
  assert.strictEqual(calls, 2);
  const preload = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'preload.js'), 'utf8');
  assert.ok(preload.includes("autopilotStart: invoke('autopilot:start')"));
  assert.ok(preload.includes("usageRefresh: invoke('usage:refresh')"));
  assert.ok(preload.includes("connectorsRefresh: invoke('connectors:refresh')"));
});

test('session:current returns project and panes with state, null when no session; untrusted gets null', async () => {
  const t = setup({ current: { project: { id: 'p1' }, panes: [{ paneId: 'codex' }], workers: [{ workerId: 'codex', label: 'Codex', enabled: true }] } });
  assert.deepStrictEqual(await t.handlers['session:current']({}), { project: { id: 'p1' }, panes: [{ paneId: 'codex', state: 'running' }], workers: [{ workerId: 'codex', label: 'Codex', enabled: true }] });
  assert.strictEqual(await t.handlers['session:current']({ trusted: false }), null);
  assert.strictEqual(await setup().handlers['session:current']({}), null);
});

test('pending batched data is dropped when the pane closed or a project loads before flush', async () => {
  const t = setup({ states: { codex: 'none' } });
  t.data('codex', 'x');
  t.timers[0]();
  assert.strictEqual(t.sent.length, 0);
  const u = setup();
  u.data('codex', 'old');
  await u.handlers['project:load']({}, 'p1');
  u.timers[0]();
  assert.strictEqual(u.sent.length, 0);
});

test('ipc memory:read validates the name before calling the injected reader', async () => {
  const seen = [];
  const handlers = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, session: {}, projects: {}, workers: [],
    ptyManager: { onData() {}, onState() {} }, send() {}, isTrustedSender: (e) => e.trusted !== false,
    readMemory: async (n) => { seen.push(n); return { text: 'x', truncated: false }; },
  });
  for (const bad of ['..\\x.md', '../x.md', 'a/b.md', 'x.txt', '', 7, null, {}]) {
    assert.strictEqual(await handlers['memory:read']({}, bad), null, String(bad));
  }
  assert.strictEqual(await handlers['memory:read']({ trusted: false }, 'ok.md'), null);
  assert.deepStrictEqual(seen, []);
  assert.deepStrictEqual(await handlers['memory:read']({}, 'MEMORY.md'), { text: 'x', truncated: false });
  assert.deepStrictEqual(seen, ['MEMORY.md']);
});

test('saving a new API key clears the auth failure and triggers a probe', async () => {
  const auth = createAuthFailureStore();
  auth.mark('zai', { status: 401, source: 'probe' });
  const handlers = {};
  const calls = [];
  const saved = { configured: true, source: 'keychain', last4: '1111' };
  const apiWorkerKeys = { zai: {
    status: () => saved,
    set: (key) => { calls.push(['set', key]); return saved; },
    clear: () => { calls.push(['clear']); return saved; },
  } };
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [{ id: 'zai', label: 'Z.AI', enabled: true }],
    ptyManager: { onData: () => () => {}, onState: () => () => {}, write() {}, resize() {}, read() {} }, send() {},
    apiWorkerKeys, apiWorkerSettings: { get: () => ({}) }, apiAuth: auth,
    onApiWorkerConfigured: (id) => calls.push(['probe', id]),
    isTrustedSender: () => true,
  });
  const failed = await handlers['apiworker:status']({}, 'zai');
  assert.strictEqual(failed.authFailed, true);
  assert.strictEqual(failed.reason, 'auth failed: replace key');
  const listed = await handlers['workers:list']({});
  assert.strictEqual(listed[0].authFailed, true);
  const reset = await handlers['apiworker:configure']({}, 'zai', 'new-key');
  assert.strictEqual(auth.has('zai'), false);
  assert.strictEqual(reset.authFailed, undefined);
  assert.deepStrictEqual(calls, [['set', 'new-key'], ['probe', 'zai']]);
});

function setupHa() {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const calls = [];
  const ha = {
    configure: async (v) => { calls.push(['ha', v]); if (v.url.startsWith('ftp')) throw new Error('bad url'); return { status: 'connected', host: 'a.b' }; },
    clear: async () => ({ status: 'not-configured', host: null }),
    info: () => ({ status: 'connected', host: 'a.b', last4: '1234', url: 'http://a.b', token: 'LEAK' }),
  };
  const llm = { configure: async (v) => { calls.push(['llm', v]); return { status: 'off', host: null }; }, clear: async () => ({}), info: () => ({ status: 'off', host: null, url: null }) };
  const ptyManager = { onData: () => () => {}, onState: () => () => {} };
  registerIpc({ ipcMain, session: {}, projects: {}, workers: [], ptyManager, send() {}, showOpenDialog() {}, ha, llm, isTrustedSender: () => true });
  return { handlers, calls };
}

test('ipc ha:configure validates shape and never returns the token', async () => {
  const t = setupHa();
  const r = await t.handlers['ha:configure']({}, { url: 'http://a.b', token: 'TOK' });
  assert.deepStrictEqual(r, { status: 'connected', host: 'a.b', last4: null, url: null });
  assert.ok(!JSON.stringify(r).includes('TOK'));
  const bad = await t.handlers['ha:configure']({}, { url: 'ftp://a.b', token: 'TOK' });
  assert.deepStrictEqual(bad, { error: 'bad url' });
  t.calls.length = 0;
  for (const v of [null, 'x', { url: 5, token: 'a' }, { url: 'http://a.b', token: 7 }, { url: 'http://a.b', token: '' }, { url: 'http://a.b', token: 'x'.repeat(513) }]) {
    const e = await t.handlers['ha:configure']({}, v);
    assert.ok(e && e.error);
  }
  assert.strictEqual(t.calls.length, 0);
});

test('ipc ha:status returns the saved URL and never the token', async () => {
  const t = setupHa();
  const r = await t.handlers['ha:status']({});
  assert.deepStrictEqual(r, { status: 'connected', host: 'a.b', last4: '1234', url: 'http://a.b' });
  assert.ok(!JSON.stringify(r).includes('LEAK'));
});

test('ipc llm:configure and llm:status', async () => {
  const t = setupHa();
  await t.handlers['llm:configure']({}, { url: 'http://localhost:8080' });
  assert.deepStrictEqual(t.calls[0], ['llm', { url: 'http://localhost:8080' }]);
  assert.ok((await t.handlers['llm:configure']({}, { url: 5 })).error);
  assert.deepStrictEqual(await t.handlers['llm:status']({}), { status: 'off', host: null, last4: null, url: null });
});

test('ipc llm:status calls llm.info() once', async () => {
  const handlers = {}; let n = 0;
  const llm = { info: () => { n++; return { status: 'off', host: null, url: null }; } };
  registerIpc({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, session: {}, projects: {}, workers: [], ptyManager: { onData: () => () => {}, onState: () => () => {} }, send() {}, showOpenDialog() {}, llm, isTrustedSender: () => true });
  await handlers['llm:status']({});
  assert.strictEqual(n, 1);
});

test('jobs:update events reach the renderer without output', () => {
  const t = setup();
  t.job({ id: 'a1b2', state: 'running', lastLine: 'hi', output: 'secret transcript' });
  assert.deepStrictEqual(t.sent.at(-1), ['jobs:update', { id: 'a1b2', state: 'running', lastLine: 'hi' }]);
});

test('jobs:list omits output; jobs:output returns the last 256 KB for a valid id only', async () => {
  const t = setup();
  const l = await t.handlers['jobs:list']({});
  assert.strictEqual(l.length, 1);
  assert.ok(!('output' in l[0]));
  assert.strictEqual((await t.handlers['jobs:output']({}, 'a1b2')).length, 262144);
  assert.strictEqual(await t.handlers['jobs:output']({}, '../x'), null);
  assert.strictEqual(await t.handlers['jobs:output']({}, 'ffff'), null);
});

test('jobs:cancel validates the id and cancels', async () => {
  const t = setup();
  await t.handlers['jobs:cancel']({}, { x: 1 });
  await t.handlers['jobs:cancel']({}, 'not hex!');
  assert.deepStrictEqual(t.calls, []);
  await t.handlers['jobs:cancel']({}, 'a1b2');
  assert.deepStrictEqual(t.calls, [['cancel', 'a1b2']]);
  assert.strictEqual(await t.handlers['jobs:cancel']({ trusted: false }, 'a1b2'), null);
});

test("pane:open opens an enabled worker's pane; rejects unknown, disabled, bad shapes and untrusted senders", async () => {
  const t = setup();
  assert.deepStrictEqual(await t.handlers['pane:open']({}, 'codex'), { paneId: 'codex', workerId: 'codex', label: 'Codex', kind: 'worker' });
  assert.deepStrictEqual(t.calls, [['openWorkerPane', 'codex']]);
  for (const bad of ['nope', 'cortex', 42, null, '', { id: 'codex' }]) {
    const r = await t.handlers['pane:open']({}, bad);
    assert.ok(r === null || r.error, String(bad));
  }
  assert.strictEqual(t.calls.length, 1);
  assert.strictEqual(await t.handlers['pane:open']({ trusted: false }, 'codex'), null);
  assert.strictEqual(t.calls.length, 1);
});

test('preload exposes paneOpen', () => {
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'preload.js'), 'utf8'), /paneOpen: invoke\('pane:open'\)/);
});

test('ipc run:status, plan:read and ha notify service never expose secrets', async () => {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  let svc = null;
  const ha = { notifyService: () => svc, setNotifyService: (n) => { if (!/^[a-z0-9_]+$/.test(n)) throw new Error('Notify service must be lowercase letters, digits and underscores'); svc = n; return n; } };
  const runs = { status: () => ({ goal: 'g', startedAt: 1, deadline: 2, remainingMs: 1 }) };
  registerIpc({ ipcMain, session: {}, projects: {}, workers: [], ptyManager: { onData: () => () => {}, onState: () => () => {} }, send() {}, showOpenDialog() {}, ha, runs, readPlan: async () => '- [x] a', isTrustedSender: () => true });
  assert.strictEqual((await handlers['run:status']({})).goal, 'g');
  assert.strictEqual(await handlers['plan:read']({}), '- [x] a');
  assert.deepStrictEqual(await handlers['ha:notify-set']({}, 'mobile_app_x'), { service: 'mobile_app_x' });
  assert.ok((await handlers['ha:notify-set']({}, 'Bad Name')).error);
  assert.ok((await handlers['ha:notify-set']({}, 5)).error);
  assert.deepStrictEqual(await handlers['ha:notify-get']({}), { service: 'mobile_app_x' });
});

test('ipc jobs:start validates and starts the same runner Cortex uses', async () => {
  const t = setup();
  const r = await t.handlers['jobs:start']({}, { worker: 'codex', task: 'check it', mode: 'read' });
  assert.deepStrictEqual(r, { jobId: 'c3d4', state: 'queued' });
  assert.deepStrictEqual(t.calls[0], ['start', { worker: 'codex', task: 'check it', mode: 'read' }]);
  assert.deepStrictEqual(await t.handlers['jobs:start']({}, { worker: 'codex', task: '', mode: 'read' }), { error: 'task must be 1-20000 characters' });
  assert.deepStrictEqual(await t.handlers['jobs:start']({}, { worker: 'codex', task: 'x', mode: 'bogus' }), { error: 'mode must be read or edit' });
});

test('ipc allowed:get and allowed:save are project-scoped and sanitized', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-allowed-'));
  const handlers = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [],
    ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    getProjectPath: () => dir, isTrustedSender: () => true,
  });
  const initial = await handlers['allowed:get']({});
  assert.strictEqual(initial.exists, false);
  assert.match(initial.hint, /no allowed-commands\.json/);
  const saved = await handlers['allowed:save']({}, ['Tools/run.cmd', 'bad; rm']);
  assert.deepStrictEqual(saved.commands, ['Tools/run.cmd']);
  assert.match(saved.rejected[0].reason, /metacharacter/);
  assert.ok(fs.existsSync(path.join(dir, '.cortex', 'allowed-commands.json')));
  assert.deepStrictEqual((await handlers['allowed:get']({})).commands, ['Tools/run.cmd']);
});

test('jobs:list shows this project and unlabelled older jobs, never another project', () => {
  const { jobsForProject } = require('../ipc');
  const list = [{ id: 'a', project: 'E:/SampleProject' }, { id: 'b', project: 'F:/Other' }, { id: 'c' }];
  assert.deepStrictEqual(jobsForProject(list, 'e:\\sampleproject\\').map((j) => j.id), ['a', 'c']);
  assert.deepStrictEqual(jobsForProject(list, 'F:/Other').map((j) => j.id), ['b', 'c']);
  assert.strictEqual(jobsForProject(list, null).length, 3);
});

test('a plan step reply becomes one safe line for Cortex; no reply asks for a decision card', () => {
  const { planStepLine } = require('../ipc');
  const ask = planStepLine({ step: 'VFX fix route (surface types)', userName: 'Alex' });
  assert.match(ask, /^\[plan\] Alex wants a decision card for the plan step "VFX fix route \(surface types\)"\. Call ask_decision/);
  const ans = planStepLine({ step: 'pick decision 7', reply: 'Go with A\r\n/clear\u001b[2J', userName: 'Alex' });
  assert.strictEqual(ans, '[plan] Alex answered the plan step "pick decision 7": Go with A /clear [2J. Act on it now and update .cortex/plan.md.');
  assert.ok(!/[\r\n\u001b]/.test(ans));
  assert.strictEqual(planStepLine({ step: '   ' }), null);
});

test('a plan step can be handed back to Cortex to decide, one or all; risky kinds still come back as cards', () => {
  const { planStepLine } = require('../ipc');
  const one = planStepLine({ step: 'pick material fix route\n/clear', mode: 'decide', userName: 'Alex' });
  assert.match(one, /^\[plan\] Alex asks you to decide the plan step "pick material fix route \/clear" yourself\./);
  assert.match(one, /pushing, deleting/);
  assert.ok(!/[\r\n]/.test(one));
  const all = planStepLine({ step: '', mode: 'decide-all', userName: 'Alex' });
  assert.match(all, /settle every open plan step that waits on them yourself/);
  assert.match(all, /ask_decision card written in plain words/);
  assert.strictEqual(planStepLine({ step: '', mode: 'decide' }), null);
});

test('ipc assistant:ask answers typed or spoken questions without touching the Cortex CLI', async () => {
  const handlers = {};
  const asked = [];
  const queued = [];
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {}, isTrustedSender: () => true,
    cortexEngine: { queueLine: (l) => { queued.push(l); return true; } },
    voice: { transcribe: async () => ({ text: '  how are we   looking? ' }) },
    assistant: { answer: async (device, q) => { asked.push([device, q]); if (q === 'boom') throw new Error('no model'); return 'All quiet, sir.'; } },
  });
  assert.deepStrictEqual(await handlers['assistant:ask']({}, 'status?'), { question: 'status?', reply: 'All quiet, sir.' });
  assert.deepStrictEqual(await handlers['assistant:ask']({}, { audio: new ArrayBuffer(4), mime: 'audio/webm' }), { question: 'how are we looking?', reply: 'All quiet, sir.' });
  assert.deepStrictEqual(await handlers['assistant:ask']({}, '   '), { error: 'nothing to ask' });
  assert.deepStrictEqual(await handlers['assistant:ask']({}, 'boom'), { question: 'boom', error: 'no model' });
  assert.deepStrictEqual(asked.map((a) => a[0]), ['desktop', 'desktop', 'desktop']);
  assert.deepStrictEqual(queued, []);
});

// ---- inventory install channels ----
function setupInstall(over = {}) {
  const handlers = {};
  const calls = { add: [], url: [], mcp: [], rescan: 0, refresh: 0 };
  const installer = {
    addSkill: async (a) => { calls.add.push(a); return { name: 'sk' }; },
    removeSkill: (n) => ({ name: n }),
    installedSkills: () => ['sk'],
    addMcp: (a) => { calls.mcp.push(a); return { name: 'github', vars: ['GITHUB_TOKEN'] }; },
    removeMcp: (n) => ({ name: n }),
    setMcpKey: () => ({ ok: true }),
    installedMcp: () => [],
    ...over.installer,
  };
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: { allowedCwd: () => 'C:\proj' }, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {},
    showOpenDialog: over.showOpenDialog || (async () => ({ canceled: false, filePaths: ['C:\skills\pdf'] })),
    isTrustedSender: () => true, getProjectPath: () => 'C:\proj',
    installer, rescanInventory: () => { calls.rescan++; }, refreshConnectors: async () => { calls.refresh++; },
    onInstall: (e) => { calls.installs = [...(calls.installs || []), e]; },
  });
  return { h: (ch, ...a) => handlers[ch]({}, ...a), handlers, calls };
}

test('inventory:addMcp rejects a non-string snippet and passes no project path', async () => {
  const { h, calls } = setupInstall();
  assert.ok((await h('inventory:addMcp', { snippet: 42 })).error);
  assert.ok((await h('inventory:addMcp', null)).error);
  assert.strictEqual(calls.mcp.length, 0);
  const r = await h('inventory:addMcp', { snippet: '{}', secrets: ['GITHUB_TOKEN'], keys: { GITHUB_TOKEN: 'ghp_x' }, cwd: 'C:\evil', projectPath: 'C:\evil' });
  assert.deepStrictEqual(r, { name: 'github', vars: ['GITHUB_TOKEN'] });
  assert.deepStrictEqual(Object.keys(calls.mcp[0]).sort(), ['keys', 'name', 'secrets', 'snippet']);
  assert.ok((await h('inventory:addMcp', { snippet: '{}', keys: { A: 5 } })).error);
});

test('inventory:pickSkill uses the main dialog; cancel returns null without installing', async () => {
  const ok = setupInstall();
  assert.deepStrictEqual(await ok.h('inventory:pickSkill', 'zip', 'C:\renderer\path'), { name: 'sk' });
  assert.deepStrictEqual(ok.calls.add, [{ source: 'C:\skills\pdf' }]);
  assert.ok((await ok.h('inventory:pickSkill', 'other')).error);
  const c = setupInstall({ showOpenDialog: async () => ({ canceled: true, filePaths: [] }) });
  assert.strictEqual(await c.h('inventory:pickSkill', 'folder'), null);
  assert.strictEqual(c.calls.add.length, 0);
});

test('inventory:addSkillUrl rejects non-https', async () => {
  const { h, calls } = setupInstall();
  assert.ok((await h('inventory:addSkillUrl', 'http://github.com/x')).error);
  assert.ok((await h('inventory:addSkillUrl', 'C:\local')).error);
  assert.strictEqual(calls.add.length, 0);
  assert.deepStrictEqual(await h('inventory:addSkillUrl', 'https://github.com/x/y'), { name: 'sk' });
});

test('install success triggers rescan and connector refresh; failure does not', async () => {
  const { h, calls } = setupInstall();
  await h('inventory:removeSkill', 'sk');
  await h('inventory:removeMcp', 'github');
  await h('inventory:setMcpKey', { server: 'github', var: 'GITHUB_TOKEN', value: 'v' });
  assert.strictEqual(calls.rescan, 3);
  assert.strictEqual(calls.refresh, 3);
  assert.ok((await h('inventory:removeSkill', '../x')).error);
  assert.strictEqual(calls.rescan, 3);
});

test('inventory error reply never contains the submitted key', async () => {
  const { h } = setupInstall({ installer: { addMcp: () => { throw new Error('boom'); }, setMcpKey: () => { throw new Error('nope'); } } });
  const r = await h('inventory:addMcp', { snippet: '{}', keys: { K: 'ghp_secret' } });
  assert.ok(r.error && !JSON.stringify(r).includes('ghp_secret'));
  const s = await h('inventory:setMcpKey', { server: 'a', var: 'K', value: 'ghp_secret' });
  assert.ok(s.error && !JSON.stringify(s).includes('ghp_secret'));
});

test('inventory:installed reports names and whether a project is open', async () => {
  const { h } = setupInstall();
  assert.deepStrictEqual(await h('inventory:installed'), { skills: ['sk'], mcp: [], project: true });
});

// 29 Nov: Electron 45's clipboard.readText/writeText return promises; String(promise) pasted "[object Promise]" into the CLI.
test('clipboard read and write await the async Electron clipboard', async () => {
  const handlers = {};
  let written = null;
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    isTrustedSender: () => true,
    clipboard: { readText: async () => 'hello\nworld', writeText: async (t) => { written = t; } },
  });
  assert.strictEqual(await handlers['clipboard:read']({}), 'hello\nworld');
  assert.strictEqual(await handlers['clipboard:write']({}, 'copied'), true);
  assert.strictEqual(written, 'copied');
  assert.strictEqual(await handlers['clipboard:write']({}, 'x'.repeat(200001)), false);
});

// 29 Nov: the review drawer reads one changed file's diff; only files the job recorded, never paths outside the project.
test('jobs:diff serves only a job\'s recorded changed files', async () => {
  const handlers = {};
  const seen = [];
  const job = { id: 'a1b2', worker: 'codex', state: 'done', output: '', changedFiles: ['src/a.ts', '../x.ts'] };
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: { allowedCwd: () => 'C:\proj' }, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    isTrustedSender: () => true,
    runner: { list: () => [job], get: (id) => (id === 'a1b2' ? job : null), cancel() {}, onUpdate: () => () => {} },
    fileDiff: async (cwd, file) => { seen.push([cwd, file]); return '+added\n'; },
  });
  assert.deepStrictEqual(await handlers['jobs:diff']({}, 'a1b2', 'src/a.ts'), { file: 'src/a.ts', diff: '+added\n' });
  assert.deepStrictEqual(seen, [['C:\proj', 'src/a.ts']]);
  assert.ok((await handlers['jobs:diff']({}, 'a1b2', 'src/other.ts')).error);
  assert.ok((await handlers['jobs:diff']({}, 'a1b2', '../x.ts')).error);
  assert.ok((await handlers['jobs:diff']({}, 'ffff', 'src/a.ts')).error);
  assert.strictEqual(seen.length, 1);
});

// 30 Nov: changing the Anthropic key setting lets Claude workers that ran out of credit try again; other marks stay.
test('cortexkey:workers clears out-of-credit marks on Claude workers only', async () => {
  const handlers = {};
  const { createAuthFailureStore: store } = require('../api-auth');
  const apiAuth = store();
  apiAuth.mark('claude-haiku', { status: 402, error: 'Credit balance is too low', reason: 'out of credit' });
  apiAuth.mark('claude-sonnet', { source: 'usage-probe', error: 'claude is signed out' });
  apiAuth.mark('codex', { status: 402, error: 'insufficient_quota' });
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    isTrustedSender: () => true, apiAuth,
    workers: [{ id: 'claude-haiku' }, { id: 'claude-sonnet' }, { id: 'codex' }],
    cortexKey: { setWorkers: (on) => ({ workers: on }), clear: () => ({}), configure: () => ({}), status: () => ({}) },
  });
  assert.deepStrictEqual(await handlers['cortexkey:workers']({}, false), { workers: false });
  assert.strictEqual(apiAuth.has('claude-haiku'), false);
  assert.strictEqual(apiAuth.has('claude-sonnet'), true);
  assert.strictEqual(apiAuth.has('codex'), true);
});

// 30 Nov: installs are traced (what, source, result), never keys or the pasted snippet.
test('install actions are logged with their outcome and no secrets', async () => {
  const ok = setupInstall();
  await ok.h('inventory:addSkillUrl', 'https://github.com/x/y?token=abc');
  await ok.h('inventory:addMcp', { snippet: '{"github":{"command":"x","env":{"GITHUB_TOKEN":"secret-value"}}}' });
  assert.deepStrictEqual(ok.calls.installs[0], { action: 'add-skill', source: 'git', url: 'github.com/x/y', ok: true, name: 'sk' });
  assert.deepStrictEqual(ok.calls.installs[1], { action: 'add-mcp', ok: true, name: 'github' });
  assert.ok(!JSON.stringify(ok.calls.installs).includes('secret-value'));
  const bad = setupInstall({ installer: { addSkill: async () => { throw new Error('No single SKILL.md found'); } } });
  assert.ok((await bad.h('inventory:addSkillUrl', 'https://github.com/x/z')).error);
  assert.deepStrictEqual(bad.calls.installs, [{ action: 'add-skill', source: 'git', url: 'github.com/x/z', ok: false, error: 'No single SKILL.md found' }]);
});

function allowedIpc(dir) {
  let v = null;
  const handlers = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [],
    ptyManager: { onData() {}, onState() {} }, send() {}, showOpenDialog() {},
    getProjectPath: () => dir, isTrustedSender: () => true,
    allowedApproved: { get: () => v, set: (x) => { v = x; } },
  });
  return handlers;
}

test('the first read records a baseline and the next edit is flagged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-allowed-'));
  fs.mkdirSync(path.join(dir, '.cortex'));
  const file = path.join(dir, '.cortex', 'allowed-commands.json');
  fs.writeFileSync(file, JSON.stringify(['npm test']));
  const handlers = allowedIpc(dir);
  assert.deepStrictEqual((await handlers['allowed:get']({})).unapproved, []);
  fs.writeFileSync(file, JSON.stringify(['npm test', 'Tools/deploy.cmd']));
  assert.deepStrictEqual((await handlers['allowed:get']({})).unapproved, ['Tools/deploy.cmd']);
});

test('saving from Settings approves the list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-allowed-'));
  const handlers = allowedIpc(dir);
  assert.deepStrictEqual((await handlers['allowed:get']({})).unapproved, []);
  fs.mkdirSync(path.join(dir, '.cortex'));
  fs.writeFileSync(path.join(dir, '.cortex', 'allowed-commands.json'), JSON.stringify(['Tools/deploy.cmd']));
  assert.deepStrictEqual((await handlers['allowed:get']({})).unapproved, ['Tools/deploy.cmd']);
  assert.deepStrictEqual((await handlers['allowed:save']({}, ['Tools/deploy.cmd', 'npm test'])).unapproved, []);
  assert.deepStrictEqual((await handlers['allowed:get']({})).unapproved, []);
});

// 3.1.6: one "Add AI" box. A key is recognised by format, tested once against that provider only,
// and stored and switched on only after the test passes.
const { createApiKeyStore, apiWorker, apiChat: realApiChat } = require('../api-workers');

function memStore() {
  let saved = null;
  return { get: () => saved, status: () => ({ configured: !!saved, source: saved ? 'keychain' : null, last4: saved ? saved.slice(-4) : null }), set: (k) => { saved = k; }, clear: () => { saved = null; } };
}

function setupAdd({ chat, keys = {}, port = null } = {}) {
  const handlers = {};
  const calls = [];
  const apiWorkerKeys = { groq: memStore(), zai: memStore(), alibaba: memStore(), gemini: memStore(), openrouter: memStore(), mistral: memStore(), freellmapi: memStore(), ...keys };
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: {}, projects: {}, workers: [],
    ptyManager: { onData: () => () => {}, onState: () => () => {}, write() {}, resize() {}, read() {} }, send() {},
    apiWorkerKeys, apiWorkerSettings: { get: () => ({}) },
    setApiWorkerEnabled: (id, on) => calls.push(['enable', id, on]),
    onApiWorkerConfigured: (id) => calls.push(['probe', id]),
    freeLlmApiPort: async () => port,
    apiChat: async (args) => { calls.push(['chat', args.id, args.key]); return chat(args); },
    isTrustedSender: () => true,
  });
  return { handlers, calls, apiWorkerKeys };
}

const GROQ_KEY = `gsk_${'A1b2'.repeat(12)}`;

test('add recognises a groq key, tests it and enables groq', async () => {
  const { handlers, calls, apiWorkerKeys } = setupAdd({ chat: async () => ({ text: 'OK', model: 'llama-x' }) });
  const r = await handlers['apiworker:add']({}, `  ${GROQ_KEY} `);
  assert.deepStrictEqual(r, { added: 'groq', model: 'llama-x' });
  assert.strictEqual(apiWorkerKeys.groq.get(), GROQ_KEY);
  assert.deepStrictEqual(calls, [['chat', 'groq', GROQ_KEY], ['enable', 'groq', true], ['probe', 'groq']]);
});

test('add with an unrecognised key returns pick and stores nothing', async () => {
  const { handlers, calls, apiWorkerKeys } = setupAdd({ chat: async () => ({ text: 'OK' }) });
  const r = await handlers['apiworker:add']({}, 'a'.repeat(32));
  assert.deepStrictEqual(r.pick, ['groq', 'zai', 'alibaba', 'gemini', 'openrouter', 'mistral', 'freellmapi']);
  assert.deepStrictEqual(calls, [], 'no trial call to any provider');
  assert.ok(Object.values(apiWorkerKeys).every((s) => s.get() === null));
  // Picking one runs the test against that provider only.
  const picked = await handlers['apiworker:add']({}, 'a'.repeat(32), 'mistral');
  assert.deepStrictEqual(picked, { added: 'mistral', model: apiWorker('mistral').defaultModel });
  assert.deepStrictEqual(calls[0], ['chat', 'mistral', 'a'.repeat(32)]);
});

test('add stores nothing when the test call fails, and returns the provider message without the key', async () => {
  const { handlers, calls, apiWorkerKeys } = setupAdd({ chat: async ({ key }) => { throw new Error(`groq HTTP 401: Invalid API Key ${key}`); } });
  const r = await handlers['apiworker:add']({}, GROQ_KEY);
  assert.ok(r.error.includes('Invalid API Key'), r.error);
  assert.strictEqual(r.id, 'groq', 'Settings marks the row that failed');
  assert.ok(!r.error.includes(GROQ_KEY), 'key scrubbed');
  assert.strictEqual(apiWorkerKeys.groq.get(), null);
  assert.deepStrictEqual(calls.map((c) => c[0]), ['chat']);
  const t = await handlers['apiworker:test']({}, 'groq', GROQ_KEY);
  assert.strictEqual(t.ok, false);
  assert.ok(!t.error.includes(GROQ_KEY));
});

test('the gemini worker uses the image key only while it is set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gem-'));
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`x${s}`), decryptString: (b) => b.toString().slice(1) };
  let image = { token: 'AIza-image-key-1234' };
  const gemini = createApiKeyStore({ entry: apiWorker('gemini'), file: path.join(dir, 'gemini-worker-key.json'), safeStorage, env: {}, fallback: () => (image ? image.token : null) });
  const { handlers } = setupAdd({ chat: async () => ({ text: 'OK' }), keys: { gemini } });
  const on = await handlers['apiworker:status']({}, 'gemini');
  assert.strictEqual(on.configured, true);
  assert.strictEqual(on.source, 'image key');
  image = null;
  const off = await handlers['apiworker:status']({}, 'gemini');
  assert.strictEqual(off.configured, false);
  assert.strictEqual(gemini.get(), null);
  gemini.set('AIza-own-key-5678');
  image = { token: 'AIza-image-key-1234' };
  assert.strictEqual(gemini.get(), 'AIza-own-key-5678', 'its own key wins');
  assert.strictEqual(gemini.source(), 'keychain');
  fs.rmSync(dir, { recursive: true, force: true });
});

// Spec change 3.1.7: the message now says what to do.
test('a FreeLLMAPI test with nothing listening says it is not running and stores nothing', async () => {
  const fetch = async () => { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3001'), { code: 'ECONNREFUSED' }); throw e; };
  const { handlers, apiWorkerKeys } = setupAdd({ chat: (args) => realApiChat({ ...args, fetch }) });
  const key = `freellmapi-${'aB3_'.repeat(5)}`;
  const r = await handlers['apiworker:add']({}, key);
  assert.strictEqual(r.error, 'FreeLLMAPI is not running (tried ports 31415 and 3001): start the FreeLLMAPI app');
  assert.strictEqual(apiWorkerKeys.freellmapi.get(), null);
  const t = await handlers['apiworker:test']({}, 'freellmapi', key);
  assert.deepStrictEqual(t, { ok: false, error: 'FreeLLMAPI is not running (tried ports 31415 and 3001): start the FreeLLMAPI app' });
});

test('apiworker:catalog lists every API worker but groq, with display fields only', async () => {
  const { handlers } = setupAdd({ chat: async () => ({ text: 'OK' }) });
  const c = await handlers['apiworker:catalog']({});
  assert.deepStrictEqual(c.map((x) => x.id), ['zai', 'alibaba', 'gemini', 'openrouter', 'mistral', 'freellmapi']);
  assert.deepStrictEqual(Object.keys(c[3]).sort(), ['accent', 'id', 'initials', 'keyUrl', 'label', 'limits', 'readOnly', 'trains']);
  assert.strictEqual(c.find((x) => x.id === 'gemini').trains, true);
});

// 3.1.6 chat v2: the chat's @ picker lists project files from git (tracked plus untracked, never ignored).
function chatIpc(root, over = {}) {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  registerIpc({
    ipcMain, session: {}, projects: { list: () => [] }, workers: [], ptyManager: { onData: () => {}, onExit: () => {}, onState: () => {} }, send: () => {}, showOpenDialog: async () => ({}),
    cortexChat: { read: () => ({ messages: [] }) }, getProjectPath: () => root, isTrustedSender: () => true, ...over,
  });
  return (ch, ...a) => handlers[ch]({}, ...a);
}
function gitProject() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  const w = (rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  require('node:child_process').execFileSync('git', ['init', '-q'], { cwd: root });
  w('.gitignore', 'target/\n*.log\n');
  w('crates/example-gpu/src/shadow.rs'); w('docs/notes-on-shadows/readme.md'); w('src/main.rs'); w('target/shadow.rs'); w('shadow.log');
  require('node:child_process').execFileSync('git', ['add', 'crates', 'src', '.gitignore'], { cwd: root });
  w('untracked/shadow-draft.md');
  return root;
}

test('chat:files ranks the file whose name matches first and never lists ignored files', async () => {
  const root = gitProject();
  const call = chatIpc(root);
  const r = await call('chat:files', 'shadow');
  assert.strictEqual(r[0], 'crates/example-gpu/src/shadow.rs');
  assert.ok(r.includes('untracked/shadow-draft.md'), 'untracked, not ignored, files are listed');
  assert.ok(!r.some((f) => f.startsWith('target/') || f.endsWith('.log')), 'ignored files never show');
  assert.ok(r.length <= 20);
  assert.deepStrictEqual(await call('chat:files', 'zzzz-nothing'), []);
});

test('chat:files caches the list for 30 s per project', async () => {
  const root = gitProject();
  let t = 0; let runs = 0;
  const real = require('node:child_process').execFileSync;
  const call = chatIpc(root, { clock: () => t, gitLsFiles: (cwd) => { runs++; return real('git', ['ls-files', '-co', '--exclude-standard'], { cwd, encoding: 'utf8' }); } });
  await call('chat:files', 'main'); await call('chat:files', 'shadow');
  assert.strictEqual(runs, 1);
  t += 31000;
  await call('chat:files', 'main');
  assert.strictEqual(runs, 2);
});

// 3.1.6 chat v2: links and file paths open only on a click, and only http(s) or files inside the project.
test('chat:open-path opens project files only: .., outside absolute paths and symlinks out are refused', async () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outside-')));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proj-')));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'main.rs'), 'fn main() {}');
  fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
  const opened = [];
  const call = chatIpc(root, { shell: { openPath: async (p) => { opened.push(p); return ''; }, openExternal: async () => {} } });
  for (const bad of [String.raw`..\..\Windows\system32\drivers\etc\hosts`, '../../etc/passwd', path.join(outside, 'secret.txt'), String.raw`C:\Windows\win.ini`, 'link/secret.txt', path.join(root, 'link', 'secret.txt'), 'src/missing.rs', '', 42]) {
    const r = await call('chat:open-path', bad);
    assert.ok(r && r.error, `${bad} is refused`);
  }
  assert.deepStrictEqual(opened, [], 'nothing outside the project opened');
  assert.deepStrictEqual(await call('chat:open-path', 'src/main.rs'), { ok: true });
  assert.deepStrictEqual(await call('chat:open-path', path.join(root, 'src', 'main.rs')), { ok: true });
  assert.deepStrictEqual(opened, [path.join(root, 'src', 'main.rs'), path.join(root, 'src', 'main.rs')]);
});

test('chat:open-url opens http(s) in the system browser and nothing else', async () => {
  const urls = [];
  const call = chatIpc(os.tmpdir(), { shell: { openPath: async () => '', openExternal: async (u) => { urls.push(u); } } });
  assert.deepStrictEqual(await call('chat:open-url', 'https://example.com/a?b=1'), { ok: true });
  assert.deepStrictEqual(await call('chat:open-url', 'http://localhost:5199/'), { ok: true });
  for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'cortex://x', 'mailto:a@b.c', 'not a url', null]) {
    assert.ok((await call('chat:open-url', bad)).error, `${bad} is refused`);
  }
  assert.deepStrictEqual(urls, ['https://example.com/a?b=1', 'http://localhost:5199/']);
});

test('FreeLLMAPI status says which port it answers on; other providers carry no port', async () => {
  const { handlers } = setupAdd({ port: 31415 });
  assert.strictEqual((await handlers['apiworker:status']({}, 'freellmapi')).port, 31415);
  assert.ok(!('port' in await handlers['apiworker:status']({}, 'mistral')));
});

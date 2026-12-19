'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEditorControl } = require('../editor-control');

function mk({ running = false, mcpAfter = 2, busy = false, closeWorks = true, auto = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  fs.writeFileSync(path.join(root, 'Game.uproject'), JSON.stringify({ EngineAssociation: '5.8' }));
  const exe = path.join(root, 'UnrealEditor.exe');
  fs.writeFileSync(exe, '');
  const t = { clock: 0, running, probes: 0, spawned: [], ps: [], cfg: { editorAuto: auto, unrealPath: exe } };
  t.ed = createEditorControl({
    spawn: (cmd, args, opts) => { t.spawned.push([cmd, args, opts]); t.running = true; return { unref() {} }; },
    execFile: (cmd, args, opts, cb) => {
      t.ps.push([cmd, args.join(' ')]);
      if (cmd === 'powershell.exe' && closeWorks) t.running = false;
      cb(null, '');
    },
    probeProcess: async () => t.running,
    probeTcp: async () => { if (!t.running) return false; t.probes += 1; return t.probes >= mcpAfter; },
    findUnreal: () => ({ key: 'unreal-mcp', def: { url: 'http://127.0.0.1:8000/mcp' } }),
    getProjectPath: () => root,
    store: { get: () => t.cfg, set: (v) => { t.cfg = v; } },
    isBusy: () => busy,
    now: () => t.clock,
    sleep: async (ms) => { t.clock += ms; },
  });
  return t;
}

test('open starts Unreal with the project once and waits for the MCP port', async () => {
  const t = mk({ mcpAfter: 3 });
  const r = await t.ed.open('unreal');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(t.spawned.length, 1);
  assert.match(t.spawned[0][1][0], /Game\.uproject$/);
  assert.strictEqual(t.spawned[0][1][1], '-ExecCmds=ModelContextProtocol.StartServer', 'the MCP server starts with the editor');
  assert.strictEqual(t.spawned[0][2].detached, true);
  assert.ok(t.ed.openedByCortex('unreal'));
  assert.strictEqual((await t.ed.status('unreal')).state, 'ready');
});

test('an editor already running is not started again and is never closed by Cortex', async () => {
  const t = mk({ running: true, mcpAfter: 1 });
  assert.deepStrictEqual(await t.ed.open('unreal'), { ok: true, already: true });
  assert.strictEqual(t.spawned.length, 0);
  const c = await t.ed.close('unreal');
  assert.strictEqual(c.ok, false);
  assert.match(c.reason, /opened by the user/);
  assert.strictEqual(t.ps.length, 0);
});

test('open times out with a reason when the MCP port never answers', async () => {
  const t = mk({ mcpAfter: Infinity });
  const r = await t.ed.open('unreal', { timeoutMs: 30000 });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /not ready after 30 s/);
});

test('close is graceful, refuses while a job runs, and reports a save prompt instead of killing', { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, async () => {
  const busy = mk({ busy: true, mcpAfter: 1 });
  await busy.ed.open('unreal');
  assert.match((await busy.ed.close('unreal')).reason, /job is running/);

  const ok = mk({ mcpAfter: 1 });
  await ok.ed.open('unreal');
  assert.deepStrictEqual(await ok.ed.close('unreal'), { ok: true });
  assert.match(ok.ps[0][1], /CloseMainWindow/);

  const stuck = mk({ mcpAfter: 1, closeWorks: false });
  await stuck.ed.open('unreal');
  const r = await stuck.ed.close('unreal', { graceMs: 9000 });
  assert.strictEqual(r.blocked, true);
  assert.match(r.reason, /save prompt/);
  const all = stuck.ps.map((p) => p.join(' ')).join('\n');
  assert.doesNotMatch(all, /taskkill|Stop-Process|\/F/);
});

test('a missing editor path is a clear error, and a .blend outside the project is refused', async () => {
  const t = mk();
  t.cfg = { editorAuto: true, unrealPath: 'Z:/nope/UnrealEditor.exe', blenderPath: 'Z:/nope/blender.exe' };
  assert.match((await t.ed.open('unreal')).reason, /set its path in Settings/);
  const b = mk();
  b.cfg.blenderPath = b.cfg.unrealPath; // any existing file stands in for blender.exe
  assert.match((await b.ed.open('blender', { file: '../../evil.blend' })).reason, /inside the project/);
});

test('an editor Cortex opened closes after the last editor job, and a new job cancels the timer', async () => {
  const { createEditorIdleCloser } = require('../editor-control');
  const closed = []; const blocked = [];
  let opened = true; let jobs = [];
  const timers = [];
  const editor = { enabled: () => true, closeWhenIdle: () => true, openedByCortex: (k) => k === 'unreal' && opened,
    close: async (k) => { closed.push(k); return k === 'unreal' && closed.length > 1 ? { ok: false, blocked: true, reason: 'save prompt' } : { ok: true }; } };
  const idle = createEditorIdleCloser({ editor, listJobs: () => jobs, setT: (fn) => { const t = { fn }; timers.push(t); return t; }, clearT: (t) => { t.cancelled = true; }, onBlocked: (k, r) => blocked.push([k, r.reason]) });
  jobs = [{ state: 'running', powers: ['unreal'] }];
  idle.check();
  assert.strictEqual(timers.length, 0, 'no timer while a job needs it');
  jobs = [{ state: 'done', powers: ['unreal'] }];
  idle.check();
  assert.ok(idle.pending('unreal'));
  jobs = [{ state: 'queued', powers: ['unreal'] }];
  idle.check();
  assert.strictEqual(timers[0].cancelled, true);
  jobs = [];
  idle.check();
  await timers[1].fn();
  assert.deepStrictEqual(closed, ['unreal']);
  idle.check();
  await timers[2].fn();
  assert.deepStrictEqual(blocked, [['unreal', 'save prompt']]);
  opened = false;
  idle.check();
  assert.strictEqual(timers.length, 3, 'never schedules for an editor the user opened');
});

test('with no path set and no registry key, the Epic Launcher list finds the engine', async () => {
  const t = mk();
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
  const engine = path.join(pd, 'UE_5.8');
  fs.mkdirSync(path.join(engine, 'Engine', 'Binaries', 'Win64'), { recursive: true });
  fs.writeFileSync(path.join(engine, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'), '');
  fs.mkdirSync(path.join(pd, 'Epic', 'UnrealEngineLauncher'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat'),
    JSON.stringify({ InstallationList: [{ AppName: 'UE_5.9', InstallLocation: 'X:\none' }, { AppName: 'UE_5.8', InstallLocation: engine }] }));
  const spawned = [];
  const ed = createEditorControl({
    spawn: (cmd) => { spawned.push(cmd); return { unref() {} }; },
    execFile: (cmd, args, opts, cb) => cb(new Error('no key')),
    probeProcess: async () => false, probeTcp: async () => true,
    findUnreal: () => ({ key: 'unreal-mcp', def: { url: 'http://127.0.0.1:8000/mcp' } }),
    getProjectPath: () => path.dirname(t.cfg.unrealPath),
    store: { get: () => ({ editorAuto: true, unrealPath: '' }), set() {} },
    now: () => 0, sleep: async () => {}, platform: 'win32', env: { ProgramData: pd },
  });
  await ed.open('unreal', { timeoutMs: 1 });
  assert.deepStrictEqual(spawned, [path.join(engine, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe')]);
});

test('close with save saves Unreal first; a failed save blocks the close instead of hitting the prompt', { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, async () => {
  const order = [];
  const t = mk({ mcpAfter: 1 }); // for its project folder and config only
  const { createEditorControl: make } = require('../editor-control');
  const base = { spawn: (c, a) => { t.running = true; return { unref() {} }; }, execFile: (cmd, args, o, cb) => { order.push('close'); t.running = false; cb(null, ''); },
    probeProcess: async () => t.running, probeTcp: async () => t.running, findUnreal: () => ({ def: { url: 'http://127.0.0.1:8000/mcp' } }),
    getProjectPath: () => path.dirname(t.cfg.unrealPath), store: { get: () => t.cfg, set() {} }, now: () => 0, sleep: async () => {} };
  const ed = make({ ...base, saveUnreal: async () => { order.push('save'); return { ok: true }; } });
  await ed.open('unreal', { timeoutMs: 1 });
  assert.deepStrictEqual(await ed.close('unreal', { save: true }), { ok: true, saved: true });
  assert.deepStrictEqual(order, ['save', 'close']);

  const bad = make({ ...base, saveUnreal: async () => ({ ok: false, reason: 'MCP down' }) });
  t.running = false; order.length = 0;
  await bad.open('unreal', { timeoutMs: 1 });
  const r = await bad.close('unreal', { save: true });
  assert.strictEqual(r.blocked, true);
  assert.match(r.reason, /saving its changes failed \(MCP down\)/);
  assert.deepStrictEqual(order, [], 'no close attempt after a failed save');
});

test('the idle closer saves only after a clean last editor job; the saver reads the code argument from the tool schema', async () => {
  const { createEditorIdleCloser, lastEditorJobClean, createUnrealSaver } = require('../editor-control');
  const job = (p) => ({ powers: ['unreal'], endedAt: 1, state: 'done', ...p });
  assert.strictEqual(lastEditorJobClean([job({ report: { status: 'done' } })], 'unreal'), true);
  assert.strictEqual(lastEditorJobClean([job({ report: { status: 'done' } }), job({ endedAt: 2, report: { status: 'partial' } })], 'unreal'), false);
  assert.strictEqual(lastEditorJobClean([job({ state: 'error' })], 'unreal'), false);
  assert.strictEqual(lastEditorJobClean([], 'unreal'), false);

  const opts = [];
  const timers = [];
  const idle = createEditorIdleCloser({ editor: { enabled: () => true, closeWhenIdle: () => true, openedByCortex: (k) => k === 'unreal', close: async (k, o) => { opts.push(o); return { ok: true }; } },
    listJobs: () => [job({ report: { status: 'done' } })], setT: (fn) => { const x = { fn }; timers.push(x); return x; }, clearT() {} });
  idle.check();
  await timers[0].fn();
  assert.deepStrictEqual(opts, [{ save: true }]);

  const calls = [];
  const save = createUnrealSaver({ findUnreal: () => ({ def: { url: 'http://127.0.0.1:8000/mcp' } }), getProjectPath: () => '/p',
    connect: async () => ({
      listTools: async () => ({ tools: [{ name: 'execute_python_code', inputSchema: { properties: { auto_save: { type: 'boolean' }, code: { type: 'string' } } } }] }),
      callTool: async (req) => { calls.push(req); return { content: [] }; },
      close: async () => { calls.push('closed'); },
    }) });
  assert.deepStrictEqual(await save(), { ok: true });
  assert.match(calls[0].arguments.code, /save_dirty_packages\(True, True\)/);
  assert.strictEqual(calls[1], 'closed');
});

test('every close outcome is reported to onClose, and the idle closer waits 8 minutes by default', { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, async () => {
  const t = mk({ mcpAfter: 1 });
  const seen = [];
  const { createEditorControl: make, createEditorIdleCloser } = require('../editor-control');
  const ed = make({ spawn: () => { t.running = true; return { unref() {} }; }, execFile: (c, a, o, cb) => { t.running = false; cb(null, ''); },
    probeProcess: async () => t.running, probeTcp: async () => t.running, findUnreal: () => ({ def: { url: 'http://127.0.0.1:8000/mcp' } }),
    getProjectPath: () => path.dirname(t.cfg.unrealPath), store: { get: () => t.cfg, set() {} }, now: () => 0, sleep: async () => {},
    onClose: (k, r, o) => seen.push([k, r.ok, o.save]) });
  await ed.close('unreal');
  await ed.open('unreal', { timeoutMs: 1 });
  await ed.close('unreal', { save: false });
  assert.deepStrictEqual(seen, [['unreal', false, false], ['unreal', true, false]]);

  let delay = null;
  const idle = createEditorIdleCloser({ editor: { enabled: () => true, closeWhenIdle: () => true, openedByCortex: () => true, close: async () => ({ ok: true }) },
    listJobs: () => [], setT: (fn, ms) => { delay = ms; return {}; }, clearT() {} });
  idle.check();
  assert.strictEqual(delay, 8 * 60000);
});

test('a config or C++ change after the editor opened marks it stale; content, docs and earlier jobs do not', () => {
  const { staleEditorChange } = require('../editor-control');
  const job = (endedAt, changedFiles) => ({ endedAt, changedFiles });
  assert.strictEqual(staleEditorChange([job(5, ['Config/DefaultGame.ini'])], 10), null, 'ended before it opened');
  assert.strictEqual(staleEditorChange([job(20, ['Docs/CHANGELOG.md', '.cortex/plan.md', 'Tools/Cortex/pie.py', 'Content/Maps/L.umap'])], 10), null);
  assert.strictEqual(staleEditorChange([job(20, ['Docs/x.md', 'Config/DefaultGame.ini'])], 10), 'Config/DefaultGame.ini');
  const win = String.raw`Plugins\SampleProjectLyraBridge\Source\A.cpp`;
  assert.strictEqual(staleEditorChange([job(20, [win])], 10), win, 'Windows separators count too');
  assert.strictEqual(staleEditorChange([job(20, ['Source/Game/Game.Build.cs'])], 10), 'Source/Game/Game.Build.cs');
  assert.strictEqual(staleEditorChange([job(20, ['Game.uproject'])], 10), 'Game.uproject');
  assert.strictEqual(staleEditorChange([job(null, ['Config/DefaultGame.ini'])], 10), null, 'still running');
});

test('open puts a valid map on the command line and remembers it; a bad map is ignored', async () => {
  const t = mk({ mcpAfter: 1 });
  await t.ed.open('unreal', { map: '/Game/Maps/L_Testland_01' });
  assert.strictEqual(t.spawned[0][1][1], '/Game/Maps/L_Testland_01');
  assert.strictEqual(t.ed.mapOf('unreal'), '/Game/Maps/L_Testland_01');
  const bad = mk({ mcpAfter: 1 });
  await bad.ed.open('unreal', { map: '../../evil -run=x' });
  assert.match(bad.spawned[0][1][1], /ExecCmds/);
  assert.strictEqual(bad.ed.mapOf('unreal'), null);
});

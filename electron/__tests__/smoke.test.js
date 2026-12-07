'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSession } = require('../session');
const { createPtyManager } = require('../pty-manager');
const { registerIpc } = require('../ipc');
const { createProjectStore } = require('../projects');
const { loadWorkers, enabledWorkers, advisorSpec } = require('../workers');

test('smoke: project:load opens only the advisor; pane:open starts enabled workers, missing command errors, writes route', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-smoke-'));
  const projDir = path.join(tmp, 'my project');
  fs.mkdirSync(projDir);
  const workersFile = path.join(tmp, 'workers.json');
  const defaults = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workers.default.json'), 'utf8'));
  defaults.push({ id: 'ghost', label: 'Ghost', launch: { command: 'no-such-cmd', args: [] }, completion: 'idle', strengths: [], enabled: true });
  fs.writeFileSync(workersFile, JSON.stringify(defaults));

  const { workers: all, errors } = loadWorkers(workersFile);
  assert.deepStrictEqual(errors, []);
  const workers = enabledWorkers(all);

  const spawned = []; // { command, args, opts, child }
  const spawnPty = (command, args, opts) => {
    if (command === 'no-such-cmd') throw new Error('File not found');
    const child = { written: [], dataCb: null, onData(cb) { this.dataCb = cb; }, onExit() {}, write(s) { this.written.push(s); }, resize() {}, kill() {} };
    spawned.push({ command, args, opts, child });
    return child;
  };

  const projects = createProjectStore(path.join(tmp, 'projects.json'));
  const project = projects.add(projDir);
  let session;
  const ptyManager = createPtyManager({ spawnPty, getAllowedCwd: () => session.allowedCwd() });
  session = createSession({ projects, workers, advisor: advisorSpec(), ptyManager, resolve: (c) => c });

  const handlers = {};
  const sent = [];
  const timers = [];
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session, projects, workers, ptyManager,
    send: (c, p) => sent.push([c, p]),
    showOpenDialog: async () => ({ canceled: true }),
    isTrustedSender: () => true,
    schedule: (fn) => timers.push(fn),
  });

  const r = await handlers['project:load']({}, project.id);
  assert.deepStrictEqual(r.panes.map((p) => p.paneId), ['cortex']);
  assert.strictEqual(spawned.length, 1);
  assert.deepStrictEqual(await handlers['pane:open']({}, 'local-llm'), { error: 'Local LLM has no terminal: it runs through llama-server (Settings, Local LLM)' });
  for (const id of ['claude-sonnet', 'claude-haiku', 'antigravity', 'freebuff', 'ghost']) await handlers['pane:open']({}, id);
  const ids = ['cortex', 'claude-sonnet', 'claude-haiku', 'antigravity', 'freebuff', 'ghost'];

  assert.strictEqual(spawned.length, 5); // ghost never produced a child
  for (const s of spawned) assert.strictEqual(s.opts.cwd, projDir);
  assert.deepStrictEqual(spawned[0].args.slice(0, 4), ['--model', 'opus', '--effort', 'medium']);

  assert.strictEqual(ptyManager.state('ghost'), 'error');
  for (const id of ids.filter((i) => i !== 'ghost')) assert.strictEqual(ptyManager.state(id), 'running');

  await handlers['pty:write']({}, 'freebuff', 'hi\r');
  const fb = spawned.find((s) => s.command === 'freebuff').child;
  assert.deepStrictEqual(fb.written, ['hi\r']);
  assert.ok(spawned.filter((s) => s.command !== 'freebuff').every((s) => s.child.written.length === 0));

  fb.dataCb('a'); fb.dataCb('b');
  timers.forEach((f) => f());
  assert.deepStrictEqual(sent.filter((x) => x[0] === 'pty:data'), [['pty:data', { paneId: 'freebuff', data: 'ab' }]]);
  assert.ok(sent.some((x) => x[0] === 'pty:state' && x[1].paneId === 'ghost' && x[1].state === 'error'));

  fs.rmSync(tmp, { recursive: true, force: true });
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startCortexMcp } = require('../cortex-mcp');
const { createTaskStore } = require('../task-store');

const WORKERS = [{ id: 'claude-sonnet', label: 'Claude Sonnet', strengths: ['Solid'], enabled: true }];

function fakeRunner() {
  const jobs = new Map();
  const listeners = new Set();
  const runner = {
    started: [],
    start(a) {
      runner.started.push(a);
      const job = { id: `j${runner.started.length}`, ...a, state: 'running', startedAt: Date.now(), lastLine: '', output: '' };
      jobs.set(job.id, job);
      return job;
    },
    get: (id) => jobs.get(id) || null,
    list: () => [...jobs.values()],
    cancel() {},
    change(job) { for (const listener of [...listeners]) listener(job); },
    onUpdate(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  return runner;
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-task-mcp-'));
  const configPath = path.join(dir, 'cortex-mcp.json');
  const runner = fakeRunner();
  const tasks = createTaskStore();
  tasks.open({ id: 'p1', name: 'Fixture', path: dir }, []);
  const ready = startCortexMcp({
    diffStat: async () => '', // git under a full parallel run made the retry test flaky
    runner, workers: WORKERS, configPath, tasks, getProjectPath: () => dir,
    connectorStatus: async () => ({ supportsUnreal: false, connectors: [] }),
  });
  t.after(async () => {
    await (await ready).stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return ready.then(async (srv) => {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.cortex;
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
    t.after(() => client.close());
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content && result.content[0] && result.content[0].text;
      let data = null;
      try { data = JSON.parse(text); } catch { /* error text */ }
      return { ...result, data };
    };
    return { runner, tasks, client, call, dir };
  });
}

test('task tools are registered and create does not launch a worker', async (t) => {
  const { client, call, runner, tasks } = await setup(t);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ['task_create', 'task_list', 'task_get', 'task_update']) assert.ok(names.includes(name), name);
  assert.ok(!names.some((name) => /task_(archive|review)/.test(name))); // task_accept is tested below
  const created = await call('task_create', { title: 'Ship the task board', acceptanceCriteria: ['Board renders'] });
  assert.strictEqual(created.isError, undefined);
  assert.strictEqual(created.data.status, 'ready');
  assert.strictEqual(runner.started.length, 0);
  assert.strictEqual(tasks.list().length, 1);
  const listed = await call('task_list', {});
  assert.strictEqual(listed.data.tasks.length, 1);
  assert.strictEqual(listed.data.summary.ready, 1);
  const got = await call('task_get', { taskId: created.data.id });
  assert.strictEqual(got.data.title, 'Ship the task board');
  const updated = await call('task_update', { taskId: created.data.id, planStep: 'Build the board' });
  assert.strictEqual(updated.data.planStep, 'Build the board');
});

test('a blocked task refuses linked delegation and returns the blocking task', async (t) => {
  const { call, runner, tasks } = await setup(t);
  const dep = await call('task_create', { title: 'Prerequisite' });
  const dependent = await call('task_create', { title: 'Dependent', dependencyIds: [dep.data.id] });
  const refused = await call('delegate', { worker: 'claude-sonnet', task: 'do it', mode: 'edit', taskId: dependent.data.id });
  assert.strictEqual(refused.isError, true);
  assert.match(refused.content[0].text, /dependencies are incomplete/);
  assert.match(refused.content[0].text, /Prerequisite/);
  assert.strictEqual(runner.started.length, 0);
  assert.strictEqual(tasks.get(dependent.data.id).linkedJobCount, 0);
});

test('dependency completion starts nothing; linked delegation then carries taskId', async (t) => {
  const { call, runner, tasks } = await setup(t);
  const dep = await call('task_create', { title: 'Prerequisite', acceptanceCriteria: ['Done'] });
  const dependent = await call('task_create', { title: 'Dependent', dependencyIds: [dep.data.id] });
  tasks.syncJobs([{ id: 'a1b2', worker: 'claude-sonnet', mode: 'edit', task: 'done', state: 'done', startedAt: 1, endedAt: 2, changedFiles: ['src/a.ts'], summary: 'Done.', taskId: dep.data.id }]);
  tasks.accept(dep.data.id, { note: 'Verified the prerequisite.' });
  assert.strictEqual(runner.started.length, 0);
  assert.strictEqual(tasks.get(dependent.data.id).status, 'ready');
  const accepted = await call('delegate', { worker: 'claude-sonnet', task: 'do it', mode: 'edit', taskId: dependent.data.id });
  assert.strictEqual(accepted.isError, undefined);
  assert.strictEqual(runner.started.length, 1);
  assert.strictEqual(runner.started[0].taskId, dependent.data.id);
});

test('retry inherits the task and a conflicting taskId is refused', async (t) => {
  const { call, runner, tasks } = await setup(t);
  const first = await call('task_create', { title: 'Retry me' });
  const second = await call('task_create', { title: 'Wrong task' });
  const started = await call('delegate', { worker: 'claude-sonnet', task: 'attempt', mode: 'edit', taskId: first.data.id });
  assert.strictEqual(runner.started[0].taskId, first.data.id);
  Object.assign(runner.get(started.data.jobId), { state: 'error', endedAt: 3, error: 'boom' });
  const retried = await call('delegate', { worker: 'claude-sonnet', task: 'try again', mode: 'edit', retryOf: started.data.jobId });
  assert.strictEqual(retried.isError, undefined);
  assert.strictEqual(runner.started[1].taskId, first.data.id);
  const conflict = await call('delegate', { worker: 'claude-sonnet', task: 'wrong', mode: 'edit', retryOf: started.data.jobId, taskId: second.data.id });
  assert.strictEqual(conflict.isError, true);
  assert.match(conflict.content[0].text, /same taskId/);
  assert.strictEqual(runner.started.length, 2);
  assert.ok(tasks.get(first.data.id).linkedJobIds.length === 0, 'MCP does not invent task links outside runner reconciliation');
});

test('Cortex accepts a verified task in or out of a run; critical warnings and no criteria stay for the user', () => {
  const { cortexAccept } = require('../cortex-mcp');
  let run = null; const calls = [];
  const base = { acceptanceCriteria: ['Build exits 0'], warnings: [] };
  const views = { a: base, b: { ...base, warnings: [{ code: 'out_of_scope', severity: 'critical' }] }, c: { ...base, acceptanceCriteria: [] }, d: { ...base, warnings: [{ code: 'no_changes', severity: 'action' }] } };
  const deps = { runs: { status: () => run }, tasks: { get: (id) => views[id] || null, accept: (id, input) => { calls.push([id, input]); return { id } } } };
  const note = 'Read build_editor.log: exit 0, no errors.';
  assert.throws(() => cortexAccept(deps, { taskId: 'b', note }), /critical warnings \(out_of_scope\)/);
  assert.throws(() => cortexAccept(deps, { taskId: 'c', note }), /no acceptance criteria/);
  assert.deepStrictEqual(cortexAccept(deps, { taskId: 'd', note }), { id: 'd' });
  run = { goal: 'G' };
  assert.throws(() => cortexAccept(deps, { taskId: 'b', note }), /critical warnings/);
  assert.deepStrictEqual(cortexAccept(deps, { taskId: 'a', note }), { id: 'a' });
  assert.deepStrictEqual(calls, [['d', { note, reviewer: 'Cortex' }], ['a', { note, reviewer: 'Cortex (autopilot)' }]]);
});

test('a changed allow-listed script is an action warning Cortex may accept after review', () => {
  const { cortexAccept } = require('../cortex-mcp');
  const task = { acceptanceCriteria: ['Harness passes'], warnings: [{ code: 'allowlisted_script_changed', severity: 'action' }] };
  const calls = [];
  const deps = { runs: { status: () => null }, tasks: { get: () => task, accept: (id, input) => { calls.push(input.reviewer); return { id }; } } };
  assert.deepStrictEqual(cortexAccept(deps, { taskId: 't', note: 'Read the harness diff: only the PktLoss option was added.' }), { id: 't' });
  assert.deepStrictEqual(calls, ['Cortex']);
});

test('task_accept refuses while the latest done job was never read, unless the note names it', () => {
  const { cortexAccept } = require('../cortex-mcp');
  const accepted = [];
  const view = (jobs) => ({ acceptanceCriteria: ['Build exits 0'], warnings: [], jobs });
  let current = view([{ id: 'ab12', state: 'error' }, { id: 'cd34', state: 'done' }]);
  const tasks = { get: () => current, accept: (id, v) => { accepted.push(v.note); return { id }; } };
  const runs = { status: () => null };
  assert.throws(() => cortexAccept({ tasks, runs }, { taskId: 't', note: 'Checked the build output.' }), /read job_result for cd34 first/);
  cortexAccept({ tasks, runs }, { taskId: 't', note: 'Read the diff of cd34; build exits 0.' });
  current = view([{ id: 'cd34', state: 'done', resultReadAt: 5 }]);
  cortexAccept({ tasks, runs }, { taskId: 't', note: 'Checked the build output.' });
  assert.strictEqual(accepted.length, 2);
});

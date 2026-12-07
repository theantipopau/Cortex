'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createJobRunner } = require('../jobs');
const { startCortexMcp } = require('../cortex-mcp');
const { registerIpc } = require('../ipc');

let gitOk = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { gitOk = false; }
const skip = gitOk ? false : 'git is not available';

const WORKERS = [
  { id: 'claude-sonnet', label: 'Claude Sonnet', strengths: ['Solid'], enabled: true },
  { id: 'claude-haiku', label: 'Claude Haiku', strengths: ['Mechanical'], enabled: true },
];

// real runner + real MCP server + real SDK client + real registerIpc; only the worker adapters are fake
async function setup(t, { project = true, adapters } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-e2e-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const runner = createJobRunner({ adapters, getProjectPath: () => (project ? repo : null) });
  const configPath = path.join(dir, 'cortex-mcp.json');
  const srv = await startCortexMcp({ runner, workers: WORKERS, configPath });
  const sent = [];
  registerIpc({
    ipcMain: { handle() {} }, session: {}, projects: {}, workers: WORKERS, runner,
    ptyManager: { onData() {}, onState() {} }, send: (c, p) => sent.push([c, p]),
  });
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.cortex;
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  t.after(async () => { await client.close(); await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    let data = null;
    try { data = JSON.parse(r.content[0].text); } catch { /* error text */ }
    return { ...r, data, text: r.content[0].text };
  };
  const waitDone = async (jobId) => {
    for (let i = 0; i < 20; i++) {
      const s = (await call('job_status', { jobId, waitMs: 5000 })).data;
      if (['done', 'error', 'timeout', 'cancelled'].includes(s.state)) return s;
    }
    throw new Error('job never finished');
  };
  return { repo, call, sent, waitDone };
}

test('delegate edit job end to end: result, changedFiles and UI updates without output', { skip }, async (t) => {
  const edit = { async run({ cwd, onLine }) { onLine('writing'); fs.writeFileSync(path.join(cwd, 'hello.txt'), 'hi'); return { result: 'wrote hello.txt' }; } };
  const { call, sent, waitDone } = await setup(t, { adapters: { 'claude-sonnet': edit } });

  const workers = (await call('list_workers', {})).data;
  assert.ok(workers.find((w) => w.id === 'claude-sonnet'));

  const { jobId } = (await call('delegate', { worker: 'claude-sonnet', task: 'make hello', mode: 'edit' })).data;
  assert.ok(jobId);
  assert.strictEqual((await waitDone(jobId)).state, 'done');

  const r = (await call('job_result', { jobId })).data;
  assert.strictEqual(r.state, 'done');
  assert.strictEqual(r.summary, 'wrote hello.txt');
  assert.strictEqual(r.result, undefined);
  assert.strictEqual((await call('job_result', { jobId, full: true })).data.result, 'wrote hello.txt');
  assert.deepStrictEqual(r.changedFiles, ['hello.txt']);

  const states = sent.filter(([c, p]) => c === 'jobs:update' && p.id === jobId).map(([, p]) => p.state);
  assert.ok(states.includes('running') && states.includes('done'));
  for (const [c, p] of sent) if (c === 'jobs:update') assert.ok(!('output' in p));
});

test('two edit delegates: second stays queued until the first is done', { skip }, async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = { async run() { await gate; return { result: 'a' }; } };
  const fast = { async run() { return { result: 'b' }; } };
  const { call, waitDone } = await setup(t, { adapters: { 'claude-sonnet': slow, 'claude-haiku': fast } });

  const a = (await call('delegate', { worker: 'claude-sonnet', task: 'one', mode: 'edit' })).data.jobId;
  const b = (await call('delegate', { worker: 'claude-haiku', task: 'two', mode: 'edit' })).data.jobId;
  assert.strictEqual((await call('job_status', { jobId: b })).data.state, 'queued');
  release();
  await waitDone(a);
  assert.strictEqual((await waitDone(b)).state, 'done');
});

test('delegate with no project loaded is an MCP tool error', async (t) => {
  const { call } = await setup(t, { project: false, adapters: { 'claude-sonnet': { async run() { return {}; } } } });
  const r = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read' });
  assert.strictEqual(r.isError, true);
  assert.match(r.text, /no project loaded/);
});

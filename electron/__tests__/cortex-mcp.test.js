'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startCortexMcp } = require('../cortex-mcp');
const { advisorSpec } = require('../workers');

const WORKERS = [
  { id: 'claude-sonnet', label: 'Claude Sonnet', strengths: ['Solid'], enabled: true },
  { id: 'claude-haiku', label: 'Claude Haiku', strengths: ['Mechanical'], enabled: true },
  { id: 'antigravity', label: 'Antigravity', strengths: ['Cheap'], enabled: true },
  { id: 'freebuff', label: 'Freebuff', strengths: ['Bulk'], enabled: true },
  { id: 'codex', label: 'Codex', strengths: [], enabled: true },
  { id: 'copilot', label: 'GitHub Copilot', strengths: ['Review'], enabled: true },
  { id: 'groq', label: 'Groq', strengths: ['Fast'], enabled: true },
];

function fakeRunner() {
  const jobs = new Map();
  const listeners = new Set();
  const r = {
    started: [],
    start(a) {
      if (a.worker === 'codex') throw new Error('unknown worker');
      r.started.push(a);
      const job = { id: `j${r.started.length}`, ...a, state: 'running', lastLine: '', startedAt: Date.now(), output: '', unrestricted: false };
      jobs.set(job.id, job);
      return job;
    },
    get: (id) => jobs.get(id) || null,
    cancel(id) { const j = jobs.get(id); if (j) { j.state = 'cancelled'; r.change(j); } },
    onUpdate(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    change(j) { for (const l of [...listeners]) l(j); },
  };
  return r;
}

async function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-'));
  const configPath = path.join(dir, 'cortex-mcp.json');
  const runner = fakeRunner();
  // Keep connector probing out of the MCP protocol tests; the connector module
  // and endpoint get their own focused tests.
  const connectorStatus = async (id) => ({ supportsUnreal: id === 'freebuff', unrealConnected: null, supportsBlender: id === 'freebuff', blenderConnected: null, connectors: [] });
  const srv = await startCortexMcp({ runner, workers: WORKERS, configPath, connectorStatus, ...extra });
  t.after(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.cortex;
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  t.after(() => client.close());
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content && r.content[0] && r.content[0].text;
    let data = null;
    try { data = JSON.parse(text); } catch { /* error text */ }
    return { ...r, data };
  };
  return { runner, srv, configPath, cfg, client, call };
}

test('tools/list returns the tools', async (t) => {
  const { client } = await setup(t);
  const names = (await client.listTools()).tools.map((x) => x.name).sort();
  assert.deepStrictEqual(names, ['ask_decision', 'cancel_job', 'capture_screenshot', 'delegate', 'end_run', 'generate_image', 'job_output', 'job_result', 'job_status', 'list_skills', 'list_workers', 'notify', 'start_run', 'task_accept', 'task_create', 'task_get', 'task_list', 'task_update', 'wait_jobs', 'withdraw_decision']);
});

test('list_workers reports editCapable, unrestricted and available', async (t) => {
  const { call } = await setup(t);
  // 3.1.6 token trim: list_workers is short by default; these fields need detail true
  const list = (await call('list_workers', { detail: true })).data;
  const by = Object.fromEntries(list.map((w) => [w.id, w]));
  assert.strictEqual(by['claude-sonnet'].editCapable, true);
  assert.strictEqual(by.antigravity.editCapable, false);
  assert.strictEqual(by.copilot.editCapable, true);
  assert.strictEqual(by.copilot.readOnly, false);
  assert.strictEqual(by.freebuff.editCapable, true);
  assert.strictEqual(by.freebuff.unrestricted, true);
  assert.ok(by.freebuff.models.includes('MiMo 2.6 Pro') && !by.freebuff.models.some((m) => /Space Bunny/.test(m)));
  assert.strictEqual(by.freebuff.defaultModel, 'DeepSeek V4.1 Flash');
  assert.ok(/modelGuide/.test(by.freebuff.modelNotes));
  assert.strictEqual(by['claude-sonnet'].models, undefined);
  assert.ok(!by.cortex);
});

test('request without the token gets 401 and starts nothing', async (t) => {
  const { runner, cfg } = await setup(t);
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delegate', arguments: { worker: 'claude-sonnet', task: 'x', mode: 'read' } } });
  for (const auth of [undefined, 'Bearer nope']) {
    const res = await fetch(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(auth ? { authorization: auth } : {}) }, body });
    assert.strictEqual(res.status, 401);
  }
  assert.strictEqual(runner.started.length, 0);
});

test('delegate starts a job via the runner and returns its id', async (t) => {
  const { runner, call } = await setup(t);
  const r = await call('delegate', { worker: 'claude-sonnet', task: 'do it', mode: 'edit' });
  assert.deepStrictEqual(r.data, { jobId: 'j1', state: 'running' });
  assert.deepStrictEqual(runner.started[0], { worker: 'claude-sonnet', task: 'do it', mode: 'edit' });
});

test('delegate reason is optional and passed through unchanged when present', async (t) => {
  const { runner, call } = await setup(t);
  const plain = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read' });
  assert.strictEqual(plain.isError, undefined);
  assert.strictEqual(runner.started[0].reason, undefined);
  const withReason = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read', reason: 'backend owner' });
  assert.strictEqual(withReason.isError, undefined);
  assert.strictEqual(runner.started[1].reason, 'backend owner');
});

test('delegate model: passed for freebuff, tool error for other workers or unknown models', async (t) => {
  const { runner, call } = await setup(t);
  const r = await call('delegate', { worker: 'freebuff', task: 'x', mode: 'read', model: 'DeepSeek V4.1 Flash' });
  assert.strictEqual(r.isError, undefined);
  assert.strictEqual(runner.started[0].model, 'DeepSeek V4.1 Flash');
  const r2 = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read', model: 'DeepSeek V4.1 Flash' });
  assert.strictEqual(r2.isError, true);
  assert.match(r2.content[0].text, /only supported for freebuff/);
  const r3 = await call('delegate', { worker: 'freebuff', task: 'x', mode: 'read', model: 'Space Bunny Alpha' });
  assert.strictEqual(r3.isError, true);
  assert.strictEqual(runner.started.length, 1);
});

test('delegate picks DeepSeek for every Freebuff job when Cortex omits a model', async (t) => {
  const { runner, call } = await setup(t);
  await call('delegate', { worker: 'freebuff', task: 'fix the parser', mode: 'edit' });
  await call('delegate', { worker: 'freebuff', task: 'review the diff', mode: 'read' });
  await call('delegate', { worker: 'freebuff', task: 'implement the endpoint', mode: 'read' });
  assert.deepStrictEqual(runner.started.map((j) => j.model), ['DeepSeek V4.1 Flash', 'DeepSeek V4.1 Flash', 'DeepSeek V4.1 Flash']);
});

test('delegate antigravity edit is a tool error; runner errors too', async (t) => {
  const { runner, call } = await setup(t);
  const r = await call('delegate', { worker: 'antigravity', task: 'x', mode: 'edit' });
  assert.strictEqual(r.isError, true);
  assert.match(r.content[0].text, /read-only/);
  const r2 = await call('delegate', { worker: 'codex', task: 'x', mode: 'read' });
  assert.strictEqual(r2.isError, true);
  assert.strictEqual(runner.started.length, 0);
});

test('job_status long-polls until the state changes, and until waitMs', async (t) => {
  const { runner, call } = await setup(t);
  const { data: { jobId } } = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read' });
  const p = call('job_status', { jobId, waitMs: 20000 });
  await new Promise((r) => setTimeout(r, 150));
  const j = runner.get(jobId); j.state = 'done'; runner.change(j);
  const t0 = Date.now();
  assert.strictEqual((await p).data.state, 'done');
  assert.ok(Date.now() - t0 < 3000);
  const { data: { jobId: id2 } } = await call('delegate', { worker: 'claude-sonnet', task: 'y', mode: 'read' });
  const t1 = Date.now();
  const s = (await call('job_status', { jobId: id2, waitMs: 300 })).data;
  assert.strictEqual(s.state, 'running');
  assert.ok(Date.now() - t1 >= 250);
  assert.strictEqual((await call('job_status', { jobId: 'nope', waitMs: 0 })).isError, true);
});

test('job_result caps result at 64 KB', async (t) => {
  const { runner, call } = await setup(t);
  const { data: { jobId } } = await call('delegate', { worker: 'freebuff', task: 'x', mode: 'edit' });
  Object.assign(runner.get(jobId), { state: 'done', result: 'a'.repeat(100000), changedFiles: ['a.txt'], unrestricted: true });
  const d = (await call('job_result', { jobId, full: true })).data;
  assert.ok(d.result.length <= 65536);
  assert.ok(d.result.length > 60000);
  assert.match(d.note, /truncated/);
  assert.deepStrictEqual(d.changedFiles, ['a.txt']);
  assert.strictEqual(d.unrestricted, true);
});

test('cancel_job cancels', async (t) => {
  const { runner, call } = await setup(t);
  const { data: { jobId } } = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read' });
  await call('cancel_job', { jobId });
  assert.strictEqual(runner.get(jobId).state, 'cancelled');
});

test('config file has url and token and is removed by stop()', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-'));
  const configPath = path.join(dir, 'c.json');
  const srv = await startCortexMcp({ runner: fakeRunner(), workers: WORKERS, configPath });
  const c = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers.cortex;
  assert.strictEqual(c.type, 'http');
  assert.strictEqual(c.url, srv.url);
  assert.match(c.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.match(c.headers.Authorization, /^Bearer [0-9a-f]{64}$/);
  await srv.stop();
  assert.ok(!fs.existsSync(configPath));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('server binds 127.0.0.1 only', async (t) => {
  const { cfg } = await setup(t);
  const port = new URL(cfg.url).port;
  const other = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (!other) return;
  await assert.rejects(new Promise((res, rej) => {
    const q = http.get({ host: other.address, port, timeout: 1500 }, res);
    q.on('error', rej);
    q.on('timeout', () => q.destroy(new Error('timeout')));
  }));
});

test('advisorSpec with mcpConfig adds --mcp-config; prompt mentions delegate, no double quotes', () => {
  const a = advisorSpec({ mcpConfig: 'C:\\x\\cortex-mcp.json' });
  const i = a.launch.args.indexOf('--mcp-config');
  assert.ok(i >= 0);
  assert.strictEqual(a.launch.args[i + 1], 'C:\\x\\cortex-mcp.json');
  const p = a.launch.args[a.launch.args.indexOf('--append-system-prompt') + 1];
  assert.match(p, /delegate/);
  assert.ok(!p.includes('"'));
  assert.ok(!advisorSpec().launch.args.includes('--mcp-config'));
});

// ---- powers ----
test('delegate passes powers through; unknown power and unsupported combos are tool errors', async (t) => {
  const { runner, call } = await setup(t);
  const ok = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read', powers: ['blender', 'capture'] });
  assert.ok(!ok.isError);
  assert.deepStrictEqual(runner.started[0].powers, ['blender', 'capture']);
  const fb = await call('delegate', { worker: 'freebuff', task: 'x', mode: 'read', powers: ['shell'] });
  assert.ok(!fb.isError);
  assert.deepStrictEqual(runner.started[1].powers, ['shell']);
  for (const [worker, powers, re] of [['freebuff', ['unreal'], /freebuff does not support/], ['claude-haiku', ['blender'], /claude-haiku does not support/], ['claude-sonnet', ['nope'], /unknown power/], ['antigravity', ['blender'], /antigravity does not support/], ['codex', ['unreal'], /codex does not support/]]) {
    const r = await call('delegate', { worker, task: 'x', mode: 'read', powers });
    assert.strictEqual(r.isError, true, worker);
    assert.match(r.content[0].text, re);
  }
  assert.strictEqual(runner.started.length, 2);
});

test('list_workers reports allowed powers per worker, sandboxed codex and editorBusy', async (t) => {
  const { runner, call } = await setup(t);
  runner.editorBusy = () => true;
  // 3.1.6 token trim: list_workers is short by default; these fields need detail true
  const list = (await call('list_workers', { detail: true })).data;
  const by = Object.fromEntries(list.map((w) => [w.id, w]));
  assert.ok(by['claude-sonnet'].powers.includes('unreal'));
  assert.deepStrictEqual(by.antigravity.powers, ['capture', 'image']);
  assert.ok(!by.freebuff.powers.includes('unreal') && !by.freebuff.powers.includes('blender'));
  assert.ok(!by['claude-haiku'].powers.includes('unreal'));
  assert.ok(by.codex.powers.includes('shell') && !by.codex.powers.includes('blender'));
  assert.strictEqual(by.codex.sandboxed, true);
  assert.strictEqual(by['claude-sonnet'].editorBusy, true);
});

test('list_workers surfaces quota and worker-scoped connector capability, not global connectors', async (t) => {
  const { call } = await setup(t, {
    getQuota: () => ({ freebuff: { unit: 'h', leftHours: 2.5, low: true } }),
    connectorStatus: async (id) => (id === 'freebuff' ? {
      supportsUnreal: true, unrealConnected: false, supportsBlender: true, blenderConnected: null,
      connectors: [
        { name: 'Unreal MCP', power: 'unreal', status: 'editor offline' },
        { name: 'Blender MCP', power: 'blender', status: 'unknown' },
        { name: 'Cortex job MCP', power: null, status: 'ready' },
      ],
    } : { supportsUnreal: true, unrealConnected: null, supportsBlender: true, blenderConnected: null, connectors: [] }),
  });
  // 3.1.6 token trim: list_workers is short by default; these fields need detail true
  const by = Object.fromEntries((await call('list_workers', { detail: true })).data.map((w) => [w.id, w]));
  assert.strictEqual(by.freebuff.quota.leftHours, 2.5);
  assert.strictEqual(by.freebuff.supportsUnreal, true);
  assert.strictEqual(by.freebuff.unrealConnected, false);
  assert.deepStrictEqual(by.freebuff.connectors.map((c) => c.status), ['editor offline', 'unknown', 'ready']);
  assert.strictEqual(by.freebuff.connectorPolicy, 'requested powers only');
  assert.strictEqual(by['claude-sonnet'].quota, undefined);
});

test('job_status and job_result surface editorBusy and sandboxed', async (t) => {
  const { runner, call } = await setup(t);
  runner.editorBusy = () => true;
  const { data: { jobId } } = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'read' });
  assert.strictEqual((await call('job_status', { jobId, waitMs: 0 })).data.editorBusy, true);
  Object.assign(runner.get(jobId), { state: 'done', sandboxed: true });
  assert.strictEqual((await call('job_result', { jobId })).data.sandboxed, true);
});

test('cortex prompt mentions powers and the editor-busy rule', () => {
  const p = advisorSpec({ mcpConfig: 'x' }).launch.args.join(' ');
  assert.match(p, /powers/);
  assert.match(p, /editorBusy/);
  assert.match(p, /codex/i);
});

test('delegate passes files; retryOf appends summary, error and git diff --stat', async (t) => {
  const { runner, call } = await setup(t, { getProjectPath: () => 'C:\\p', diffStat: async () => ' a.txt | 2 +-' });
  const { data: { jobId } } = await call('delegate', { worker: 'claude-sonnet', task: 'x', mode: 'edit', files: ['src/a.js', 'lib/'] });
  assert.deepStrictEqual(runner.started[0].files, ['src/a.js', 'lib/']);
  Object.assign(runner.get(jobId), { state: 'error', error: 'boom exact', summary: 'tried it' });
  await call('delegate', { worker: 'claude-sonnet', task: 'again', mode: 'edit', retryOf: jobId });
  const a = runner.started[1];
  assert.strictEqual(a.retryOf, jobId);
  assert.match(a.task, /^again/);
  assert.match(a.task, /tried it/);
  assert.match(a.task, /boom exact/);
  assert.match(a.task, /a\.txt \| 2/);
  assert.strictEqual((await call('delegate', { worker: 'claude-sonnet', task: 'z', mode: 'edit', retryOf: 'nope' })).isError, true);
});

test('job_result is short by default: summary, report, outOfScope, usage; full adds text', async (t) => {
  const { runner, call } = await setup(t);
  const { data: { jobId } } = await call('delegate', { worker: 'freebuff', task: 'x', mode: 'edit' });
  const report = { status: 'done', summary: 'did it', accomplished: [], remaining: [], blockers: [] };
  Object.assign(runner.get(jobId), { state: 'done', result: 'long text', summary: 'did it', report, outOfScope: ['x.js'], usage: { durationMs: 5, inputTokens: 1, outputTokens: 2, costUsd: 0.1 } });
  assert.strictEqual(runner.get(jobId).resultReadAt, undefined);
  const d = (await call('job_result', { jobId })).data;
  assert.ok(Number.isFinite(runner.get(jobId).resultReadAt));
  assert.strictEqual(d.result, undefined);
  assert.strictEqual(d.summary, 'did it');
  assert.deepStrictEqual(d.report, report);
  assert.deepStrictEqual(d.outOfScope, ['x.js']);
  assert.strictEqual(d.usage.costUsd, 0.1);
  assert.strictEqual((await call('job_result', { jobId, full: true })).data.result, 'long text');
});

test('list_workers shares Claude week exhaustion with Haiku and marks the active Freebuff engine', async (t) => {
  const { call } = await setup(t, {
    getQuota: () => ({ 'claude-haiku': { leftPct: 0, resetsAt: null } }),
    getActiveEngine: () => 'freebuff',
  });
  // 3.1.6 token trim: list_workers is short by default; these fields need detail true
  const by = Object.fromEntries((await call('list_workers', { detail: true })).data.map((w) => [w.id, w]));
  assert.strictEqual(by['claude-haiku'].status, 'exhausted');
  assert.strictEqual(by['claude-haiku'].available, false);
  assert.strictEqual(by.freebuff.isCortex, true);
  assert.strictEqual(by.freebuff.available, true);
  assert.strictEqual(by.freebuff.activeEngine, 'freebuff');
  assert.match(by.freebuff.label, /active engine/);
});

test('an auth failure makes the worker off and excludes it from available delegation', async (t) => {
  const { call, runner } = await setup(t, { getAuthFailure: (id) => (id === 'groq' ? { source: 'probe' } : null) });
  // 3.1.6 token trim: list_workers is short by default; these fields need detail true
  const list = (await call('list_workers', { detail: true })).data;
  const groq = list.find((w) => w.id === 'groq');
  assert.strictEqual(groq.status, 'off');
  assert.strictEqual(groq.available, false);
  assert.strictEqual(groq.authFailed, true);
  assert.strictEqual(groq.reason, 'auth failed: replace key');
  assert.ok(!list.filter((w) => w.available).some((w) => w.id === 'groq'));
  const r = await call('delegate', { worker: 'groq', task: 'x', mode: 'read' });
  assert.strictEqual(r.isError, true);
  assert.match(r.content[0].text, /auth failed: replace key/);
  assert.strictEqual(runner.started.length, 0);
});

test('list_workers flags cooling and unavailable workers', async (t) => {
  const until = Date.now() + 60000;
  let traced = null;
  const { call } = await setup(t, {
    isAvailable: (id) => id !== 'freebuff',
    probeReason: (id) => (id === 'freebuff' ? 'missing binary: freebuff-mcp' : ''),
    onAvailability: (rows) => { traced = rows; },
  });
  let by = Object.fromEntries((await call('list_workers', {})).data.map((w) => [w.id, w]));
  assert.strictEqual(by.freebuff.available, false);
  assert.match(by.freebuff.reason, /missing binary: freebuff-mcp/);
  assert.ok(traced.some((w) => w.id === 'freebuff' && /missing binary/.test(w.reason)));
  assert.strictEqual(by['claude-sonnet'].available, true);
  assert.strictEqual(by['claude-haiku'].available, true);
  const h = await setup(t);
  h.runner.coolingUntil = (id) => (id === 'claude-sonnet' ? until : 0);
  by = Object.fromEntries((await h.call('list_workers', {})).data.map((w) => [w.id, w]));
  assert.strictEqual(by['claude-sonnet'].available, false);
  assert.strictEqual(by['claude-sonnet'].coolingUntil, new Date(until).toISOString());
  assert.match(by['claude-sonnet'].reason, /cooling down until/);
  const q = await setup(t, { getQuota: () => ({ codex: { leftPct: 0 } }) });
  by = Object.fromEntries((await q.call('list_workers', {})).data.map((w) => [w.id, w]));
  assert.strictEqual(by.codex.available, false);
  assert.match(by.codex.reason, /quota exhausted/);
});

test('Freebuff shell is dropped when the task names no allowed command, kept when it does', async (t) => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
  fs.mkdirSync(path.join(proj, '.cortex'));
  fs.writeFileSync(path.join(proj, '.cortex', 'allowed-commands.json'), JSON.stringify(['Tools/Validation/validate_project_docs.cmd']));
  const { runner, call } = await setup(t, { getProjectPath: () => proj });
  const doc = await call('delegate', { worker: 'freebuff', task: 'Append a paragraph to Docs/CHANGELOG.md', mode: 'edit', powers: ['shell'] });
  assert.match(doc.data.note, /shell was dropped/);
  const val = await call('delegate', { worker: 'freebuff', task: 'Edit the doc, then run Tools\\Validation\\validate_project_docs.cmd', mode: 'edit', powers: ['shell'], files: ['Docs/'] });
  assert.strictEqual(val.data.note, undefined);
  assert.deepStrictEqual(runner.started.map((j) => (j.powers || []).includes('shell')), [false, true]);
});

test('a paused notify listing choices is refused until they are decision cards', async (t) => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));
  const { createDecisionStore } = require('../decisions');
  const decisions = createDecisionStore({ getProjectPath: () => proj });
  const sent = [];
  const { call } = await setup(t, { decisions, notify: async (n) => { sent.push(n); } });
  const prose = 'All open steps need you: decision 7 (A88 reload), VFX and material routes, raising the LFS budget, or reopening the editor with MCP for the D-22 and MaxReachFactor PIE checks.';
  const refused = await call('notify', { kind: 'paused', message: prose });
  assert.ok(refused.isError);
  assert.match(refused.content[0].text, /ask_decision/);
  assert.strictEqual(sent.length, 0);
  assert.ok((await call('notify', { kind: 'paused', message: 'Nothing left to start until the editor is open.' })).data);
  await call('ask_decision', { question: 'A88 reload route?', options: [{ label: 'Hold' }, { label: 'Change' }], recommended: 1 });
  assert.ok((await call('notify', { kind: 'paused', message: prose })).data, 'allowed once a card is open');
  const blocker = await call('ask_decision', { question: 'Raise the GitHub LFS budget', kind: 'blocker', options: [{ label: 'Done, continue' }] });
  assert.strictEqual(blocker.data.id, 'D-2');
});

test('ask_decision and withdraw_decision accept the D-n ids they create', async (t) => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));
  const { createDecisionStore } = require('../decisions');
  const decisions = createDecisionStore({ getProjectPath: () => proj });
  const { call } = await setup(t, { decisions });
  const asked = await call('ask_decision', { question: 'Commit the harness fixes?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 1 });
  assert.strictEqual(asked.data.id, 'D-1');
  const gone = await call('withdraw_decision', { id: 'D-1', reason: 'not needed' });
  assert.strictEqual(gone.data.state, 'withdrawn');
});

test('ask_decision hands the decision to notify, so the phone push can carry option buttons', async (t) => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));
  const { createDecisionStore } = require('../decisions');
  const sent = [];
  const { call } = await setup(t, { decisions: createDecisionStore({ getProjectPath: () => proj }), notify: async (n) => { sent.push(n); } });
  await call('ask_decision', { question: 'Commit locally?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 1 });
  assert.strictEqual(sent[0].decision.id, 'D-1');
  assert.deepStrictEqual(sent[0].decision.options.map((o) => o.label), ['Yes', 'No']);
});

test('editor tools: status always works; open and close are refused while editor control is off', async (t) => {
  let on = false; const opened = [];
  const editor = { enabled: () => on, status: async (kind) => ({ kind, state: 'closed' }), open: async (kind) => { opened.push(kind); return { ok: true }; }, close: async () => ({ ok: true }) };
  const { call } = await setup(t, { editor });
  assert.strictEqual((await call('editor_status', { kind: 'unreal' })).data.state, 'closed');
  const off = await call('editor_open', { kind: 'unreal' });
  assert.ok(off.isError);
  assert.match(off.content[0].text, /Settings, Editors/);
  on = true;
  assert.strictEqual((await call('editor_open', { kind: 'blender' })).data.ok, true);
  assert.deepStrictEqual(opened, ['blender']);
});

test('editor_open with control off raises one app card that can turn it on, and opens nothing', async (t) => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));
  const { createDecisionStore } = require('../decisions');
  const decisions = createDecisionStore({ getProjectPath: () => proj });
  const opened = []; const sent = [];
  const editor = { enabled: () => false, status: async () => ({}), open: async (k) => { opened.push(k); return { ok: true }; }, close: async () => ({ ok: true }) };
  const { call } = await setup(t, { editor, decisions, notify: async (n) => { sent.push(n); } });
  const a = await call('editor_open', { kind: 'unreal' });
  const b = await call('editor_open', { kind: 'unreal' });
  assert.strictEqual(a.data.asked, 'D-1');
  assert.strictEqual(b.data.asked, 'D-1', 'asking again reuses the open card');
  const d = decisions.list().open[0];
  assert.deepStrictEqual(d.app, { handler: 'editor-enable', kind: 'unreal', file: null });
  assert.strictEqual(d.options[0].label, 'Turn on and open it now');
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].kind, 'paused');
  assert.deepStrictEqual(opened, []);
});

test('run_command starts an allow-listed command as an app job and refuses anything else', async (t) => {
  const { createCommandAdapter } = require('../command-runner');
  const commands = createCommandAdapter({ loadAllowed: () => ['Tools/Validation/package_client.cmd'] });
  const { call, runner } = await setup(t, { commands, getProjectPath: () => 'E:/Game' });
  const ok = await call('run_command', { command: 'TOOLS/Validation/Package_Client.cmd', reason: 'package the client' });
  assert.strictEqual(ok.data.command, 'Tools/Validation/package_client.cmd');
  assert.deepStrictEqual([runner.started[0].worker, runner.started[0].task, runner.started[0].mode], ['app-shell', 'Tools/Validation/package_client.cmd', 'read']);
  const no = await call('run_command', { command: 'del /s /q E:/Game' });
  assert.ok(no.isError);
  assert.match(no.content[0].text, /not on the allow-list/);
  assert.strictEqual(runner.started.length, 1);
});

// 3.1.6 token trim: run_command takes per-run env, checked before anything starts.
test('run_command passes a valid env to the job and a refused env starts nothing', async (t) => {
  const { createCommandAdapter } = require('../command-runner');
  const commands = createCommandAdapter({ loadAllowed: () => ['Tools/play.cmd'] });
  const { call, runner } = await setup(t, { commands, getProjectPath: () => 'E:/Game' });
  const ok = await call('run_command', { command: 'Tools/play.cmd', env: { PLAYTEST_SECONDS: '120' } });
  assert.ok(!ok.isError);
  assert.deepStrictEqual(runner.started[0].env, { PLAYTEST_SECONDS: '120' });
  for (const env of [{ PATH: 'C:/x' }, { GROQ_API_KEY: 'k' }, { PLAYTEST_SECONDS: '1\nrm' }]) {
    const no = await call('run_command', { command: 'Tools/play.cmd', env });
    assert.ok(no.isError);
    assert.match(no.content[0].text, /run_command env: /);
  }
  assert.strictEqual(runner.started.length, 1);
});

// 3.1.6 token trim: list_workers is short by default; detail true gives today's full rows.
test('list_workers is short by default and full with detail', async (t) => {
  const { call } = await setup(t);
  const short = Object.fromEntries((await call('list_workers', {})).data.map((w) => [w.id, w]));
  for (const w of Object.values(short)) {
    for (const k of ['modelGuide', 'powers', 'connectors', 'strengths', 'modelNotes', 'allowedCommands']) assert.strictEqual(w[k], undefined, `${w.id}.${k}`);
    assert.strictEqual(typeof w.available, 'boolean');
    assert.strictEqual(typeof w.editCapable, 'boolean');
    assert.ok(Number.isInteger(w.recentJobs));
  }
  assert.strictEqual(short.freebuff.defaultModel, 'DeepSeek V4.1 Flash');
  assert.ok(short.freebuff.models.includes('MiMo 2.6 Pro'));
  assert.strictEqual(short.freebuff.editorBusy, false);
  assert.strictEqual(short['claude-sonnet'].editorBusy, undefined);
  const full = Object.fromEntries((await call('list_workers', { detail: true })).data.map((w) => [w.id, w]));
  assert.ok(Array.isArray(full.freebuff.modelGuide));
  assert.ok(Array.isArray(full.freebuff.powers));
  assert.ok(Array.isArray(full.freebuff.connectors));
});

test('a cooling, degraded or quota-heavy worker stays visible in the short form', async (t) => {
  const until = Date.now() + 60000;
  const { call, runner } = await setup(t, { getQuota: () => ({ copilot: { unit: '%', usedPct: 87.4, leftPct: 12.6 }, freebuff: { unit: 'h', leftHours: 2.5 } }) });
  runner.coolingUntil = (id) => (id === 'claude-sonnet' ? until : 0);
  runner.workerHealth = (id) => (id === 'groq' ? { degraded: true, reason: 'no output', count: 3 } : null);
  const by = Object.fromEntries((await call('list_workers', {})).data.map((w) => [w.id, w]));
  assert.strictEqual(by['claude-sonnet'].coolingUntil, new Date(until).toISOString());
  assert.strictEqual(by['claude-sonnet'].available, false);
  assert.match(by['claude-sonnet'].reason, /cooling down until/);
  assert.strictEqual(by.groq.degraded, true);
  assert.strictEqual(by.copilot.quotaPct, 87);
  assert.strictEqual(by.freebuff.hoursLeft, 2.5);
});

// 29 Nov: list_workers shows each worker's recent jobs and flags idle available workers while Freebuff dominates.
test('workerLoad counts the last 7 days and markUnderused flags idle available workers', () => {
  const { workerLoad, markUnderused } = require('../cortex-mcp');
  const now = Date.UTC(2026, 10, 29);
  const day = 24 * 3600 * 1000;
  const jobs = [
    ...Array.from({ length: 5 }, (_, i) => ({ worker: 'freebuff', startedAt: now - i * day })),
    { worker: 'copilot', startedAt: now - day },
    { worker: 'groq', startedAt: now - 9 * day },
  ];
  const load = workerLoad(jobs, now);
  assert.deepStrictEqual(load, { freebuff: 5, copilot: 1 });
  const rows = [
    { id: 'freebuff', available: true }, { id: 'copilot', available: true },
    { id: 'groq', available: true }, { id: 'zai', available: false },
  ];
  const by = Object.fromEntries(markUnderused(rows, load).map((r) => [r.id, r]));
  assert.strictEqual(by.groq.underused, true);
  assert.strictEqual(by.copilot.underused, undefined);
  assert.strictEqual(by.zai.underused, undefined);
  assert.strictEqual(by.freebuff.underused, undefined);
  // A balanced week flags nothing.
  assert.ok(markUnderused(rows, { freebuff: 2, copilot: 4 }).every((r) => !r.underused));
});

// 30 Nov: list_workers shows antigravity's models and delegate accepts one of them.
test('antigravity models are listed and validated', async (t) => {
  const { call, runner } = await setup(t);
  const list = (await call('list_workers', {})).data;
  const ag = list.find((w) => w.id === 'antigravity');
  assert.ok(ag.models.includes('gemini-4-hydrogen-high'));
  assert.strictEqual(ag.defaultModel, 'gemini-3.8-flash-low');
  await call('delegate', { worker: 'antigravity', mode: 'read', task: 'research the cache', model: 'gemini-4-hydrogen-high', reason: 'hard research' });
  assert.strictEqual(runner.started.at(-1).model, 'gemini-4-hydrogen-high');
  const bad = await call('delegate', { worker: 'antigravity', mode: 'read', task: 'x', model: 'gemini-9', reason: 'r' });
  assert.match(JSON.stringify(bad), /unknown antigravity model/);
});

test('an error after start is logged, not lost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-'));
  const lines = [];
  const srv = await startCortexMcp({ runner: fakeRunner(), workers: WORKERS, configPath: path.join(dir, 'c.json'), log: (l) => lines.push(l) });
  srv._server().emit('error', new Error('boom'));
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /boom/);
  await srv.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 3.1.6: free tiers that may train on prompts are marked so Cortex keeps private data off them.
test('list_workers marks gemini, mistral and freellmapi with trains', async (t) => {
  const api = ['gemini', 'openrouter', 'mistral', 'freellmapi', 'zai'].map((id) => ({ id, label: id, launch: { command: id, args: [] }, enabled: true }));
  const { call } = await setup(t, { workers: [...WORKERS, ...api] });
  const by = Object.fromEntries((await call('list_workers', {})).data.map((w) => [w.id, w]));
  for (const id of ['gemini', 'mistral', 'freellmapi']) assert.strictEqual(by[id].trains, true, id);
  for (const id of ['openrouter', 'zai', 'codex']) assert.strictEqual(by[id].trains, undefined, id);
});

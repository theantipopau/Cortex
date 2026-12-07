'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createAttentionStore } = require('../attention-store');
const {
  createWallStateBridge,
  projectWorker,
  projectJob,
  projectSnapshot,
  projectTelemetry,
  projectTasks,
} = require('../wall-state');

const SECRET = 'sk-live-SECRET-1234567890abcdef';
const NOW = 1_750_000_000_000;

const worker = () => ({
  id: 'claude', label: 'Claude', enabled: true, model: 'Opus 5.5', strengths: ['planning'],
  reason: `api_key=${SECRET}`, launch: { command: 'claude', args: ['--token', SECRET], env: { OPENAI_API_KEY: SECRET } },
  apiKey: SECRET,
});
const caps = () => ({
  supportsUnreal: true, unrealConnected: true, supportsBlender: false, blenderConnected: null,
  connectors: [{ name: 'Unreal', power: 'unreal', status: 'ready', reason: `api_key=${SECRET}` }],
});
const job = (overrides = {}) => ({
  id: 'j1', worker: 'claude', task: 'Refactor the parser', mode: 'edit', state: 'running',
  startedAt: NOW - 60_000, model: 'Opus 5.5', reason: 'Best fit for a scoped refactor',
  powers: ['unreal'], files: ['src/parser.ts'], lastLine: `terminal ${SECRET}`, result: `result ${SECRET}`,
  diagnostics: { error: SECRET, taskSubmittedAt: NOW }, outputTail: SECRET,
  usage: { inputTokens: 12, outputTokens: 7, premiumRequests: 1, totalNanoAiu: 4 },
  unrestricted: true, ...overrides,
});
const snapshots = () => [{
  source: 'claude-usage', health: 'ok', at: NOW,
  data: {
    windows: [{ label: 'Week', percentUsed: 42, resetsAt: '2026-11-09T00:00:00.000Z', account: SECRET }],
    keyOk: true, reason: `Bearer ${SECRET}`, token: SECRET,
  },
}];
const telemetry = () => ({
  at: NOW, intervalMs: 5000,
  system: {
    cpu: { value: 14, reason: null },
    memory: { usedBytes: 4_000, totalBytes: 8_000, reason: null },
    disk: { freeBytes: 100, totalBytes: 200, drive: 'F:', reason: null },
  },
  cortex: {
    mainCpu: { value: 1, reason: null }, rendererCpu: { value: 2, reason: null },
    treeRam: { value: 3, reason: null }, rendererRam: { value: 4, reason: null },
    childProcesses: { value: 5, reason: null }, uptimeSec: { value: 6, reason: null },
    processPath: SECRET,
  },
  gpu: {
    adapter: 'GPU', vendor: 'Vendor', driver: '1.2', hardwareAcceleration: true,
    hardwareAccelerationReason: null, utilization: { value: 22, reason: null },
    dedicatedUsed: { value: 1000, reason: null }, dedicatedTotal: { value: 4000, reason: null },
    sharedUsed: { value: 50, reason: null }, health: 'live', reason: null, token: SECRET,
  },
  history: {
    intervalMs: 5000, maxSamples: 360,
    at: [NOW - 5000, NOW], cpu: [10, 14], ram: [50, 50], gpu: [20, 22], vram: [25, 25],
    diskFreePct: [50, 50], secret: SECRET,
  },
  env: { TOKEN: SECRET },
});

function harness() {
  let jobs = [job()];
  let currentSnapshots = snapshots();
  let run = { goal: 'Ship the wall', startedAt: NOW - 60_000, deadline: NOW + 60_000, remainingMs: 60_000 };
  const sent = [];
  const attention = createAttentionStore({ now: () => NOW });
  attention.sync([{
    id: 'a1', fingerprint: 'f1', kind: 'usage', severity: 'action', category: 'usage',
    title: `Claude needs attention (${SECRET})`, detail: `Authorization: Bearer ${SECRET}`,
    sourceId: 'claude', detectedAt: NOW,
  }]);
  let telemetryReads = 0;
  let telemetrySamples = 0;
  const bridge = createWallStateBridge({
    getSession: () => ({
      project: { id: 'p1', name: 'Cortex', path: 'F:/secret/project' },
      panes: [{ paneId: 'cortex', workerId: 'cortex', label: 'Cortex', kind: 'advisor', state: 'running', secret: SECRET }],
    }),
    getEngine: () => ({ engine: 'claude', auto: true, suggest: null, startup: 'ready', resting: false, jobs: 1, wakeQueued: 0 }),
    getWorkers: () => [projectWorker(worker(), { caps: caps(), powers: ['unreal'], authFailed: false })],
    getJobs: () => jobs,
    getDelegates: () => [{
      id: 'd1', at: NOW, worker: 'claude', mode: 'read', accepted: true, jobId: 'j1',
      requestedPowers: ['unreal'], grantedPowers: ['unreal'], files: [], reason: 'read only',
      rejectionReason: null, taskLength: 10, secret: SECRET,
    }],
    getSnapshots: () => currentSnapshots,
    getTasks: () => ({
      summary: { ready: 0, running: 1, blocked: 0, awaiting_review: 0, completed: 0, total: 1 },
      tasks: [{ id: 'tsk_a', title: 'Ship the wall', status: 'running', worker: 'claude', reason: 'claude is running', nextAction: 'Wait', linkedJobCount: 1 }],
    }),
    getTelemetry: () => { telemetryReads += 1; return telemetry(); },
    getAttention: () => attention.wallSnapshot(),
    getRun: () => run,
    send: (payload) => sent.push(payload),
    now: () => NOW,
    schedule: (fn) => { fn(); return null; },
  });
  return {
    bridge, sent, attention,
    setJobs(next) { jobs = next; },
    setSnapshots(next) { currentSnapshots = next; },
    setRun(next) { run = next; },
    get telemetryReads() { return telemetryReads; },
    get telemetrySamples() { return telemetrySamples; },
  };
}

test('projects explicit worker fields and strips launch env and credentials', () => {
  const view = projectWorker(worker(), { caps: caps(), powers: ['unreal'] });
  const json = JSON.stringify(view);
  assert.equal(json.includes(SECRET), false);
  assert.equal(json.includes('launch'), false);
  assert.equal(json.includes('OPENAI_API_KEY'), false);
  assert.equal(json.includes('args'), false);
  assert.deepStrictEqual(view.powers, ['unreal']);
  assert.equal(view.connectors[0].name, 'Unreal');
});

test('projects jobs without terminal output, results, diagnostics or environment', () => {
  const view = projectJob(job());
  const json = JSON.stringify(view);
  assert.equal(json.includes(SECRET), false);
  assert.equal(json.includes('terminal'), false);
  assert.equal(json.includes('result'), false);
  assert.equal(json.includes('diagnostics'), false);
  assert.equal(view.lastLine, '');
  assert.deepStrictEqual(view.files, ['src/parser.ts']);
  assert.equal(view.usage.inputTokens, 12);
});

test('snapshots and telemetry use narrow whitelists', () => {
  const snap = projectSnapshot(snapshots()[0]);
  const tel = projectTelemetry(telemetry());
  assert.equal(JSON.stringify(snap).includes(SECRET), false);
  assert.equal(JSON.stringify(tel).includes(SECRET), false);
  assert.equal('account' in snap.data.windows[0], false);
  assert.equal('token' in snap.data, false);
  assert.equal('env' in tel, false);
  assert.strictEqual(tel.history.cpu.length, 2);
});

test('bridge hydrates and sends increasing revisions from one source set', () => {
  const h = harness();
  const hydration = h.bridge.hydrate();
  assert.strictEqual(hydration.revision, 0);
  const attached = h.bridge.attach();
  assert.strictEqual(attached.revision, 1);
  assert.strictEqual(h.sent.length, 1);
  h.bridge.note('jobs:update');
  assert.strictEqual(h.sent.length, 2);
  assert.strictEqual(h.sent[1].revision, 2);
  assert.strictEqual(h.sent[1].revisions.attention, 1);
  assert.strictEqual(h.sent[1].attention.counts.active, 1);
  assert.strictEqual(h.sent[1].tasks.readOnly, true);
  assert.strictEqual(h.sent[1].tasks.current.title, 'Ship the wall');
  assert.strictEqual(JSON.stringify(h.sent[1]).includes(SECRET), false);
  assert.strictEqual(h.telemetrySamples, 0, 'the bridge reads its snapshot and never samples');
  assert.ok(h.telemetryReads > 0);
});

test('desktop attention acknowledgement is reflected in the next wall revision', () => {
  const h = harness();
  h.bridge.attach();
  const before = h.sent.at(-1);
  assert.strictEqual(before.attention.counts.active, 1);
  assert.strictEqual(before.revisions.attention, 1);
  h.attention.acknowledge({ id: 'a1', fingerprint: 'f1' });
  h.bridge.note('attention:update');
  const after = h.sent.at(-1);
  assert.strictEqual(after.attention.counts.active, 0);
  assert.strictEqual(after.revisions.attention, 2);
  assert.ok(after.revision > before.revision);
});

test('projects read-only task counts and strips prompts, evidence and job ids', () => {
  const view = projectTasks({
    summary: { ready: 1, running: 1, blocked: 1, awaiting_review: 1, completed: 2, total: 6 },
    tasks: [
      { id: 'tsk_a', title: 'Ship the board', status: 'running', worker: 'codex', reason: 'codex is running', nextAction: 'Wait', linkedJobCount: 2, description: SECRET, acceptanceCriteria: [SECRET], linkedJobIds: ['j1'], review: { note: SECRET } },
      { id: 'tsk_b', title: 'Blocked step', status: 'blocked', reason: 'Waiting on Ship the board', nextAction: 'Finish', linkedJobCount: 0 },
      { id: 'tsk_c', title: 'Archived step', status: 'completed', archived: true },
    ],
  });
  assert.strictEqual(view.readOnly, true);
  assert.deepStrictEqual(view.counts, { ready: 1, running: 1, blocked: 1, awaiting_review: 1, completed: 2, total: 6 });
  assert.strictEqual(view.current.title, 'Ship the board');
  assert.strictEqual(view.blocked[0].reason, 'Waiting on Ship the board');
  assert.strictEqual(view.tasks.length, 2);
  const json = JSON.stringify(view);
  assert.equal(json.includes(SECRET), false);
  assert.equal(json.includes('j1'), false);
  assert.equal(json.includes('acceptanceCriteria'), false);
});

test('plan and worker refreshes publish without creating a second collector', () => {
  const h = harness();
  h.bridge.attach();
  const before = h.bridge.revision;
  h.bridge.setPlan('# Plan\n- [x] done\n- [ ] next');
  h.bridge.setWorkers([projectWorker(worker(), { caps: caps() })]);
  assert.strictEqual(h.bridge.revision, before + 2);
  assert.match(h.sent.at(-1).plan, /next/);
  assert.strictEqual(h.telemetrySamples, 0);
});

test('non-source channels do not churn the wall revision', () => {
  const h = harness();
  h.bridge.attach();
  const before = h.bridge.revision;
  h.bridge.note('wall:status');
  h.bridge.note('win:state');
  h.bridge.note('update:state');
  assert.strictEqual(h.bridge.revision, before);
});

test('nested attention text is redacted as well as projected', () => {
  const store = createAttentionStore({ now: () => NOW });
  store.sync([{
    id: 'a1', fingerprint: 'f1', kind: 'provider', severity: 'action', category: 'provider',
    title: `Key ${SECRET} rejected`, detail: `Authorization: Bearer ${SECRET}`, sourceId: 'x', detectedAt: NOW,
  }]);
  const state = require('../wall-state').projectAttention(store.wallSnapshot());
  assert.equal(JSON.stringify(state).includes(SECRET), false);
});

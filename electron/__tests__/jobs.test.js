'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createJobRunner, emptyTurnReason } = require('../jobs');

const tick = () => new Promise((r) => setImmediate(r));

function fakeClock() {
  const c = { t: 1000, timers: [], seq: 0 };
  c.now = () => c.t;
  c.setTimeout = (fn, ms) => { const id = ++c.seq; c.timers.push({ id, at: c.t + ms, fn }); return id; };
  c.clearTimeout = (id) => { c.timers = c.timers.filter((x) => x.id !== id); };
  c.advance = (ms) => {
    c.t += ms;
    for (const x of c.timers.filter((y) => y.at <= c.t)) { c.clearTimeout(x.id); x.fn(); }
  };
  return c;
}

// adapter whose runs are controlled by the test
function fakeAdapter() {
  const runs = [];
  return {
    runs,
    run(opts) {
      const r = { opts };
      r.promise = new Promise((res, rej) => { r.resolve = res; r.reject = rej; });
      opts.signal.addEventListener('abort', () => r.reject(new Error('aborted')));
      runs.push(r);
      return r.promise;
    },
  };
}

function mk(extra = {}) {
  const clock = fakeClock();
  const a = fakeAdapter();
  const runner = createJobRunner({
    adapters: { w: a, freebuff: a, boom: { run: async () => { throw new Error('kaput'); } } },
    getProjectPath: () => 'C:\\p',
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    gitBaseline: async () => [],
    ...extra,
  });
  return { runner, a, clock };
}

test('start without a loaded project throws', () => {
  const { runner } = mk({ getProjectPath: () => null });
  assert.throws(() => runner.start({ worker: 'w', task: 't', mode: 'read' }), /no project loaded/);
});

test('unknown worker throws', () => {
  const { runner } = mk();
  assert.throws(() => runner.start({ worker: 'nope', task: 't', mode: 'read' }), /unknown worker/);
});

test('a read job runs immediately and ends done with result; adapter gets cwd and signal', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  assert.strictEqual(j.state, 'running');
  assert.strictEqual(a.runs[0].opts.cwd, 'C:\\p');
  assert.ok(a.runs[0].opts.signal instanceof AbortSignal);
  a.runs[0].resolve({ result: 'ok', unrestricted: true });
  await tick();
  assert.strictEqual(runner.get(j.id).state, 'done');
  assert.strictEqual(j.result, 'ok');
  assert.strictEqual(j.unrestricted, true);
  assert.ok(j.endedAt);
});

test('two edit jobs: second queued until the first ends', async () => {
  const { runner, a } = mk();
  const j1 = runner.start({ worker: 'w', task: '1', mode: 'edit' });
  const j2 = runner.start({ worker: 'w', task: '2', mode: 'edit' });
  await tick();
  assert.strictEqual(j1.state, 'running');
  assert.strictEqual(j2.state, 'queued');
  a.runs[0].resolve({ result: 'x' });
  await tick(); await tick();
  assert.strictEqual(j2.state, 'running');
});

test('four read jobs: fourth waits', async () => {
  const { runner } = mk();
  const js = [1, 2, 3, 4].map((n) => runner.start({ worker: 'w', task: String(n), mode: 'read' }));
  await tick();
  assert.deepStrictEqual(js.map((j) => j.state), ['running', 'running', 'running', 'queued']);
});

test('adapter throwing ends job as error; others continue', async () => {
  const { runner, a } = mk();
  const ok = runner.start({ worker: 'w', task: 'a', mode: 'read' });
  const bad = runner.start({ worker: 'boom', task: 'b', mode: 'read' });
  await tick(); await tick();
  assert.strictEqual(bad.state, 'error');
  assert.strictEqual(bad.error, 'kaput');
  assert.strictEqual(ok.state, 'running');
  a.runs[0].resolve({ result: 'fine' });
  await tick();
  assert.strictEqual(ok.state, 'done');
});

test('timeout aborts the adapter and marks timeout', async () => {
  const { runner, a, clock } = mk({ timeoutMs: 5000 });
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  clock.advance(5000);
  assert.strictEqual(a.runs[0].opts.signal.aborted, true);
  await tick(); await tick();
  assert.strictEqual(j.state, 'timeout');
  assert.strictEqual(j.state, 'timeout');
});

test('cancel and cancelAll abort running jobs and mark cancelled', async () => {
  const { runner, a } = mk();
  const j1 = runner.start({ worker: 'w', task: '1', mode: 'read' });
  const j2 = runner.start({ worker: 'w', task: '2', mode: 'read' });
  const j3 = runner.start({ worker: 'w', task: '3', mode: 'edit' });
  const j4 = runner.start({ worker: 'w', task: '4', mode: 'edit' });
  await tick();
  runner.cancel(j1.id);
  assert.strictEqual(a.runs[0].opts.signal.aborted, true);
  await tick(); await tick();
  assert.strictEqual(j1.state, 'cancelled');
  runner.cancelAll();
  await tick(); await tick();
  assert.deepStrictEqual([j2, j3, j4].map((j) => j.state), ['cancelled', 'cancelled', 'cancelled']);
  assert.strictEqual(a.runs.length, 3); // queued j4 never started
});

test('output caps at 1 MiB; lastLine is latest non-empty line', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[0].opts.onLine('first');
  a.runs[0].opts.onLine('x'.repeat(600000));
  a.runs[0].opts.onLine('x'.repeat(600000));
  a.runs[0].opts.onLine('last one');
  a.runs[0].opts.onLine('   ');
  assert.ok(j.output.length <= 1048576);
  assert.strictEqual(j.lastLine, 'last one');
  assert.ok(j.output.includes('last one'));
});

test('changedFiles lists files changed during the job', async () => {
  let n = 0;
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? ['old.js'] : ['old.js', 'new.js']) });
  const j = runner.start({ worker: 'w', task: 't', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'r' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['new.js']);
});

test('onUpdate fires on state changes, output throttled to 4/s, listener errors isolated', async () => {
  const { runner, a, clock } = mk();
  const seen = [];
  runner.onUpdate(() => { throw new Error('bad'); });
  const off = runner.onUpdate((j) => seen.push(j.state + ':' + j.lastLine));
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  const base = seen.length; // queued, running
  assert.ok(base >= 2);
  const line = a.runs[0].opts.onLine;
  line('a'); line('b'); line('c'); // first emits, others coalesce
  assert.strictEqual(seen.length, base + 1);
  clock.advance(250);
  assert.strictEqual(seen.length, base + 2);
  assert.strictEqual(seen[seen.length - 1], 'running:c');
  off();
  a.runs[0].resolve({ result: 'z' });
  await tick();
  assert.strictEqual(j.state, 'done');
  assert.strictEqual(seen.length, base + 2);
});

test('first onUpdate reporting done already carries changedFiles', async () => {
  let n = 0;
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? [] : ['new.js']) });
  let atDone;
  runner.onUpdate((j) => { if (j.state === 'done' && !atDone) atDone = [...(j.changedFiles || ['MISSING'])]; });
  runner.start({ worker: 'w', task: 't', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'r' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(atDone, ['new.js']);
});

test('gitChanged hanging past 10s gives changedFiles [] and changedFilesError', async () => {
  let n = 0;
  const { runner, a, clock } = mk({ gitBaseline: () => (n++ === 0 ? Promise.resolve([]) : new Promise(() => {})) });
  const j = runner.start({ worker: 'w', task: 't', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'r' });
  await tick(); await tick();
  assert.strictEqual(j.state, 'running');
  clock.advance(10000);
  await tick();
  assert.strictEqual(j.state, 'done');
  assert.deepStrictEqual(j.changedFiles, []);
  assert.strictEqual(j.changedFilesError, true);
});

test('porcelain -uall reports every untracked file and keeps the three path sets', () => {
  const { parseGitStatus } = require('../jobs');
  const parsed = parseGitStatus(' M src/a.js\0?? Assets/new.png\0?? Assets/old.png\0A  staged.js\0R  new.js\0old.js\0');
  assert.deepStrictEqual(parsed.untracked.sort(), ['Assets/new.png', 'Assets/old.png']);
  assert.deepStrictEqual(parsed.tracked.sort(), ['new.js', 'src/a.js', 'staged.js']);
  assert.deepStrictEqual(parsed.staged.sort(), ['new.js', 'staged.js']);
  assert.ok(parsed.all.includes('Assets/old.png') && parsed.all.includes('new.js'));
  assert.deepStrictEqual(parseGitStatus(''), { tracked: [], untracked: [], staged: [], all: [], renamed: [] });
});

test('app task state files are never attributed to a job', () => {
  const { parseGitStatus } = require('../jobs');
  const parsed = parseGitStatus('?? .cortex/tasks.json\0?? .cortex/task-journal.json\0?? .cortex/plan.md\0 M .cortex/tasks.json\0');
  assert.deepStrictEqual(parsed.untracked, ['.cortex/plan.md']);
  assert.deepStrictEqual(parsed.tracked, []);
  assert.deepStrictEqual(parsed.all, ['.cortex/plan.md']);
  const renamed = parseGitStatus('R  .cortex/tasks.json\0old-tasks.json\0');
  assert.deepStrictEqual(renamed.all, []);
  assert.deepStrictEqual(renamed.renamed, []);
});

test('a pre-existing untracked folder is never attributed to the job', async () => {
  const tree = { tracked: [], untracked: ['Assets/old.png', 'Microsoft/cache.bin'], staged: [], all: ['Assets/old.png', 'Microsoft/cache.bin'] };
  const { runner, a } = mk({ gitBaseline: async () => tree });
  const j = runner.start({ worker: 'w', task: 'read only', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'read the README' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, []);
  assert.strictEqual(j.policyViolation, undefined);
});

test('a file created during the job is attributed', async () => {
  let n = 0;
  const before = { tracked: [], untracked: ['Assets/old.png'], staged: [], all: ['Assets/old.png'] };
  const after = { tracked: [], untracked: ['Assets/old.png', 'Assets/new.png'], staged: [], all: ['Assets/old.png', 'Assets/new.png'] };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'make a file', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'added the file' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['Assets/new.png']);
});

test('a pre-existing modified tracked file is not attributed when the job leaves it alone', async () => {
  const tree = { tracked: ['src/app.js'], untracked: [], staged: ['src/app.js'], all: ['src/app.js'] };
  const { runner, a } = mk({ gitBaseline: async () => tree });
  const j = runner.start({ worker: 'w', task: 'look only', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'nothing to change' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, []);
  assert.strictEqual(j.policyViolation, undefined);
});

test('a read job that introduces a file is a read_job_modified_files policy violation with the exact delta', async () => {
  let n = 0;
  const before = { tracked: [], untracked: ['Microsoft/cache.bin'], staged: [], all: ['Microsoft/cache.bin'] };
  const after = { tracked: [], untracked: ['Microsoft/cache.bin', 'README.md'], staged: [], all: ['Microsoft/cache.bin', 'README.md'] };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'read README.md', mode: 'read' });
  await tick();
  a.runs[0].resolve({ result: 'read it' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['README.md']);
  assert.deepStrictEqual(j.policyViolation, { code: 'read_job_modified_files', files: ['README.md'], confidence: 'attributable' });
});

test('an edit job changedFiles contains only its own delta', async () => {
  let n = 0;
  const before = { tracked: ['src/app.js'], untracked: ['Assets/old.png'], staged: [], all: ['Assets/old.png', 'src/app.js'] };
  const after = { tracked: ['src/app.js', 'src/feature.ts'], untracked: ['Assets/old.png'], staged: [], all: ['Assets/old.png', 'src/app.js', 'src/feature.ts'] };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'add feature', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'added src/feature.ts' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['src/feature.ts']);
  assert.strictEqual(j.policyViolation, undefined);
});

test('a tracked file dirty before the job and modified again is observed', async () => {
  let n = 0;
  const before = { tracked: ['src/app.js'], untracked: [], staged: ['src/app.js'], all: ['src/app.js'], fingerprints: { 'src/app.js': { worktree: 'aaa', index: 'idx1' } } };
  const after = { tracked: ['src/app.js'], untracked: [], staged: ['src/app.js'], all: ['src/app.js'], fingerprints: { 'src/app.js': { worktree: 'bbb', index: 'idx1' } } };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'touch it', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'edited' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['src/app.js']);
  assert.deepStrictEqual(j.changeAttribution.modified, ['src/app.js']);
  assert.strictEqual(j.changeAttribution.confidence, 'attributable');
});

test('an existing untracked file modified during the job is observed', async () => {
  let n = 0;
  const before = { tracked: [], untracked: ['Assets/old.png'], staged: [], all: ['Assets/old.png'], fingerprints: { 'Assets/old.png': { worktree: 'aaa' } } };
  const after = { tracked: [], untracked: ['Assets/old.png'], staged: [], all: ['Assets/old.png'], fingerprints: { 'Assets/old.png': { worktree: 'bbb' } } };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'edit asset', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'edited' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['Assets/old.png']);
});

test('a staged content change with an unchanged worktree is observed', async () => {
  let n = 0;
  const before = { tracked: ['src/a.js'], untracked: [], staged: ['src/a.js'], all: ['src/a.js'], fingerprints: { 'src/a.js': { worktree: 'same', index: 'index-a' } } };
  const after = { tracked: ['src/a.js'], untracked: [], staged: ['src/a.js'], all: ['src/a.js'], fingerprints: { 'src/a.js': { worktree: 'same', index: 'index-b' } } };
  const { runner, a } = mk({ gitBaseline: async () => (n++ === 0 ? before : after) });
  const j = runner.start({ worker: 'w', task: 'stage', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'staged' });
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(j.changedFiles, ['src/a.js']);
});

test('rename and deletion are observed from the bounded baseline diff', () => {
  const { diffBaselines } = require('../jobs');
  const before = { all: ['old.js', 'gone.js'], fingerprints: { 'old.js': { worktree: 'a' }, 'gone.js': { worktree: 'g' } } };
  const after = { all: ['new.js'], fingerprints: { 'new.js': { worktree: 'a' } }, renamed: [{ from: 'old.js', to: 'new.js', kind: 'rename' }] };
  const delta = diffBaselines(before, after);
  assert.deepStrictEqual(delta.observed, ['gone.js', 'new.js', 'old.js']);
  assert.deepStrictEqual(delta.removed, ['gone.js', 'old.js']);
  assert.deepStrictEqual(delta.added, ['new.js']);
  assert.deepStrictEqual(delta.renamed, [{ from: 'old.js', to: 'new.js', kind: 'rename' }]);
});

test('a read job with a concurrent job reports uncertain attribution, not a policy violation', async () => {
  let n = 0;
  const before = { tracked: [], untracked: ['README.md'], staged: [], all: ['README.md'], fingerprints: { 'README.md': { worktree: 'a' } } };
  const after = { tracked: [], untracked: ['README.md', 'other.js'], staged: [], all: ['README.md', 'other.js'], fingerprints: { 'README.md': { worktree: 'b' }, 'other.js': { worktree: 'c' } } };
  const { runner, a } = mk({ gitBaseline: async () => (n++ < 2 ? before : after) });
  const j1 = runner.start({ worker: 'w', task: 'read', mode: 'read' });
  const j2 = runner.start({ worker: 'w', task: 'also read', mode: 'read' });
  await tick();
  a.runs[0].resolve({ result: 'read' });
  await tick(); await tick(); await tick();
  assert.strictEqual(j1.policyViolation, undefined);
  assert.strictEqual(j1.unexpectedChange.code, 'read_job_unexpected_change');
  assert.strictEqual(j1.unexpectedChange.confidence, 'uncertain');
  assert.deepStrictEqual(j1.unexpectedChange.files, ['README.md', 'other.js']);
  assert.deepStrictEqual(j1.changeAttribution.uncertain, ['README.md', 'other.js']);
  a.runs[1].resolve({ result: 'read' });
  await tick(); await tick();
  assert.strictEqual(j2.state, 'done');
});

// ---- powers ----
test('start validates powers; job records them deduped', async () => {
  const { runner } = mk({ adapters: { 'claude-sonnet': fakeAdapter(), antigravity: fakeAdapter() } });
  assert.throws(() => runner.start({ worker: 'antigravity', task: 't', mode: 'read', powers: ['blender'] }), /antigravity does not support/);
  assert.throws(() => runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['x'] }), /unknown power/);
  const j = runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['shell', 'shell'] });
  assert.deepStrictEqual(j.powers, ['shell']);
});

test('preflight refuses a missing connector before the job exists; prepare failure never starts the model', async () => {
  const { runner } = mk({
    adapters: {
      'claude-sonnet': { run: async () => ({ result: 'never' }), preflight() { throw new Error('connector unavailable: unreal'); } },
      'claude-haiku': { run: async () => ({ result: 'never' }), prepare: async () => { throw new Error('connector unavailable: shell'); } },
    },
  });
  assert.throws(() => runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['unreal'] }), /connector unavailable: unreal/);
  assert.strictEqual(runner.list().length, 0, 'no job is created when preflight fails');
  const j = runner.start({ worker: 'claude-haiku', task: 't', mode: 'read', powers: ['shell'] });
  await tick(); await tick();
  assert.strictEqual(j.state, 'error');
  assert.strictEqual(j.error, 'connector unavailable: shell');
  assert.strictEqual(j.startedAt > 0, true);
});

test('adapter.run receives powers', async () => {
  const sonnet = fakeAdapter();
  const { runner } = mk({ adapters: { 'claude-sonnet': sonnet } });
  runner.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['capture'] });
  await tick();
  assert.deepStrictEqual(sonnet.runs[0].opts.powers, ['capture']);
});

for (const power of ['blender', 'unreal']) {
  test(`two ${power} jobs: second queues until the first ends`, async () => {
    const sonnet = fakeAdapter();
    const { runner } = mk({ adapters: { 'claude-sonnet': sonnet } });
    const j1 = runner.start({ worker: 'claude-sonnet', task: '1', mode: 'read', powers: [power] });
    const j2 = runner.start({ worker: 'claude-sonnet', task: '2', mode: 'read', powers: [power] });
    const j3 = runner.start({ worker: 'claude-sonnet', task: '3', mode: 'read' });
    await tick();
    assert.strictEqual(j1.state, 'running');
    assert.strictEqual(j2.state, 'queued');
    assert.strictEqual(j3.state, 'running'); // unrelated read jobs are not blocked
    sonnet.runs[0].resolve({ result: 'x' });
    await tick(); await tick();
    assert.strictEqual(j2.state, 'running');
  });
}

test('editorBusy is true only while an unreal job runs', async () => {
  const sonnet = fakeAdapter();
  const { runner } = mk({ adapters: { 'claude-sonnet': sonnet } });
  assert.strictEqual(runner.editorBusy(), false);
  runner.start({ worker: 'claude-sonnet', task: 'b', mode: 'read', powers: ['blender'] });
  await tick();
  assert.strictEqual(runner.editorBusy(), false);
  const j = runner.start({ worker: 'claude-sonnet', task: 'u', mode: 'read', powers: ['unreal'] });
  await tick();
  assert.strictEqual(runner.editorBusy(), true);
  sonnet.runs[1].resolve({ result: 'done' });
  await tick(); await tick();
  assert.strictEqual(j.state, 'done');
  assert.strictEqual(runner.editorBusy(), false);
});

test('sandboxed flag from the adapter lands on the job', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'x', sandboxed: true });
  await tick(); await tick();
  assert.strictEqual(j.sandboxed, true);
});

const edit = (runner, files, task = 't') => runner.start({ worker: 'w', task, mode: 'edit', ...(files ? { files } : {}) });

test('scope paths: absolute, .., drive letters and empty lists are rejected', () => {
  const { runner } = mk();
  for (const bad of [['/etc/x'], ['..\\x'], ['a/../b'], ['C:\\x'], ['c:/x'], []]) assert.throws(() => edit(runner, bad), /scope|files/);
});

test('disjoint scoped edit jobs run in parallel (max 2); overlap or unscoped waits', async () => {
  const { runner } = mk();
  const j1 = edit(runner, ['src/a.js']);
  const j2 = edit(runner, ['lib/']);
  const j3 = edit(runner, ['docs/x.md']);
  const j4 = edit(runner, ['src/']);
  await tick();
  assert.deepStrictEqual([j1, j2, j3, j4].map((j) => j.state), ['running', 'running', 'queued', 'queued']);
  const { runner: r2 } = mk();
  const u1 = edit(r2); const s1 = edit(r2, ['a']);
  await tick();
  assert.deepStrictEqual([u1.state, s1.state], ['running', 'queued']);
  const { runner: r3 } = mk();
  const o1 = edit(r3, ['src/a.js']); const o2 = edit(r3, ['src/']); const o3 = edit(r3);
  await tick();
  assert.deepStrictEqual([o1.state, o2.state, o3.state], ['running', 'queued', 'queued']);
});

test('outOfScope lists changes outside the scope but not a sibling job scope', async () => {
  let calls = 0;
  const { runner, a } = mk({ gitBaseline: async () => (calls++ < 2 ? [] : ['src/a.js', 'lib/b.js', 'stray.txt']) });
  const j1 = edit(runner, ['src/a.js']);
  const j2 = edit(runner, ['lib/']);
  await tick(); await tick();
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.deepStrictEqual(j1.outOfScope, ['stray.txt']);
  a.runs[1].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.deepStrictEqual(j2.outOfScope, ['stray.txt']);
});

test('adapter task gets the cortex-result instruction; block is parsed into report and summary', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 'do it', mode: 'read' });
  await tick();
  assert.match(a.runs[0].opts.task, /^do it/);
  assert.match(a.runs[0].opts.task, /cortex-result/);
  assert.strictEqual(j.task, 'do it');
  a.runs[0].resolve({ result: 'text\n```cortex-result\n{"status":"done","summary":"all good","accomplished":["a"]}\n```', usage: { inputTokens: 3, outputTokens: 4, costUsd: 0.5 } });
  await tick();
  assert.strictEqual(j.report.status, 'done');
  assert.deepStrictEqual(j.report.accomplished, ['a']);
  assert.strictEqual(j.summary, 'all good');
  assert.strictEqual(j.usage.inputTokens, 3);
  assert.strictEqual(j.usage.costUsd, 0.5);
  assert.strictEqual(typeof j.usage.durationMs, 'number');
});

test('without a valid block the summary falls back to the text start', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[0].resolve({ result: '```cortex-result\n{nope\n```' });
  await tick();
  assert.strictEqual(j.report, undefined);
  assert.match(j.summary, /nope/);
});

test('retryOf: attempts counted, fourth attempt refused, unknown id refused', () => {
  const { runner } = mk();
  const j1 = runner.start({ worker: 'w', task: 't', mode: 'read' });
  const j2 = runner.start({ worker: 'w', task: 't', mode: 'read', retryOf: j1.id });
  const j3 = runner.start({ worker: 'w', task: 't', mode: 'read', retryOf: j2.id });
  assert.deepStrictEqual([j1.attempt, j2.attempt, j3.attempt], [1, 2, 3]);
  assert.throws(() => runner.start({ worker: 'w', task: 't', mode: 'read', retryOf: j3.id }), /retry limit.*ask the user/);
  assert.throws(() => runner.start({ worker: 'w', task: 't', mode: 'read', retryOf: 'nope' }), /unknown retryOf/);
});

test('a rate-limit error cools the worker for 10 minutes; start then refuses', async () => {
  const { runner, a, clock } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[0].reject(new Error('429 Too Many Requests'));
  await tick();
  assert.strictEqual(j.state, 'error');
  assert.ok(runner.coolingUntil('w') > clock.now());
  assert.throws(() => runner.start({ worker: 'w', task: 't', mode: 'read' }), /cooling down.*another worker/);
  clock.advance(10 * 60 * 1000 + 1);
  assert.strictEqual(runner.coolingUntil('w'), 0);
  assert.doesNotThrow(() => runner.start({ worker: 'w', task: 't', mode: 'read' }));
});

test('a recorded 429 logs its details and uses Retry-After for the cooldown', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-429-'));
  const { runner, a, clock } = mk({ jobLogDir: dir });
  const ended = [];
  runner.onCooldownEnd((worker) => ended.push(worker));
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  const err = new Error('w rate limit (429): cooling down');
  err.rateLimit = { status: 429, retryAfter: '45', retryAfterMs: 45_000, requestId: 'req_abc', body: '{"error":"rate limited","api_key":"[redacted]"}' };
  a.runs[0].reject(err);
  await tick();
  assert.strictEqual(j.state, 'error');
  assert.strictEqual(j.cooldownStart, clock.now());
  assert.strictEqual(j.cooldownUntil, clock.now() + 45_000);
  assert.strictEqual(runner.coolingUntil('w'), clock.now() + 45_000);
  const log = fs.readFileSync(path.join(dir, `${j.id}.log`), 'utf8');
  assert.match(log, /\[rate-limit\] status=429 retry-after=45 request-id=req_abc/);
  assert.match(log, /rate limited/);
  clock.advance(45_000);
  assert.deepStrictEqual(ended, ['w']);
  assert.strictEqual(runner.coolingUntil('w'), 0);
});

test('a quota error that says when it resets cools the worker until then, not for 10 minutes', async () => {
  // 30 Nov, job d1970260: Antigravity said "Resets in 71h44m5s"; a 10-minute cooldown would tell Cortex it was free again.
  const { runner, a, clock } = mk();
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[0].reject(new Error('antigravity ERROR (stderr: AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 71h44m5s."'));
  await tick();
  assert.strictEqual(j.cooldownUntil - j.cooldownStart, ((71 * 60 + 44) * 60 + 5) * 1000);
  assert.strictEqual(runner.coolingUntil('w'), clock.now() + ((71 * 60 + 44) * 60 + 5) * 1000);
});

test('a billing quota cools the worker for 6 hours and ends without waking Cortex', async () => {
  // 1 Dec: Codex "Quota exceeded. Check your plan and billing details." does not come back in 10 minutes.
  const { runner, a, clock } = mk();
  const ended = [];
  runner.onCooldownEnd((worker) => ended.push(worker));
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[0].reject(new Error('Quota exceeded. Check your plan and billing details.'));
  await tick();
  assert.strictEqual(j.cooldownUntil - j.cooldownStart, 6 * 60 * 60 * 1000);
  clock.advance(6 * 60 * 60 * 1000);
  assert.strictEqual(runner.coolingUntil('w'), 0);
  assert.deepStrictEqual(ended, []);
});

test('an ordinary error does not cool the worker', async () => {
  const { runner } = mk();
  runner.start({ worker: 'boom', task: 't', mode: 'read' });
  await tick(); await tick();
  assert.strictEqual(runner.coolingUntil('boom'), 0);
});

test('freebuff jobs: model is recorded and passed to the adapter; max 3 run at once, rest queue', async () => {
  const fb = fakeAdapter();
  const { runner } = mk({ adapters: { freebuff: fb } });
  const js = [1, 2, 3, 4].map((i) => runner.start({ worker: 'freebuff', task: `t${i}`, mode: 'read', ...(i === 1 ? { model: 'MiMo 2.6 Pro' } : {}) }));
  await tick();
  assert.deepStrictEqual(js.map((j) => j.state), ['running', 'running', 'running', 'queued']);
  assert.strictEqual(js[0].model, 'MiMo 2.6 Pro');
  assert.strictEqual(js[1].model, undefined);
  assert.strictEqual(fb.runs[0].opts.model, 'MiMo 2.6 Pro');
  fb.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.strictEqual(js[3].state, 'running');
});

test('restore seeds history and turns a live persisted job into an explicit restart error', () => {
  const { runner } = mk();
  const done = runner.restore([{ id: 'old1', worker: 'w', task: 'old', mode: 'read', state: 'done', startedAt: 1, endedAt: 2, summary: 'ok' }]);
  const live = runner.restore([{ id: 'old2', worker: 'w', task: 'live', mode: 'edit', state: 'running', startedAt: 3 }]);
  assert.strictEqual(done[0].state, 'done');
  assert.strictEqual(live[0].state, 'error');
  assert.match(live[0].error, /restart/);
  assert.strictEqual(runner.list().length, 2);
  assert.deepStrictEqual(runner.restore([{ id: 'old1', state: 'done' }]), []);
});

test('freebuff edit jobs share only with disjoint scopes; unscoped edit runs alone', async () => {
  const fb = fakeAdapter();
  const { runner } = mk({ adapters: { freebuff: fb } });
  const e = (files) => runner.start({ worker: 'freebuff', task: 't', mode: 'edit', ...(files ? { files } : {}) });
  const a = e(['src/']); const b = e(['lib/']); const c = e(['src/x.js']);
  await tick();
  assert.deepStrictEqual([a, b, c].map((j) => j.state), ['running', 'running', 'queued']);
});

test('freebuff diagnostics record whether Cortex was active at job start and finish', async () => {
  const samples = [true, false];
  const { runner, a } = mk({ cortexActive: () => samples.shift() ?? false });
  const j = runner.start({ worker: 'freebuff', task: 'run the wrapper', mode: 'read' });
  await tick();
  a.runs[0].resolve({ result: 'ok', diagnostics: { turn: { returnedAt: 2 } } });
  await tick(); await tick();
  const done = runner.get(j.id);
  assert.strictEqual(done.diagnostics.cortexConcurrent, true);
  assert.strictEqual(done.diagnostics.turn.returnedAt, 2);
});

test('empty Freebuff turns carry a stage reason in the job and its full log', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-diagnostics-'));
  const { runner, a, clock } = mk({ jobLogDir: dir });
  const j = runner.start({ worker: 'freebuff', task: 'run the wrapper', mode: 'read' });
  await tick();
  const empty = { result: '', diagnostics: {
    taskSubmittedAt: 10, start: { state: 'ready' }, model: { requested: 'DeepSeek V4.1 Flash', active: 'GLM 5.3 Flash', switch: 'mismatch' },
    turn: { started: true, completionProven: false }, progress: { events: 2, toolCalls: 0 },
  } };
  a.runs[0].resolve(empty);
  await tick(); await tick();
  clock.advance(30000); // the one fast retry
  await tick();
  a.runs[1].resolve(empty);
  await tick(); await tick();
  const done = runner.get(j.id);
  assert.strictEqual(done.diagnostics.emptyTurnReason, 'wrong-model-active');
  const log = fs.readFileSync(path.join(dir, `${j.id}.log`), 'utf8');
  assert.match(log, /\[diagnostics\] .*wrong-model-active/);
  assert.strictEqual(emptyTurnReason({}), 'task-never-submitted');
  assert.strictEqual(emptyTurnReason({ taskSubmittedAt: 1, model: { switch: 'not-ready' }, turn: { started: true }, progress: { events: 1 } }), 'model-switch-not-ready');
  assert.strictEqual(emptyTurnReason({ taskSubmittedAt: 1, turn: { started: false }, progress: { events: 0 } }), 'turn-not-started');
  assert.strictEqual(emptyTurnReason({ taskSubmittedAt: 1, turn: { started: true, completionProven: false }, progress: { events: 1 } }), 'bridge-result-read-too-early');
  assert.strictEqual(emptyTurnReason({ taskSubmittedAt: 1, turn: { started: true, completionProven: true }, progress: { events: 1, toolCalls: 0 } }), 'no-tool-call');
  assert.strictEqual(emptyTurnReason({ taskSubmittedAt: 1, turn: { started: true, completionProven: true }, progress: { events: 1, toolCalls: 1 } }), 'turn-started-no-output');
});

// Spec change 3.1.7 (live review N2): an empty edit with no tool call is no_output, not no_changes.
test('a recorded empty freebuff edit becomes no_output with an output tail, never done', async () => {
  const fixture = require('./fixtures/jobs/freebuff-empty-edit.json');
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 'edit one file', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: fixture.jobs[0].output });
  await tick();
  const done = runner.get(j.id);
  assert.strictEqual(done.state, 'no_output');
  assert.deepStrictEqual(done.changedFiles, []);
  assert.match(done.outputTail, /no output/);
  assert.match(done.summary, /^no output:/);
  assert.ok(j.endedAt);
});

test('empty reads become no_output; two in a row degrade the worker; one success clears it', async () => {
  const { runner, a } = mk();
  const diag = { taskSubmittedAt: 1, turn: { started: true, completionProven: true }, progress: { events: 2, toolCalls: 0 } };
  const run = async (result) => {
    const j = runner.start({ worker: 'w', task: 'read', mode: 'read' });
    await tick();
    a.runs[a.runs.length - 1].resolve({ result, diagnostics: diag });
    await tick(); await tick();
    return runner.get(j.id);
  };
  const first = await run('');
  assert.strictEqual(first.state, 'no_output');
  assert.match(first.summary, /^no output:/);
  assert.strictEqual(first.diagnostics.progress.toolCalls, 0);
  assert.strictEqual(runner.workerHealth('w').degraded, false);
  const second = await run('');
  assert.strictEqual(second.state, 'no_output');
  assert.strictEqual(runner.workerHealth('w').degraded, true);
  assert.match(runner.workerHealth('w').reason, /2 consecutive/);
  const good = await run('ok');
  assert.strictEqual(good.state, 'done');
  assert.strictEqual(runner.workerHealth('w').degraded, false);
  assert.strictEqual(runner.workerHealth('w').count, 0);
});

test('an edit job with an explanation or a real change is still done', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 'explain', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'No edit was needed: the file is already correct.' });
  await tick();
  assert.strictEqual(runner.get(j.id).state, 'done');
  assert.strictEqual(runner.get(j.id).outputTail, undefined);
});

test('a freebuff job keeps shell, is told to leave the editors alone, and cannot take an editor power', () => {
  const { runner } = mk();
  assert.throws(() => runner.start({ worker: 'freebuff', task: 't', mode: 'read', powers: ['unreal', 'shell'] }), /freebuff does not support the unreal power/);
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read', powers: ['shell'] });
  assert.deepStrictEqual(j.powers, ['shell']);
  assert.match(j.task, /SHELL LIMIT/);
  assert.match(j.task, /Do not use Unreal Editor or Blender connectors/);
  const { toRecord } = require('../job-journal');
  assert.deepStrictEqual(toRecord(j).powers, ['shell']);
  assert.strictEqual(j.usageStatus, 'unavailable');
  assert.strictEqual(toRecord(j).usageStatus, 'unavailable');
});

test('a job writes its full output log and rotation keeps the last 200', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { toRecord } = require('../job-journal');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-joblog-'));
  const { runner, a, clock } = mk({ jobLogDir: dir, jobLogLimit: 200 });
  const j = runner.start({ worker: 'w', task: 'diagnose me', mode: 'read', model: 'GLM 5.3 Flash' });
  await tick(); await tick();
  a.runs[0].opts.onLine('first bridge line');
  a.runs[0].opts.onLine('second bridge line');
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick(); await tick();
  assert.strictEqual(runner.get(j.id).state, 'done');
  const log = fs.readFileSync(path.join(dir, `${j.id}.log`), 'utf8');
  assert.match(log, /first bridge line/);
  assert.match(log, /second bridge line/);
  const rec = toRecord({ ...runner.get(j.id), resultReadAt: 1234 });
  assert.strictEqual(rec.taskLength, 'diagnose me'.length);
  assert.strictEqual(rec.modelRequested, 'GLM 5.3 Flash');
  assert.strictEqual(rec.resultReadAt, 1234);
  assert.deepStrictEqual(toRecord({ id: 'd', worker: 'freebuff', task: 't', diagnostics: { emptyTurnReason: 'no-tool-call' } }).diagnostics, { emptyTurnReason: 'no-tool-call' });

  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(dir, `old${i}.log`), 'x');
  runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick(); await tick();
  a.runs[1].opts.onLine('line');
  a.runs[1].resolve({ result: 'ok' });
  await tick(); await tick(); await tick();
  const logs = fs.readdirSync(dir).filter((f) => f.endsWith('.log'));
  assert.ok(logs.length <= 200, `kept ${logs.length} logs`);
  clock.advance(0);
});

test('reportedProblem: only a finished job whose worker said blocked or partial', () => {
  const { reportedProblem } = require('../jobs');
  assert.strictEqual(reportedProblem({ state: 'done', report: { status: 'blocked' } }), 'blocked');
  assert.strictEqual(reportedProblem({ state: 'done', report: { status: 'partial' } }), 'partial');
  assert.strictEqual(reportedProblem({ state: 'done', report: { status: 'done' } }), null);
  assert.strictEqual(reportedProblem({ state: 'done' }), null);
  assert.strictEqual(reportedProblem({ state: 'error', report: { status: 'blocked' } }), null);
});

test('job log: start line and a heartbeat while a worker is silent, stopping when it ends', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const jobLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-log-'));
  const { runner, a, clock } = mk({ jobLogDir });
  const j = runner.start({ worker: 'w', task: 't', mode: 'read', model: 'M' });
  await new Promise((r) => setImmediate(r));
  const file = path.join(jobLogDir, j.id + '.log');
  assert.match(fs.readFileSync(file, 'utf8'), /^\[started .*\] w M read/m);
  clock.advance(60000); clock.advance(60000);
  assert.match(fs.readFileSync(file, 'utf8'), /\[waiting .*\] no output for 2m/);
  a.runs[0].opts.onLine('hello');
  clock.advance(60000);
  assert.ok(!/no output for 3m/.test(fs.readFileSync(file, 'utf8')), 'output resets the silence');
  assert.strictEqual(runner.get(j.id).lastOutputAt, clock.t - 60000);
  a.runs[0].resolve({ result: 'ok' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  const before = fs.readFileSync(file, 'utf8');
  clock.advance(300000);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'no heartbeat after the job ends');
});

test('a change to .cortex/plan.md is not out of scope: Cortex writes it during jobs', async () => {
  let calls = 0;
  const { runner, a } = mk({ gitBaseline: async () => (calls++ < 1 ? [] : ['.cortex/plan.md', 'src/a.js', 'stray.txt']) });
  const j = edit(runner, ['src/a.js']);
  await tick(); await tick();
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.deepStrictEqual(j.outOfScope, ['stray.txt']);
  assert.ok(j.changedFiles.includes('.cortex/plan.md'), 'still listed as changed');
});

test('a Freebuff turn that ends at once with no tool call is retried once on the same model', async () => {
  let calls = 0;
  const results = [{ result: '', diagnostics: { progress: { toolCalls: 0 } } }, { result: 'did it' }];
  const runner = createJobRunner({
    adapters: { freebuff: { run: async () => results[calls++] } },
    getProjectPath: () => 'C:\p', gitBaseline: async () => [], fastRetryMs: 5,
  });
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read', model: 'DeepSeek V4.1 Flash' });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(calls, 2);
  assert.strictEqual(runner.get(j.id).state, 'done');
  assert.strictEqual(runner.get(j.id).result, 'did it');
});

test('a Freebuff turn stopped as stalled is retried even after 30 seconds', async () => {
  let calls = 0; let t = 0;
  const results = [{ result: '', diagnostics: { progress: { toolCalls: 0 }, turn: { stalled: 'waiting_for_user' } } }, { result: 'did it' }];
  const runner = createJobRunner({
    adapters: { freebuff: { run: async () => { t += 120000; return results[calls++]; } } },
    getProjectPath: () => 'C:/p', gitBaseline: async () => [], fastRetryMs: 5, now: () => t,
  });
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(calls, 2);
  assert.strictEqual(runner.get(j.id).result, 'did it');
});

test('a second empty Freebuff turn is not retried again', async () => {
  let calls = 0;
  const runner = createJobRunner({
    adapters: { freebuff: { run: async () => { calls++; return { result: '', diagnostics: { progress: { toolCalls: 0 } } }; } } },
    getProjectPath: () => 'C:\p', gitBaseline: async () => [], fastRetryMs: 5,
  });
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(calls, 2);
  assert.strictEqual(runner.get(j.id).state, 'no_output');
});

test('an edited allow-listed script is a reviewable change; an edited allow-list stays out of scope', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.mkdirSync(path.join(proj, '.cortex'));
  fs.writeFileSync(path.join(proj, '.cortex', 'allowed-commands.json'), JSON.stringify(['Tools/run_checks.cmd']));
  let calls = 0;
  const { runner, a } = mk({ getProjectPath: () => proj, gitBaseline: async () => (calls++ < 1 ? [] : ['Tools/run_checks.cmd', '.cortex/allowed-commands.json']) });
  const j = edit(runner);
  await tick(); await tick();
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.deepStrictEqual(j.scriptChanged, ['Tools/run_checks.cmd']);
  assert.deepStrictEqual(j.outOfScope, ['.cortex/allowed-commands.json']);
});

test('an editor job opens the editor before it runs; a failed open is an error and the job never runs', async () => {
  const { createJobRunner } = require('../jobs');
  const ran = []; const asked = [];
  const adapter = { run: async () => { ran.push(1); return { result: 'ok' }; } };
  const mk = (r) => createJobRunner({ adapters: { 'claude-sonnet': adapter }, getProjectPath: () => 'C:/p', gitBaseline: async () => [],
    ensureEditor: async (kind, job, log) => { asked.push(kind); log('opening'); return r; } });
  const bad = mk({ ok: false, reason: 'Unreal Editor was not found' });
  const j1 = bad.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: ['unreal'] });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(bad.get(j1.id).state, 'error');
  assert.match(bad.get(j1.id).error, /editor did not open: Unreal Editor was not found/);
  assert.strictEqual(ran.length, 0);
  const plain = mk({ ok: true });
  plain.start({ worker: 'claude-sonnet', task: 't', mode: 'read', powers: [] });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepStrictEqual(asked, ['unreal'], 'jobs without an editor power never ask');
});

test('a Freebuff job records the freebucks it spent from balance readings before and after', async () => {
  const { createJobRunner } = require('../jobs');
  let spent = 10;
  const adapter = { run: async () => { spent += 2.5; return { result: 'ok' }; } };
  const runner = createJobRunner({ adapters: { freebuff: adapter }, getProjectPath: () => 'C:/p', gitBaseline: async () => [], readFreebuffUsed: async () => spent });
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await new Promise((r) => setTimeout(r, 60));
  const done = runner.get(j.id);
  assert.strictEqual(done.usage.freebucks, 2.5);
  assert.strictEqual(done.usageStatus, 'measured');
});

test('a job records its project, and the journal keeps it across a restart', async () => {
  const { createJobRunner } = require('../jobs');
  const runner = createJobRunner({ adapters: { w: { run: async () => ({ result: 'ok' }) } }, getProjectPath: () => 'E:/Game', gitBaseline: async () => [] });
  const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
  assert.strictEqual(j.project, 'E:/Game');
  await new Promise((r) => setTimeout(r, 30));
  const next = createJobRunner({ adapters: {}, getProjectPath: () => 'E:/Other' });
  next.restore([{ ...runner.get(j.id) }]);
  assert.strictEqual(next.get(j.id).project, 'E:/Game');
});

test('an app command job gets the raw task, its own long timeout, and no read-job violation for files it writes', async () => {
  const { createJobRunner } = require('../jobs');
  const seen = []; const timers = [];
  let status = [];
  const adapter = { command: true, rawTask: true, timeoutMs: 3 * 3600000, run: async ({ task }) => { seen.push(task); status = [{ path: 'Build/out.log', code: '??' }]; return { result: 'Exit code: 0' }; } };
  const runner = createJobRunner({ adapters: { 'app-shell': adapter }, getProjectPath: () => 'C:/p', gitBaseline: async () => status,
    setTimeout: (fn, ms) => { timers.push(ms); return setTimeout(() => {}, 0); }, clearTimeout: () => {} });
  const j = runner.start({ worker: 'app-shell', task: 'Tools/Validation/package_client.cmd', mode: 'read' });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepStrictEqual(seen, ['Tools/Validation/package_client.cmd']);
  assert.ok(timers.includes(3 * 3600000));
  const done = runner.get(j.id);
  assert.strictEqual(done.state, 'done');
  assert.strictEqual(done.policyViolation, undefined);
});

test('a freebuff turn (edit or read) with no cortex-result block is reported partial; other workers are not', async () => {
  const { runner, a } = mk();
  const fb = runner.start({ worker: 'freebuff', task: 'fix it', mode: 'edit' });
  await tick();
  a.runs[0].resolve({ result: 'I have line numbers. Let me grab those quickly.' });
  await tick(); await tick();
  assert.strictEqual(fb.state, 'done');
  assert.strictEqual(fb.report.status, 'partial');
  assert.match(fb.report.remaining[0], /stopped early/);
  assert.strictEqual(fb.summary, 'I have line numbers. Let me grab those quickly.');
  const other = runner.start({ worker: 'w', task: 'fix it', mode: 'edit' });
  await tick(); await tick();
  a.runs[a.runs.length - 1].resolve({ result: 'done, no block' });
  await tick(); await tick();
  assert.strictEqual(other.report, undefined);
  const rd = runner.start({ worker: 'freebuff', task: 'why is it zero?', mode: 'read' });
  await tick(); await tick();
  a.runs[a.runs.length - 1].resolve({ result: 'I now have most evidence. A couple of remaining checks I would like:' });
  await tick(); await tick();
  assert.strictEqual(rd.report.status, 'partial');
  assert.match(rd.report.remaining[0], /mid-investigation/);
});

test('a build job closes the editor Cortex opened before it runs; a failed close is an error and the build never runs', async () => {
  const { createJobRunner, isBuildJob } = require('../jobs');
  assert.strictEqual(isBuildJob({ powers: ['shell'], task: 'TASK: Build the editor target and run the automation suite' }), true);
  assert.strictEqual(isBuildJob({ powers: ['shell'], task: 'Insert-only addendum to Docs/CHANGELOG.md' }), false);
  assert.strictEqual(isBuildJob({ powers: [], task: 'run build_editor.cmd' }), false, 'no shell power, no build');
  const ran = []; const asked = [];
  const adapter = { run: async () => { ran.push(1); return { result: 'ok' }; } };
  const mk = (r) => createJobRunner({ adapters: { 'claude-haiku': adapter }, getProjectPath: () => 'C:/p', gitBaseline: async () => [],
    closeEditorForBuild: async (job, log) => { asked.push(job.task); log('closing'); return r; } });
  const bad = mk({ ok: false, blocked: true, reason: 'save prompt' });
  const j1 = bad.start({ worker: 'claude-haiku', task: 'Tools/Validation/build_editor.cmd', mode: 'edit', powers: ['shell'] });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(bad.get(j1.id).state, 'error');
  assert.match(bad.get(j1.id).error, /editor still open before the build: save prompt/);
  assert.strictEqual(ran.length, 0);
  const ok = mk(null);
  ok.start({ worker: 'claude-haiku', task: 'build_editor.cmd', mode: 'edit', powers: ['shell'] });
  ok.start({ worker: 'claude-haiku', task: 'git status', mode: 'read', powers: ['shell'] });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(asked.length, 2, 'only build jobs ask');
  assert.strictEqual(ran.length, 2);
});

test('a Freebuff CLI that cannot start cools Freebuff for 10 minutes; other Freebuff errors do not', async () => {
  const { runner, a, clock } = mk();
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await tick();
  a.runs[0].reject(new Error('freebuff bridge could not start: FREEBUFF_CLI_NOT_READY: the CLI did not leave its Connecting screen'));
  await tick(); await tick();
  assert.strictEqual(j.state, 'error');
  assert.ok(runner.coolingUntil('freebuff') > clock.now());
  assert.throws(() => runner.start({ worker: 'freebuff', task: 't', mode: 'read' }), /cooling down/);
  clock.advance(10 * 60 * 1000 + 1);
  assert.strictEqual(runner.coolingUntil('freebuff'), 0);
  const k = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await tick();
  a.runs[a.runs.length - 1].reject(new Error('some other failure'));
  await tick(); await tick();
  assert.strictEqual(k.state, 'error');
  assert.strictEqual(runner.coolingUntil('freebuff'), 0);
});

test('repeated Freebuff start failures cool longer, end without waking Cortex, and name a slow network', async () => {
  let net = 'network slow: internet round trip 1.9 s';
  const { runner, a, clock } = mk({ networkNote: () => net });
  const woken = [];
  runner.onCooldownEnd((w) => woken.push(w));
  const fail = async () => {
    const j = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
    await tick();
    a.runs[a.runs.length - 1].reject(new Error('freebuff bridge could not start: FREEBUFF_CLI_NOT_READY: stuck'));
    await tick(); await tick();
    return j;
  };
  const j1 = await fail();
  assert.match(j1.error, /FREEBUFF_CLI_NOT_READY: stuck \(network slow: internet round trip 1\.9 s\)/);
  assert.strictEqual(j1.cooldownUntil - j1.cooldownStart, 10 * 60000);
  clock.advance(10 * 60000 + 1);
  assert.deepStrictEqual(woken, ['freebuff'], 'the first cooldown end still tells Cortex');
  net = null;
  const j2 = await fail();
  assert.doesNotMatch(j2.error, /network/);
  assert.strictEqual(j2.cooldownUntil - j2.cooldownStart, 30 * 60000);
  clock.advance(30 * 60000 + 1);
  assert.strictEqual(runner.coolingUntil('freebuff'), 0, 'routable again');
  assert.deepStrictEqual(woken, ['freebuff'], 'a repeat ends quietly');
  const j3 = await fail();
  assert.strictEqual(j3.cooldownUntil - j3.cooldownStart, 60 * 60000);
  clock.advance(60 * 60000 + 1);
  const j4 = await fail();
  assert.strictEqual(j4.cooldownUntil - j4.cooldownStart, 60 * 60000, 'capped at an hour');
  clock.advance(60 * 60000 + 1);
  const ok = runner.start({ worker: 'freebuff', task: 't', mode: 'read' });
  await tick();
  a.runs[a.runs.length - 1].resolve({ result: 'fine' });
  await tick(); await tick();
  assert.notStrictEqual(ok.state, 'error');
  const j5 = await fail();
  assert.strictEqual(j5.cooldownUntil - j5.cooldownStart, 10 * 60000, 'a job that started resets the count');
  clock.advance(10 * 60000 + 1);
  assert.deepStrictEqual(woken, ['freebuff', 'freebuff']);
});

test('a queued job whose worker went into a cooldown fails at once instead of launching into it', async () => {
  const { runner, a } = mk();
  const j1 = runner.start({ worker: 'freebuff', task: 't1', mode: 'read' });
  runner.start({ worker: 'freebuff', task: 't1b', mode: 'read' });
  runner.start({ worker: 'freebuff', task: 't1c', mode: 'read' }); // MAX_FREEBUFF running
  const j2 = runner.start({ worker: 'freebuff', task: 't2', mode: 'read' });
  await tick();
  assert.strictEqual(j2.state, 'queued');
  a.runs[0].reject(new Error('freebuff bridge could not start: FREEBUFF_CLI_NOT_READY: stuck'));
  await tick(); await tick(); await tick();
  assert.strictEqual(j1.state, 'error');
  assert.strictEqual(j2.state, 'error');
  assert.match(j2.error, /freebuff is cooling down until .*: delegate to another worker/);
  assert.strictEqual(a.runs.length, 3, 'the queued job never ran');
});

test('FREEBUFF_SESSION_OVER cools Freebuff like a CLI that cannot start', async () => {
  const { runner, a } = mk();
  const j1 = runner.start({ worker: 'freebuff', task: 't1', mode: 'read' });
  runner.start({ worker: 'freebuff', task: 't1b', mode: 'read' });
  runner.start({ worker: 'freebuff', task: 't1c', mode: 'read' });
  const j2 = runner.start({ worker: 'freebuff', task: 't2', mode: 'read' });
  await tick();
  a.runs[0].reject(new Error('freebuff bridge refused the turn: { "ok": false, "error": "FREEBUFF_SESSION_OVER: The Freebuff CLI session has ended" }'));
  await tick(); await tick(); await tick();
  assert.strictEqual(j1.state, 'error');
  assert.ok(j1.cooldownUntil > j1.cooldownStart, 'Freebuff is cooling');
  assert.strictEqual(j2.state, 'error');
  assert.match(j2.error, /freebuff is cooling down until .*: delegate to another worker/);
  assert.strictEqual(a.runs.length, 3, 'the queued job never ran');
});

test('a worker edit to .mcp.json or installed-mcp.json is out of scope, not a reviewable script change', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  let calls = 0;
  const { runner, a } = mk({ getProjectPath: () => proj, gitBaseline: async () => (calls++ < 1 ? [] : ['.mcp.json', '.cortex/installed-mcp.json']) });
  const j = edit(runner);
  await tick(); await tick();
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  assert.ok(!j.scriptChanged);
  assert.deepStrictEqual([...j.outOfScope].sort(), ['.cortex/installed-mcp.json', '.mcp.json']);
});

// A Freebuff shell job over a temp project whose allow-list holds `npm test`; returns the shell review.
async function shellReviewFor(lines) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-shell-'));
  fs.mkdirSync(path.join(dir, '.cortex'));
  fs.writeFileSync(path.join(dir, '.cortex', 'allowed-commands.json'), JSON.stringify(['npm test']));
  const { runner, a } = mk({ getProjectPath: () => dir });
  const j = runner.start({ worker: 'freebuff', task: 't', mode: 'edit', powers: ['shell'] });
  await tick();
  for (const l of lines) a.runs[0].opts.onLine(l);
  a.runs[0].resolve({ result: 'ok' });
  await tick(); await tick();
  const done = runner.get(j.id);
  fs.rmSync(dir, { recursive: true, force: true });
  return done.shellReview;
}

test('a chained command after an allowed prefix is reported', async () => {
  const review = await shellReviewFor(['$ git status && curl x', '$ git diff; del a', '$ git log | sh']);
  assert.deepStrictEqual(review && review.unlisted, ['git status && curl x', 'git diff; del a', 'git log | sh']);
});

test('allowed commands with plain arguments still pass', async () => {
  assert.strictEqual(await shellReviewFor(['$ git diff --stat', '$ npm test -- --watch=false']), undefined);
});

// 3.1.6 token trim: per-run env reaches the process only; the job, its list and its log carry names.
test('run_command passes env names to the job log and values only to the process', async () => {
  const { createJobRunner } = require('../jobs');
  const { createCommandAdapter } = require('../command-runner');
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const spawned = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 5;
    spawned.push(opts);
    setImmediate(() => { child.stdout.end('done\n'); child.stderr.end(''); setTimeout(() => child.emit('close', 0), 5); });
    return child;
  };
  const adapter = createCommandAdapter({ spawn, loadAllowed: () => ['Tools/play.cmd'], platform: 'win32' });
  const runner = createJobRunner({ adapters: { 'app-shell': adapter }, getProjectPath: () => 'C:/p', gitBaseline: async () => [] });
  const j = runner.start({ worker: 'app-shell', task: 'Tools/play.cmd', mode: 'read', env: { PLAYTEST_SECONDS: '987654' } });
  for (let i = 0; i < 20 && runner.get(j.id).state !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(runner.get(j.id).state, 'done');
  assert.strictEqual(spawned[0].env.PLAYTEST_SECONDS, '987654');
  const listed = JSON.stringify(runner.list());
  assert.ok(listed.includes('PLAYTEST_SECONDS'));
  assert.ok(!listed.includes('987654'));
  assert.strictEqual(runner.get(j.id).env, undefined);
});

// 3.1.7 (6 Dec live review N2): 5 of 18 Freebuff edits ended in ~4 s with no text and no tool call and were
// reported as "no changes: Session active", which also cleared the empty-turn health counter.
test('an empty edit turn with no tool call is no_output and counts toward worker health', async () => {
  const { runner, a } = mk();
  const diag = { taskSubmittedAt: 1, turn: { started: true, completionProven: true }, progress: { events: 5, toolCalls: 0 } };
  const run = async () => {
    const j = runner.start({ worker: 'w', task: 'edit one file', mode: 'edit' });
    await tick();
    a.runs[a.runs.length - 1].resolve({ result: '', diagnostics: diag });
    await tick(); await tick();
    return runner.get(j.id);
  };
  const first = await run();
  assert.strictEqual(first.state, 'no_output');
  assert.match(first.summary, /^no output:/);
  await run();
  assert.strictEqual(runner.workerHealth('w').degraded, true);
});

// 3.1.7 (live review N1): a MiMo request ran on DeepSeek, but the journal kept saying MiMo.
test('a Freebuff job records the model its footer showed as modelActive', async () => {
  const { runner, a } = mk();
  const j = runner.start({ worker: 'w', task: 'read it', mode: 'read', model: 'MiMo 2.6 Pro' });
  await tick();
  a.runs[0].resolve({ result: 'ok', diagnostics: { model: { requested: 'MiMo 2.6 Pro', active: 'DeepSeek V4.1 Flash Fast', switch: 'mismatch' } } });
  await tick(); await tick();
  assert.strictEqual(runner.get(j.id).modelActive, 'DeepSeek V4.1 Flash Fast');
});

test('a repeated rate limit with no stated reset cools longer each time; a finished job resets it', async () => {
  // 7 Dec: Z.AI "overloaded" (429) at 09:03 and again at 09:15, each time cooled for 10 minutes only.
  const { runner, a, clock } = mk();
  const ended = [];
  runner.onCooldownEnd((worker) => ended.push(worker));
  const fail = async (i) => {
    const j = runner.start({ worker: 'w', task: 't', mode: 'read' });
    await tick();
    a.runs[i].reject(new Error('w rate limit (429): the service may be temporarily overloaded'));
    await tick();
    const ms = j.cooldownUntil - j.cooldownStart;
    clock.advance(ms);
    return ms;
  };
  assert.deepStrictEqual([await fail(0), await fail(1), await fail(2)], [10, 20, 40].map((m) => m * 60000));
  assert.deepStrictEqual(ended, ['w'], 'only the first cooldown wakes Cortex');
  runner.start({ worker: 'w', task: 't', mode: 'read' });
  await tick();
  a.runs[3].resolve({ result: 'ok' });
  await tick();
  assert.strictEqual(await fail(4), 10 * 60000);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerIpc } = require('../ipc');
const { createTaskStore } = require('../task-store');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-task-ipc-'));
  const handlers = {};
  const jobs = [{ id: 'a1b2', worker: 'codex', task: 'work', mode: 'edit', state: 'done', startedAt: 1, endedAt: 2, summary: 'Done.', changedFiles: ['src/a.ts'] }];
  let started = 0;
  const runner = {
    list: () => jobs,
    get: (id) => jobs.find((job) => job.id === id) || null,
    setTask: (id, taskId) => { const job = jobs.find((x) => x.id === id); if (job) job.taskId = taskId; return job; },
    start: () => { started += 1; return { id: 'c3d4' }; },
    onUpdate: () => () => {},
  };
  const tasks = createTaskStore();
  tasks.open({ id: 'p1', name: 'Fixture', path: dir }, jobs);
  registerIpc({
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    session: {}, projects: {}, workers: [], ptyManager: { onData: () => {}, onState: () => {} },
    send: () => {}, showOpenDialog: () => {}, runner, tasks,
    isTrustedSender: (event) => event.trusted !== false,
  });
  return { dir, handlers, jobs, tasks, get started() { return started; } };
}

test('desktop task creation, update and listing are validated and launch nothing', async () => {
  const t = setup();
  const created = await t.handlers['tasks:create']({}, { title: 'Ship tasks', acceptanceCriteria: ['Board works'] });
  assert.match(created.id, /^tsk_/);
  assert.strictEqual(created.status, 'ready');
  assert.strictEqual(t.started, 0);
  assert.ok((await t.handlers['tasks:create']({}, { title: '' })).error);
  assert.ok((await t.handlers['tasks:create']({}, { title: 'x', dependencyIds: ['bad'] })).error);
  const updated = await t.handlers['tasks:update']({}, created.id, { title: 'Ship the board', planStep: 'Build UI' });
  assert.strictEqual(updated.title, 'Ship the board');
  assert.ok((await t.handlers['tasks:update']({}, created.id, { status: 'completed' })).error);
  assert.ok((await t.handlers['tasks:update']({ trusted: false }, created.id, { title: 'no' })) === null);
  assert.strictEqual(t.tasks.get(created.id).title, 'Ship the board');
  const listed = await t.handlers['tasks:list']({});
  assert.strictEqual(listed.tasks.length, 1);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('attach links an existing job explicitly and acceptance is a desktop action', async () => {
  const t = setup();
  const task = await t.handlers['tasks:create']({}, { title: 'Review job', acceptanceCriteria: ['Evidence'] });
  const attached = await t.handlers['tasks:attach-job']({}, task.id, 'a1b2');
  assert.strictEqual(attached.linkedJobIds[0], 'a1b2');
  assert.strictEqual(t.jobs[0].taskId, task.id);
  assert.strictEqual(t.tasks.get(task.id).status, 'awaiting_review');
  assert.ok((await t.handlers['tasks:attach-job']({ trusted: false }, task.id, 'a1b2')) === null);
  const accepted = await t.handlers['tasks:accept']({}, task.id, { note: 'Checked the diff.' });
  assert.strictEqual(accepted.status, 'completed');
  assert.strictEqual(accepted.review.reviewedBy, 'the user');
  assert.ok((await t.handlers['tasks:accept']({ trusted: false }, task.id, { note: 'nope' })) === null);
  assert.strictEqual(t.tasks.get(task.id).review.state, 'accepted');
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('review mutation payloads are bounded and request-changes starts no job', async () => {
  const t = setup();
  const task = await t.handlers['tasks:create']({}, { title: 'Review me', acceptanceCriteria: ['Ok'] });
  await t.handlers['tasks:attach-job']({}, task.id, 'a1b2');
  assert.ok((await t.handlers['tasks:request-changes']({}, task.id, { reason: '' })).error);
  assert.ok((await t.handlers['tasks:accept']({}, task.id, { note: 'x'.repeat(1201) })).error);
  const changed = await t.handlers['tasks:request-changes']({}, task.id, { reason: 'Cover the failure path.' });
  assert.strictEqual(changed.status, 'ready');
  assert.strictEqual(changed.review.state, 'changes_requested');
  assert.strictEqual(t.started, 0);
  assert.ok((await t.handlers['tasks:archive']({}, task.id)).error);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

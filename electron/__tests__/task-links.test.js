'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createJobRunner } = require('../jobs');
const { toRecord } = require('../job-journal');
const { toAttempt } = require('../delegate-journal');

const TASK = 'tsk_abcdef123456';

function adapter() {
  return { run: async () => ({ result: 'ok' }) };
}

function runner() {
  return createJobRunner({
    adapters: { codex: adapter() },
    getProjectPath: () => 'C:\\project',
    gitBaseline: async () => [],
  });
}

test('a started job records taskId and a retry inherits it', () => {
  const r = runner();
  const first = r.start({ worker: 'codex', task: 'work', mode: 'read', taskId: TASK });
  assert.strictEqual(first.taskId, TASK);
  const retry = r.start({ worker: 'codex', task: 'again', mode: 'read', retryOf: first.id });
  assert.strictEqual(retry.taskId, TASK);
  assert.throws(() => r.start({ worker: 'codex', task: 'wrong', mode: 'read', retryOf: first.id, taskId: 'tsk_111111111111' }), /same taskId/);
});

test('setTask attaches a historical job without rerunning and refuses a conflicting task', () => {
  const r = runner();
  const restored = r.restore([{ id: 'a1b2', worker: 'codex', task: 'old', mode: 'read', state: 'done', startedAt: 1, endedAt: 2 }])[0];
  assert.strictEqual(restored.taskId, undefined);
  assert.strictEqual(r.setTask('a1b2', TASK).taskId, TASK);
  assert.strictEqual(r.list().length, 1);
  assert.throws(() => r.setTask('a1b2', 'tsk_111111111111'), /another task/);
});

test('job and delegate journals preserve taskId without task text', () => {
  const record = toRecord({ id: 'a1b2', worker: 'codex', task: 'SECRET PROMPT', mode: 'read', state: 'done', startedAt: 1, taskId: TASK });
  assert.strictEqual(record.taskId, TASK);
  const attempt = toAttempt({ worker: 'codex', taskId: TASK, taskLength: 10 });
  assert.strictEqual(attempt.taskId, TASK);
});

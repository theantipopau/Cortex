'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTaskStore } = require('../task-store');

function project(dir) {
  return { id: 'p1', name: 'Fixture', path: dir };
}

function job(id, over = {}) {
  return {
    id,
    worker: 'codex',
    mode: 'edit',
    state: 'done',
    task: 'SECRET PROMPT: do the work',
    startedAt: 1000,
    endedAt: 2000,
    summary: 'Implemented the feature.',
    changedFiles: ['src/feature.ts'],
    ...over,
  };
}

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-tasks-'));
  let at = 10_000;
  const store = createTaskStore({ now: () => (at += 1000), ...extra });
  store.open(project(dir), []);
  return { dir, store, tick: () => (at += 1000), get at() { return at; } };
}

test('creates a versioned task, persists atomically and hydrates without duplicates', () => {
  const t = setup();
  const task = t.store.create({
    title: 'Add task board',
    description: 'Track the intended outcome.',
    acceptanceCriteria: ['Board renders five groups'],
    planStep: 'Build the board',
  });
  assert.match(task.id, /^tsk_/);
  assert.strictEqual(task.status, 'ready');
  assert.strictEqual(task.review.state, 'pending');
  const file = path.join(t.dir, '.cortex', 'tasks.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(raw.schemaVersion, 1);
  assert.strictEqual(raw.tasks.length, 1);
  assert.ok(!JSON.stringify(raw).includes('SECRET PROMPT'));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);

  const restarted = createTaskStore();
  restarted.open(project(t.dir), []);
  assert.strictEqual(restarted.list().length, 1);
  assert.strictEqual(restarted.get(task.id).title, 'Add task board');
  restarted.open(project(t.dir), []);
  assert.strictEqual(restarted.list().length, 1);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('job links are reconciled, retries keep one task, and resultReadAt does not approve', () => {
  const t = setup();
  const task = t.store.create({ title: 'Review this', acceptanceCriteria: ['Evidence exists'] });
  t.store.syncJobs([job('a1b2', { taskId: task.id, resultReadAt: 1500 })]);
  let view = t.store.get(task.id);
  assert.strictEqual(view.linkedJobCount, 1);
  assert.strictEqual(view.status, 'awaiting_review');
  assert.strictEqual(view.resultReadAt, 1500);
  assert.strictEqual(view.review.acceptedAt, undefined);
  assert.strictEqual(view.latestJob.summary, 'Implemented the feature.');
  assert.ok(!JSON.stringify(view.latestJob).includes('SECRET PROMPT'));

  t.store.syncJobs([job('a1b2', { taskId: task.id, resultReadAt: 1500 }), job('c3d4', { taskId: task.id, state: 'error', attempt: 2, endedAt: 3000, error: 'boom' })]);
  view = t.store.get(task.id);
  assert.strictEqual(view.linkedJobCount, 2);
  assert.strictEqual(view.latestJob.id, 'c3d4');
  assert.ok(view.warnings.some((warning) => warning.code === 'job_failed'));
  assert.strictEqual(view.status, 'awaiting_review');
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('acceptance is explicit, requires a note when criteria are absent, and records evidence', () => {
  const t = setup();
  const task = t.store.create({ title: 'Accept me' });
  t.store.syncJobs([job('a1b2', { taskId: task.id })]);
  assert.throws(() => t.store.accept(task.id, {}), /completion note/);
  const accepted = t.store.accept(task.id, { note: 'Checked the source and the build output.', limitations: 'Wall not opened.' });
  assert.strictEqual(accepted.status, 'completed');
  assert.strictEqual(accepted.review.state, 'accepted');
  assert.strictEqual(accepted.review.reviewedBy, 'the user');
  assert.ok(accepted.review.acceptedAt);
  assert.strictEqual(accepted.review.evidence.length, 1);
  assert.strictEqual(accepted.review.evidence[0].jobId, 'a1b2');
  assert.strictEqual(accepted.review.acceptedLimitations, 'Wall not opened.');
  assert.ok(!JSON.stringify(accepted).includes('SECRET PROMPT'));
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('acceptance with warnings requires an explicit note', () => {
  const t = setup();
  const task = t.store.create({ title: 'No changes', acceptanceCriteria: ['File exists'] });
  t.store.syncJobs([job('a1b2', { taskId: task.id, state: 'no_changes', changedFiles: [] })]);
  assert.throws(() => t.store.accept(task.id, {}), /completion note/);
  const accepted = t.store.accept(task.id, { note: 'Verified the file was already correct.' });
  assert.strictEqual(accepted.status, 'completed');
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('request changes starts nothing, clears waiting review and keeps evidence', () => {
  const t = setup();
  const task = t.store.create({ title: 'Change me', acceptanceCriteria: ['Correct'] });
  t.store.syncJobs([job('a1b2', { taskId: task.id })]);
  const changed = t.store.requestChanges(task.id, { reason: 'The edge case is not covered.' });
  assert.strictEqual(changed.status, 'ready');
  assert.strictEqual(changed.review.state, 'changes_requested');
  assert.strictEqual(changed.review.note, 'The edge case is not covered.');
  assert.strictEqual(changed.linkedJobCount, 1);
  assert.strictEqual(changed.review.evidence.length, 1);
  assert.strictEqual(t.store.summary().running, 0);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('dependencies validate missing, self and cycles; an incomplete dependency blocks delegation', () => {
  const t = setup();
  const dep = t.store.create({ title: 'Prerequisite' });
  const dependent = t.store.create({ title: 'Dependent', dependencyIds: [dep.id] });
  assert.strictEqual(t.store.get(dependent.id).status, 'blocked');
  const blocked = t.store.validateDelegation(dependent.id);
  assert.strictEqual(blocked.ok, false);
  assert.match(blocked.error, /Prerequisite/);
  assert.strictEqual(blocked.blocking[0].id, dep.id);
  assert.throws(() => t.store.update(dep.id, { dependencyIds: [dep.id] }), /itself/);
  assert.throws(() => t.store.update(dep.id, { dependencyIds: [dependent.id] }), /cycle/);
  assert.throws(() => t.store.update(dep.id, { dependencyIds: ['tsk_ffffffffffff'] }), /unknown dependency/);
  assert.throws(() => t.store.update(dep.id, { dependencyIds: ['not-a-task'] }), /task ids/);
  assert.throws(() => t.store.create({ title: 'Bad', dependencyIds: ['tsk_ffffffffffff'] }), /unknown dependency/);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('dependency completion makes a task ready but starts nothing; reopening flags started dependents', () => {
  const t = setup();
  const dep = t.store.create({ title: 'Prerequisite', acceptanceCriteria: ['Done'] });
  t.store.syncJobs([job('a1b2', { taskId: dep.id })]);
  t.store.accept(dep.id, { note: 'Verified.' });
  const waiting = t.store.create({ title: 'Waiting task', dependencyIds: [dep.id] });
  assert.strictEqual(t.store.get(waiting.id).status, 'ready');
  assert.strictEqual(t.store.validateDelegation(waiting.id).ok, true);
  const started = t.store.create({ title: 'Started task', dependencyIds: [dep.id] });
  t.store.syncJobs([job('a1b2', { taskId: dep.id }), job('c3d4', { taskId: started.id, worker: 'freebuff' })]);
  assert.strictEqual(t.store.get(started.id).status, 'awaiting_review');

  t.store.reopen(dep.id, { reason: 'The prerequisite was incomplete.' });
  assert.strictEqual(t.store.get(waiting.id).status, 'blocked');
  const flagged = t.store.get(started.id);
  assert.strictEqual(flagged.status, 'awaiting_review');
  assert.ok(flagged.reassessment);
  assert.match(flagged.reassessment.reason, /Prerequisite/);
  assert.ok(flagged.warnings.some((warning) => warning.code === 'reassessment'));
  assert.strictEqual(flagged.review.state, 'pending');
  assert.strictEqual(flagged.review.acceptedAt, undefined);
  assert.strictEqual(flagged.linkedJobCount, 1);
  assert.strictEqual(flagged.review.evidence.length, 0);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('archive is separate from status and retains job evidence', () => {
  const t = setup();
  const task = t.store.create({ title: 'Archive me', acceptanceCriteria: ['Evidence'] });
  t.store.syncJobs([job('a1b2', { taskId: task.id })]);
  t.store.accept(task.id, { note: 'Verified the result.' });
  const archived = t.store.archive(task.id);
  assert.strictEqual(archived.archived, true);
  assert.strictEqual(archived.status, 'completed');
  assert.strictEqual(archived.review.evidence.length, 1);
  assert.strictEqual(archived.linkedJobCount, 1);
  assert.strictEqual(archived.jobs[0].id, 'a1b2');
  assert.strictEqual(t.store.summary().archived, 1);
  assert.strictEqual(t.store.list().length, 0);
  assert.strictEqual(t.store.list({ includeArchived: true }).length, 1);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('jobs cannot attach to a completed task or a second task', () => {
  const t = setup();
  const one = t.store.create({ title: 'One', acceptanceCriteria: ['Done'] });
  const two = t.store.create({ title: 'Two' });
  t.store.syncJobs([job('a1b2', { taskId: one.id })]);
  t.store.accept(one.id, { note: 'Verified.' });
  assert.throws(() => t.store.linkJob(one.id, 'a1b2'), /completed/);
  assert.throws(() => t.store.linkJob(two.id, 'a1b2'), /another task/);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('task journal records links and review decisions without prompts or transcripts', () => {
  const t = setup();
  const task = t.store.create({ title: 'Journaled', acceptanceCriteria: ['Done'] });
  t.store.syncJobs([job('a1b2', { taskId: task.id })]);
  t.store.accept(task.id, { note: 'Review complete.' });
  const raw = fs.readFileSync(path.join(t.dir, '.cortex', 'task-journal.json'), 'utf8');
  assert.match(raw, /job_linked/);
  assert.match(raw, /review_accepted/);
  assert.ok(!raw.includes('SECRET PROMPT'));
  assert.ok(t.store.recent(10).some((event) => event.type === 'review_accepted'));
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('a worker that reported blocked or partial is not shown as a ready result', () => {
  const t = setup();
  const task = t.store.create({ title: 'Mirror', description: 'x' });
  t.store.syncJobs([job('a1b2', { taskId: task.id, state: 'done', summary: 'could not run', report: { status: 'blocked', summary: 'could not run' } })]);
  const blocked = t.store.get(task.id);
  assert.strictEqual(blocked.status, 'awaiting_review');
  assert.match(blocked.reason, /reported blocked/);
  assert.strictEqual(blocked.latestJob.reportedStatus, 'blocked');
  assert.ok(blocked.warnings.some((w) => w.code === 'worker_reported' && w.severity === 'critical'));
  t.store.syncJobs([job('a1b2', { taskId: task.id, state: 'done', report: { status: 'partial' } })]);
  const partial = t.store.get(task.id);
  assert.match(partial.reason, /reported partial/);
  assert.ok(partial.warnings.some((w) => w.code === 'worker_reported' && w.severity !== 'critical'));
});

test('accept reports planTicked from onAccept, and a throwing onAccept does not fail the accept', () => {
  const seen = [];
  const ok = setup({ onAccept: (t) => { seen.push(t); return { planTicked: true }; } });
  const a = ok.store.create({ title: 'Tick me', planStep: 'Port X' });
  ok.store.syncJobs([job('a1b2', { taskId: a.id })]);
  const done = ok.store.accept(a.id, { note: 'Checked.' });
  assert.strictEqual(done.planTicked, true);
  assert.strictEqual(seen[0].planStep, 'Port X');
  assert.deepStrictEqual(seen[0].jobs.map((j) => j.id), ['a1b2']);
  const bad = setup({ onAccept: () => { throw new Error('boom'); } });
  const b = bad.store.create({ title: 'Still accepted' });
  bad.store.syncJobs([job('c3d4', { taskId: b.id })]);
  const res = bad.store.accept(b.id, { note: 'Checked.' });
  assert.strictEqual(res.review.state, 'accepted');
  assert.strictEqual(res.planTicked, false);
  assert.strictEqual(res.planTickWhy, 'plan.md unreadable');
  const none = setup();
  const c = none.store.create({ title: 'No hook' });
  none.store.syncJobs([job('e5f6', { taskId: c.id })]);
  assert.ok(!('planTicked' in none.store.accept(c.id, { note: 'Checked.' })));
  for (const t of [ok, bad, none]) fs.rmSync(t.dir, { recursive: true, force: true });
});

test('a corrupt task file is kept aside before the board starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-tasks-'));
  fs.mkdirSync(path.join(dir, '.cortex'));
  fs.writeFileSync(path.join(dir, '.cortex', 'tasks.json'), '{bad');
  const lines = [];
  const store = createTaskStore({ log: (l) => lines.push(l) });
  store.open(project(dir), []);
  store.create({ title: 'After the damage' });
  const kept = fs.readdirSync(path.join(dir, '.cortex')).filter((n) => n.startsWith('tasks.json.corrupt-'));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.cortex', kept[0]), 'utf8'), '{bad');
  assert.strictEqual(lines.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

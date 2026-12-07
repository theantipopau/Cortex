'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDecisionStore, answerLine } = require('../decisions');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));

test('decisions are numbered per project, answered once, and saved in .cortex', () => {
  const root = dir();
  const answered = [];
  const s = createDecisionStore({ getProjectPath: () => root, now: () => 5, onAnswer: (d) => answered.push(d.id) });
  const d1 = s.ask({ question: 'Which route?', options: [{ label: 'C++ log' }, { label: 'More probes' }], recommended: 1, blocking: true });
  const d2 = s.ask({ question: 'Park R-106?', options: [{ label: 'Yes' }, { label: 'No' }] });
  assert.deepStrictEqual([d1.id, d2.id, d1.recommended, d2.recommended], ['D-1', 'D-2', '1', null]);
  assert.strictEqual(s.list().open.length, 2);
  const a = s.answer('D-1', { optionId: '2', note: 'cheaper' });
  assert.deepStrictEqual(a.answer, { optionId: '2', label: 'More probes', note: 'cheaper', at: 5 });
  assert.throws(() => s.answer('D-1', { optionId: '1' }), /already answered/);
  assert.deepStrictEqual(answered, ['D-1']);
  assert.match(answerLine(a, 'Alex'), /^\[decision\] D-1 "Which route\?": Alex chose "More probes"\. Note: cheaper/);
  s.withdraw('D-2', 'not needed');
  assert.deepStrictEqual(s.list().open, []);
  const reopened = createDecisionStore({ getProjectPath: () => root });
  assert.strictEqual(reopened.ask({ question: 'Next one?', options: [{ label: 'A' }, { label: 'B' }] }).id, 'D-3');
  assert.ok(fs.existsSync(path.join(root, '.cortex', 'decisions.json')));
});

test('a decision needs a question and 2 to 4 options', () => {
  const s = createDecisionStore({ getProjectPath: () => dir() });
  assert.throws(() => s.ask({ question: '', options: [{ label: 'A' }, { label: 'B' }] }), /question/);
  assert.throws(() => s.ask({ question: 'Q?', options: [{ label: 'A' }] }), /2 to 4/);
  assert.throws(() => s.ask({ question: 'Q?', options: [1, 2, 3, 4, 5].map((n) => ({ label: String(n) })) }), /2 to 4/);
  assert.throws(() => createDecisionStore().ask({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] }), /no project/);
});

test('a blocker takes one option; a choice still needs two', () => {
  const s = createDecisionStore({ getProjectPath: () => dir() });
  const b = s.ask({ question: 'Raise the LFS budget', kind: 'blocker', options: [{ label: 'Done, continue' }] });
  assert.strictEqual(b.kind, 'blocker');
  assert.strictEqual(s.ask({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] }).kind, 'choice');
  assert.throws(() => s.ask({ question: 'Q?', kind: 'choice', options: [{ label: 'A' }] }), /2 to 4/);
  assert.throws(() => s.ask({ question: 'Q?', kind: 'blocker', options: [] }), /1 to 4/);
});

test('the decisions:answer IPC accepts a real id and option (2.8.0 rejected every answer)', async () => {
  const { registerIpc } = require('../ipc');
  const root = dir();
  const s = createDecisionStore({ getProjectPath: () => root });
  const d = s.ask({ question: 'Commit?', options: [{ label: 'Yes' }, { label: 'No' }] });
  const handlers = {};
  registerIpc({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    session: { current: () => null }, projects: { list: () => [] }, workers: [],
    ptyManager: { onData: () => () => {}, onState: () => () => {}, write: () => {}, state: () => 'running', read: () => ({ text: '', cursor: 0, truncated: false }) },
    send: () => {}, showOpenDialog: async () => ({ canceled: true }), isTrustedSender: () => true, decisions: s,
  });
  const r = await handlers['decisions:answer']({}, d.id, { optionId: '1', note: 'go' });
  assert.strictEqual(r.state, 'answered');
  assert.deepStrictEqual(await handlers['decisions:answer']({}, 'D-x', { optionId: '1' }), { error: 'invalid answer' });
});

test('"Always allow" makes a standing rule for a tag; push, delete, outside-project and power always ask', () => {
  const root = dir();
  const answered = [];
  const s = createDecisionStore({ getProjectPath: () => root, onAnswer: (d) => answered.push(d.id) });
  const opts = [{ label: 'Commit locally' }, { label: 'Hold' }];
  const d1 = s.ask({ question: 'Commit B3 docs?', options: opts, tag: 'commit-local' });
  s.answer(d1.id, { optionId: '1', always: true });
  assert.deepStrictEqual(s.rules().map((r) => [r.tag, r.option]), [['commit-local', 'Commit locally']]);
  const d2 = s.ask({ question: 'Commit PIE evidence?', options: opts, tag: 'commit-local' });
  assert.strictEqual(d2.state, 'answered');
  assert.strictEqual(d2.answer.label, 'Commit locally');
  assert.strictEqual(d2.answer.auto, true);
  assert.deepStrictEqual(answered, ['D-1', 'D-2']);
  assert.strictEqual(s.list().open.length, 0);
  const p = s.ask({ question: 'Push?', options: [{ label: 'Push' }, { label: 'Hold' }], tag: 'push' });
  s.answer(p.id, { optionId: '1', always: true });
  assert.strictEqual(s.ask({ question: 'Push again?', options: [{ label: 'Push' }, { label: 'Hold' }], tag: 'push' }).state, 'open');
  assert.deepStrictEqual(s.removeRule('commit-local'), []);
  assert.strictEqual(s.ask({ question: 'Commit more?', options: opts, tag: 'commit-local' }).state, 'open');
});

test('a blocker never answers itself and never makes a rule: only the user can do the step', () => {
  // D-94 and D-96 (22 Nov): "run Build Paths" cards were auto-answered Done by a rule; nothing was built
  const root = dir();
  const s = createDecisionStore({ getProjectPath: () => root });
  const done = [{ label: 'Done, continue' }];
  const ruled = s.ask({ question: 'Pick', options: [{ label: 'Done, continue' }, { label: 'Hold' }], tag: 'manual-bake' });
  s.answer(ruled.id, { optionId: '1', always: true });
  assert.strictEqual(s.rules().length, 1, 'a choice may still make the rule');
  const b = s.ask({ question: 'Run Build Paths, then Save All', kind: 'blocker', options: done, tag: 'manual-bake' });
  assert.strictEqual(b.state, 'open');
  s.answer(b.id, { optionId: '1', always: true });
  const b2 = s.ask({ question: 'Bake again', kind: 'blocker', options: done, tag: 'other-bake' });
  s.answer(b2.id, { optionId: '1', always: true });
  assert.deepStrictEqual(s.rules().map((r) => r.tag), ['manual-bake']);
});

// A stub fs that records every write and rename, over a real temp dir.
function recordingFs() {
  const calls = [];
  const stub = {
    ...fs,
    writeFileSync: (f, ...rest) => { calls.push(['write', path.basename(f)]); return fs.writeFileSync(f, ...rest); },
    renameSync: (a, b) => { calls.push(['rename', path.basename(a), path.basename(b)]); return fs.renameSync(a, b); },
  };
  return { stub, calls };
}

test('a save goes through a temp file and rename', () => {
  const root = dir();
  const { stub, calls } = recordingFs();
  const s = createDecisionStore({ getProjectPath: () => root, fs: stub });
  s.ask({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] });
  const tmp = `decisions.json.${process.pid}.tmp`;
  assert.deepStrictEqual(calls, [['write', tmp], ['rename', tmp, 'decisions.json']]);
});

test('saving rules goes through a temp file and rename', () => {
  const root = dir();
  const { stub, calls } = recordingFs();
  const s = createDecisionStore({ getProjectPath: () => root, fs: stub });
  const d = s.ask({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }], tag: 'build' });
  calls.length = 0;
  s.answer(d.id, { optionId: '1', always: true });
  const tmp = `decision-rules.json.${process.pid}.tmp`;
  assert.ok(calls.some((c) => c[0] === 'rename' && c[2] === 'decision-rules.json'));
  assert.ok(!calls.some((c) => c[0] === 'write' && c[1] === 'decision-rules.json'));
  assert.ok(calls.some((c) => c[0] === 'write' && c[1] === tmp));
});

test('decisions: a corrupt file is kept aside and next stays above every kept id', () => {
  const root = dir();
  fs.mkdirSync(path.join(root, '.cortex'));
  fs.writeFileSync(path.join(root, '.cortex', 'decisions.json'), '{"next": 8, "items": [{"id": "D-7"}, {"id": "D-41"}, {"id": "D-5"');
  const lines = [];
  const s = createDecisionStore({ getProjectPath: () => root, log: (l) => lines.push(l) });
  assert.strictEqual(s.ask({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] }).id, 'D-42');
  const kept = fs.readdirSync(path.join(root, '.cortex')).filter((n) => n.startsWith('decisions.json.corrupt-'));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(lines.length, 1);
});

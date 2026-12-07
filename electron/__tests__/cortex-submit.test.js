'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPromptSubmitter, createHandshakeSubmitter, composerHasUnchangedDraft, submissionEvidence } = require('../cortex-submit');
const recorded = require('./fixtures/cortex/freebuff-recorded-trace.json');
const stuck = `${recorded.promptAtRetry}\r\n${recorded.handshakeEcho}`;

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const failures = [];
  const done = [];
  const submitted = [];
  const submit = createPromptSubmitter({
    write: (text) => writes.push(text),
    onFail: (detail) => failures.push(detail),
    onDone: () => done.push(true),
    onSubmitted: () => submitted.push(true),
  });
  return { submit, writes, failures, done, submitted };
}

test('typed text gets a separate Enter; a recorded unsent handshake gets one retry and ERROR', (t) => {
  const { submit, writes, failures, submitted } = setup(t);
  assert.strictEqual(submit.send('hello'), true);
  assert.deepStrictEqual(writes, ['hello']);

  t.mock.timers.tick(399);
  assert.deepStrictEqual(writes, ['hello']);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, ['hello', '\r']);
  assert.deepStrictEqual(submitted, [true], 'the clock hook fires when Enter is actually written');

  // Recorded placeholder plus handshake text still sitting in the Freebuff composer.
  submit.observe(stuck);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(failures, []);
  t.mock.timers.tick(999);
  assert.deepStrictEqual(writes, ['hello', '\r']);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(writes, ['hello', '\r', '\r']);
  assert.deepStrictEqual(submitted, [true], 'a retry Enter does not re-arm the clock');

  submit.observe(stuck);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(failures, ['prompt not submitted']);
  assert.strictEqual(submit.active(), false);
});

test('a returned composer or busy output confirms submission without a retry', (t) => {
  const { submit, writes, failures, done } = setup(t);
  submit.send('hello');
  t.mock.timers.tick(400);
  submit.observe(`${recorded.promptAtRetry}\r\nthinking`);
  assert.deepStrictEqual(done, [true]);
  assert.deepStrictEqual(failures, []);
  t.mock.timers.tick(6000);
  assert.deepStrictEqual(writes, ['hello', '\r']);
  assert.strictEqual(submit.active(), false);
});

test('output before Enter cannot confirm the prompt', (t) => {
  const { submit, failures } = setup(t);
  submit.send('hello');
  submit.observe(recorded.promptAtRetry);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  t.mock.timers.tick(1000);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(failures, ['prompt not submitted']);
});

test('rendered evidence distinguishes acceptance from a resize redraw and an echoed draft', () => {
  const accepted = {
    cols: 84, rows: 72,
    lines: ['Starting your model session… Your message is saved.'], text: '',
    composer: '', composerStart: -1, empty: false, busy: false, idle: false,
  };
  assert.strictEqual(submissionEvidence(accepted, 'hello'), 'accepted-message');
  assert.strictEqual(submissionEvidence({ ...accepted, lines: ['Session active'] }, 'hello'), 'composer-cleared');
  assert.strictEqual(submissionEvidence({ ...accepted, cols: 100, lines: ['Session active'] }, 'hello', { allowComposerCleared: false }), null);
  assert.strictEqual(submissionEvidence({ ...accepted, lines: [], composer: 'hello\nEnter a coding task or / for commands', composerStart: 58 }, 'hello'), null);
  assert.strictEqual(composerHasUnchangedDraft({ composer: 'hello\nEnter a coding task or / for commands', composerStart: 58 }, 'hello'), true);
  assert.strictEqual(composerHasUnchangedDraft({ composer: 'hello changed\nEnter a coding task or / for commands', composerStart: 58 }, 'hello'), false);
});

test('a screen-backed handshake becomes uncertain without failing and retries only an unchanged idle draft', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const failures = [];
  const accepted = [];
  const uncertain = [];
  const retries = [];
  const done = [];
  const submit = createHandshakeSubmitter({
    write: (text) => writes.push(text),
    onFail: (detail) => failures.push(detail),
    onAccepted: (evidence) => accepted.push(evidence),
    onUncertain: (reason) => uncertain.push(reason),
    onRetry: (reason) => retries.push(reason),
    onDone: () => done.push(true),
  });
  const draft = { lines: [], text: '', composerStart: 58, composer: 'hello\nEnter a coding task or / for commands', empty: false, busy: false, idle: false };

  submit.send('hello');
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(writes, ['hello', '\r'], 'a missing reply never adds a blind Enter');
  assert.deepStrictEqual(failures, [], 'missing evidence is uncertainty, not failure');
  assert.strictEqual(uncertain.length, 1);

  submit.observeScreen(draft);
  assert.deepStrictEqual(writes, ['hello', '\r', '\r'], 'the unchanged idle draft gets one retry');
  assert.strictEqual(retries.length, 1);

  submit.observeScreen({ ...draft, composer: 'hello changed\nEnter a coding task or / for commands' });
  assert.deepStrictEqual(writes, ['hello', '\r', '\r'], 'a user edit is never overwritten or submitted');

  submit.observeScreen({ lines: ['Starting your model session… Your message is saved.'], text: '', composer: '', composerStart: -1, empty: false, busy: false, idle: false });
  assert.deepStrictEqual(accepted, ['accepted-message']);
  assert.deepStrictEqual(done, [true]);
  assert.deepStrictEqual(failures, []);
});

test('a user edit before the retry keeps the handshake uncertain', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const failures = [];
  const submit = createHandshakeSubmitter({ write: (text) => writes.push(text), onFail: (detail) => failures.push(detail) });
  submit.send('hello');
  t.mock.timers.tick(400);
  t.mock.timers.tick(5000);
  submit.observeScreen({ lines: [], composer: 'hello changed\nEnter a coding task or / for commands', composerStart: 58, empty: false, busy: false, idle: false });
  assert.deepStrictEqual(writes, ['hello', '\r']);
  assert.deepStrictEqual(failures, []);
});

test('cancel clears the pending submission', (t) => {
  const { submit, writes, failures } = setup(t);
  submit.send('hello');
  submit.cancel();
  t.mock.timers.tick(12000);
  assert.deepStrictEqual(writes, ['hello']);
  assert.deepStrictEqual(failures, []);
});
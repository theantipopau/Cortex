'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { voiceIntent, isYes } = require('../voice-intent');

const d12 = { options: [{ id: 'go', label: 'Start run' }, { id: 'wait', label: 'Wait for the review' }, { id: 'hold', label: 'Hold' }], recommended: 'go' };
const onD12 = { kind: 'decision', id: 'D-12' };

test('acknowledge with a matter in focus acknowledges it', () => {
  for (const t of ['acknowledge', 'Acknowledged.', 'ok', 'Done', 'got it', 'Okay, thanks']) {
    assert.deepStrictEqual(voiceIntent(t, { kind: 'attention', id: 'a1' }), { kind: 'ack', id: 'a1' }, t);
  }
});

test('an option label with the decision in focus asks for confirmation', () => {
  assert.deepStrictEqual(voiceIntent('start run', onD12, d12), { kind: 'confirm', id: 'D-12', optionId: 'go', say: 'Start run, shall I?' });
  assert.strictEqual(voiceIntent('Go with wait for the review, please.', onD12, d12).optionId, 'wait');
});

test('option numbers and yes map to options', () => {
  assert.strictEqual(voiceIntent('option two', onD12, d12).optionId, 'wait');
  assert.strictEqual(voiceIntent('go with option 3', onD12, d12).optionId, 'hold');
  assert.strictEqual(voiceIntent('yes', onD12, d12).optionId, 'go', 'yes means the recommended option');
  assert.strictEqual(voiceIntent('go ahead', onD12, d12).optionId, 'go');
  assert.strictEqual(voiceIntent('option nine', onD12, d12).kind, 'message');
});

test('with no focus, or an unclear reply, the words go to Cortex as a message', () => {
  assert.deepStrictEqual(voiceIntent('start run', null, d12), { kind: 'message', text: 'start run' });
  assert.deepStrictEqual(voiceIntent('hold off on the commit', onD12, d12), { kind: 'message', text: 'hold off on the commit' });
  assert.strictEqual(voiceIntent('acknowledge', onD12, d12).kind, 'message', 'acknowledge does not answer a decision');
  assert.strictEqual(voiceIntent('start run', { kind: 'attention', id: 'a1' }).kind, 'message');
  assert.strictEqual(voiceIntent('   ', onD12, d12).kind, 'message');
});

test('isYes reads a spoken yes', () => {
  for (const t of ['yes', 'Yes please.', 'yeah', 'go ahead', 'do it']) assert.strictEqual(isYes(t), true, t);
  for (const t of ['no', 'not yet', 'yes no', 'hold on', '']) assert.strictEqual(isYes(t), false, t);
});

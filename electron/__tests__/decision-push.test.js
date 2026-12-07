'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { decisionPush, clearPush, DECIDE_RE } = require('../decision-push');

const d = { id: 'D-29', question: 'Commit the PIE evidence locally?', context: 'Docs/evidence/s116 secret path', recommended: '1', blocking: true,
  options: [{ id: '1', label: 'Commit locally' }, { id: '2', label: 'Run a full round first' }, { id: '3', label: 'Hold' }, { id: '4', label: 'Drop it' }] };

test('a decision push carries option buttons and the recommendation, never the context', () => {
  const p = decisionPush(d);
  assert.strictEqual(p.title, 'Cortex needs you (D-29)');
  assert.match(p.message, /Recommended: Commit locally/);
  assert.match(p.message, /More: 4\. Drop it/);
  assert.doesNotMatch(JSON.stringify(p), /secret path/);
  assert.deepStrictEqual(p.data.actions.map((a) => a.action), ['CORTEX_D-29_1', 'CORTEX_D-29_2', 'CORTEX_D-29_3']);
  assert.strictEqual(p.data.tag, 'cortex-D-29');
  assert.strictEqual(p.data.importance, 'high');
});

test('clear and decide helpers', () => {
  assert.deepStrictEqual(clearPush('D-29'), { title: 'Cortex', message: 'clear_notification', data: { tag: 'cortex-D-29' } });
  assert.deepStrictEqual('decide D-29 2'.match(DECIDE_RE).slice(1), ['D-29', '2']);
  assert.strictEqual(DECIDE_RE.test('decide D-29 2; rm -rf'), false);
});

test('Home Assistant decision push stops once a phone has Cortex alerts on', () => {
  const { haDecisionPush } = require('../decision-push');
  assert.deepStrictEqual(haDecisionPush(d, 0), decisionPush(d));
  assert.strictEqual(haDecisionPush(d, 1), null);
});

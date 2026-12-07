'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPhoneAlerts } = require('../phone-alerts');

const mk = () => { const sent = []; return { sent, a: createPhoneAlerts({ push: { notify: async (p) => { sent.push(p); } } }) }; };

test('a new decision alerts once; the same decision again does not', () => {
  const { a, sent } = mk();
  const d = { id: 'D-12', question: 'Start run?', state: 'open' };
  a.decisions([d]);
  a.decisions([d]);
  assert.deepStrictEqual(sent, [{ id: 'D-12', kind: 'decision', title: 'Start run?' }]);
  a.decisions([d, { id: 'D-13', question: 'Commit?' }]);
  assert.strictEqual(sent.length, 2);
});

test('only critical or action matters alert; a changed fingerprint alerts again; acknowledged ones do not', () => {
  const { a, sent } = mk();
  a.attention([
    { id: 'i', severity: 'info', title: 'fyi', fingerprint: '1', state: 'active' },
    { id: 'g', severity: 'degraded', title: 'slow', fingerprint: '1', state: 'active' },
    { id: 'c', severity: 'critical', title: 'Disk full', fingerprint: '1', state: 'active' },
    { id: 'k', severity: 'action', title: 'Seen', fingerprint: '1', state: 'acknowledged' },
  ]);
  assert.deepStrictEqual(sent, [{ id: 'c', kind: 'attention', title: 'Disk full' }]);
  a.attention([{ id: 'c', severity: 'critical', title: 'Disk full', fingerprint: '1', state: 'active' }]);
  assert.strictEqual(sent.length, 1);
  a.attention([{ id: 'c', severity: 'critical', title: 'Disk full again', fingerprint: '2', state: 'active' }]);
  assert.strictEqual(sent.length, 2);
});

test('every run end alerts with a fixed title, never the goal text', () => {
  const { a, sent } = mk();
  a.runEnded({ kind: 'done', message: 'Autopilot reached its time limit. Goal: "secret goal"' });
  a.runEnded({ kind: 'paused', message: 'Autopilot stopped: x' });
  assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(sent.map((s) => s.kind), ['run', 'run']);
  assert.notStrictEqual(sent[0].id, sent[1].id);
  assert.ok(!JSON.stringify(sent).includes('secret goal'));
});

test('remembered keys are bounded', () => {
  const { a, sent } = mk();
  for (let i = 0; i < 600; i++) a.decisions([{ id: `D-${i}`, question: 'q' }]);
  a.decisions([{ id: 'D-599', question: 'q' }]);
  assert.strictEqual(sent.length, 600);
  assert.ok(a._size() <= 500);
});

// 3.1.7 (R7): after a restart the first decisions change re-pushed every open decision.
test('seeded decisions and matters do not alert after a restart; new ones still do (R7)', () => {
  const { a, sent } = mk();
  a.seed({ decisions: [{ id: 'D-1', question: 'Old?', state: 'open' }],
    attention: [{ id: 'c', severity: 'critical', title: 'Disk', fingerprint: '1', state: 'active' }] });
  a.decisions([{ id: 'D-1', question: 'Old?', state: 'open' }, { id: 'D-2', question: 'New?', state: 'open' }]);
  a.attention([{ id: 'c', severity: 'critical', title: 'Disk', fingerprint: '1', state: 'active' }]);
  assert.deepStrictEqual(sent, [{ id: 'D-2', kind: 'decision', title: 'New?' }]);
  a.attention([{ id: 'c', severity: 'critical', title: 'Disk', fingerprint: '2', state: 'active' }]);
  assert.strictEqual(sent.length, 2, 'a changed fingerprint still alerts');
});

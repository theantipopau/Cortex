'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createJobNotifier } = require('../job-notify');

function fakeNotification(supported = true) {
  class N {
    static shown = [];
    static isSupported() { return supported; }
    constructor(opts) { this.opts = opts; this.handlers = {}; }
    on(ev, fn) { this.handlers[ev] = fn; }
    show() { N.shown.push(this); }
  }
  return N;
}
const job = (o = {}) => ({ id: 'aa', worker: 'freebuff', task: 'x'.repeat(200), state: 'running', ...o });

test('notifies once when a job reaches a final state: title worker + state, body first 80 chars', () => {
  const N = fakeNotification();
  const n = createJobNotifier({ Notification: N, labelOf: (id) => (id === 'freebuff' ? 'Freebuff' : id) });
  n(job()); n(job({ state: 'done' })); n(job({ state: 'done' }));
  assert.strictEqual(N.shown.length, 1);
  assert.deepStrictEqual([N.shown[0].opts.title, N.shown[0].opts.body], ['Freebuff job done', 'x'.repeat(80)]);
});
test('every final state notifies; queued and running do not', () => {
  const N = fakeNotification();
  const n = createJobNotifier({ Notification: N });
  ['queued', 'running'].forEach((state) => n(job({ state, id: state })));
  ['done', 'no_output', 'error', 'timeout', 'cancelled'].forEach((state) => n(job({ state, id: state })));
  assert.deepStrictEqual(N.shown.map((s) => s.opts.title), ['freebuff job done', 'freebuff job no_output', 'freebuff job error', 'freebuff job timeout', 'freebuff job cancelled']);
});
test('does nothing when Notification is unsupported; click calls onClick with the job id', () => {
  const off = fakeNotification(false);
  createJobNotifier({ Notification: off })(job({ state: 'done' }));
  assert.strictEqual(off.shown.length, 0);
  const N = fakeNotification();
  const ids = [];
  createJobNotifier({ Notification: N, onClick: (id) => ids.push(id) })(job({ state: 'done' }));
  N.shown[0].handlers.click();
  assert.deepStrictEqual(ids, ['aa']);
});

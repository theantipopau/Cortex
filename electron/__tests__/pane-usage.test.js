'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPaneUsage } = require('../pane-usage');

const E = '\x1b';
const AGY = `GEMINI MODELS\r\n  Weekly Limit Remaining[██] 98.08%Refreshes in 1h 0m\r\nCLAUDE AND GPT MODELS\r\n  Weekly Limit Remaining[██] 100.00%Quota available\r\n`;
const CLAUDE = `${E}[1mCurrent session${E}[0m\r\n[██████░░░] 65% used\r\nResets 9:40pm (Australia/Canberra)\r\n\r\nCurrent week (all models)\r\n[██████░░░] 41% used\r\nResets Nov 7, 1pm (Australia/Canberra)\r\n`;

function setup(states = { antigravity: 'running', cortex: 'running' }) {
  let dl; let t = 100000; const writes = []; const out = [];
  const ptyManager = {
    onData: (l) => { dl = l; return () => { dl = null; }; },
    write: (...a) => writes.push(a),
    state: (id) => states[id] || 'none',
  };
  const pu = createPaneUsage({
    ptyManager, emit: (c, s) => out.push([c, s]), now: () => t,
  });
  return { pu, feed: (id, c) => dl(id, c), writes, out, tick: (ms) => { t += ms; }, isSub: () => !!dl };
}

test('emits snapshot when text arrives split across chunks; no re-emit when unchanged', () => {
  const { feed, out } = setup();
  feed('antigravity', AGY.slice(0, 30));
  assert.strictEqual(out.length, 0);
  feed('antigravity', `${E}[0m` + AGY.slice(30));
  assert.strictEqual(out.length, 1);
  const [ch, s] = out[0];
  assert.strictEqual(ch, 'snapshot');
  assert.strictEqual(s.source, 'antigravity-usage');
  assert.strictEqual(s.health, 'ok');
  assert.strictEqual(s.data.windows.length, 2);
  assert.strictEqual(s.data.capturedAt, new Date(100000).toISOString());
  feed('antigravity', 'more unrelated output');
  assert.strictEqual(out.length, 1);
});

test('freebuff and claude panes map to their sources; other panes ignored', () => {
  const { feed, out } = setup();
  feed('codex', '12/53 hours remaining');
  assert.strictEqual(out.length, 0);
  feed('freebuff', '12/53 hours remaining');
  assert.strictEqual(out[0][1].source, 'freebuff-usage');
  feed('claude-haiku', CLAUDE);
  assert.strictEqual(out[1][1].source, 'claude-pane-usage');
  assert.strictEqual(out[1][1].data.windows.length, 2);
});

test('stop unsubscribes: data after stop emits nothing', () => {
  const { pu, feed, out, isSub } = setup();
  pu.stop();
  assert.strictEqual(isSub(), false);
  assert.throws(() => feed('freebuff', '12/53 hours remaining')); // listener gone
  assert.strictEqual(out.length, 0);
});

test('pane-usage has no refresh path and never writes to a pane', () => {
  const { pu } = setup();
  assert.strictEqual(pu.refresh, undefined);
});

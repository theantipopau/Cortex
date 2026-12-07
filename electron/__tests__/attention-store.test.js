'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createAttentionStore, registerAttentionIpc } = require('../attention-store');

const base = (over = {}) => ({
  id: 'stale:claude-week', kind: 'stale', severity: 'degraded', category: 'Usage',
  title: 'Claude week reading is stale', detail: 'Last saved 3h ago.', sourceId: 'claude-week',
  detectedAt: 1000, updatedAt: 1000, state: 'active',
  action: { label: 'Refresh usage', target: 'usage' }, fixHint: 'Refresh usage.',
  fingerprint: 'stale|1000', ...over,
});

function clock() {
  let at = 5000;
  return { now: () => at, tick: (ms = 1000) => { at += ms; } };
}

test('two subscribers receive the same count and revision', () => {
  const c = clock();
  const store = createAttentionStore({ now: c.now });
  const a = []; const b = [];
  store.subscribe((snap) => a.push(snap));
  store.subscribe((snap) => b.push(snap));
  c.tick();
  store.sync([base()]);
  assert.strictEqual(a.at(-1).revision, b.at(-1).revision);
  assert.strictEqual(a.at(-1).counts.active, 1);
  assert.deepStrictEqual(a.at(-1), b.at(-1));
});

test('desktop acknowledgement updates both subscribers and stays after a renderer reload', () => {
  const c = clock();
  const store = createAttentionStore({ now: c.now });
  const a = []; const b = [];
  store.sync([base()]);
  store.subscribe((snap) => a.push(snap));
  store.subscribe((snap) => b.push(snap));
  c.tick();
  const ack = store.acknowledge({ id: 'stale:claude-week', fingerprint: 'stale|1000' });
  assert.strictEqual(ack.counts.acknowledged, 1);
  assert.strictEqual(ack.counts.active, 0);
  assert.strictEqual(a.at(-1).revision, b.at(-1).revision);
  assert.strictEqual(b.at(-1).acknowledged['stale:claude-week'], 'stale|1000');
  // A fresh renderer asks for the snapshot; the app session still remembers it.
  assert.deepStrictEqual(store.snapshot(), b.at(-1));
});

test('a fingerprint change reactivates an acknowledged issue', () => {
  const c = clock();
  const store = createAttentionStore({ now: c.now });
  store.sync([base()]);
  store.acknowledge({ id: 'stale:claude-week', fingerprint: 'stale|1000' });
  c.tick();
  const next = store.sync([base({ detail: 'Last saved 4h ago.', fingerprint: 'stale|2000' })]);
  assert.strictEqual(next.counts.acknowledged, 0);
  assert.strictEqual(next.counts.active, 1);
  assert.strictEqual(next.items[0].fingerprint, 'stale|2000');
  assert.strictEqual(next.resolved[0].fingerprint, 'stale|1000');
});

test('resolved history keeps only the last 20 departures for this session', () => {
  const c = clock();
  const store = createAttentionStore({ now: c.now });
  for (let i = 0; i < 25; i += 1) {
    c.tick();
    store.sync([base({ id: `j${i}`, fingerprint: `fp${i}` })]);
  }
  c.tick();
  const empty = store.sync([]);
  assert.strictEqual(empty.resolved.length, 20);
  assert.strictEqual(empty.resolved[0].id, 'j24');
  assert.strictEqual(empty.resolved[19].id, 'j5');
});

test('wall projection exposes no actions, fix hints or mutation methods', () => {
  const store = createAttentionStore({ now: () => 5000 });
  store.sync([base(), base({ id: 'review:j1', fingerprint: 'review|1' })]);
  store.acknowledge({ id: 'review:j1', fingerprint: 'review|1' });
  const wall = store.wallSnapshot();
  assert.strictEqual(wall.readOnly, true);
  assert.strictEqual(wall.counts.active, 1);
  assert.strictEqual(wall.items.length, 1);
  assert.strictEqual('action' in wall.items[0], false);
  assert.strictEqual('fixHint' in wall.items[0], false);
  assert.strictEqual(typeof store.acknowledge, 'function');
  assert.strictEqual(wall.acknowledge, undefined);
});

test('IPC validates trust and shapes, and reachable acknowledgement preserves the condition', () => {
  const handlers = {};
  const store = createAttentionStore({ now: () => 5000 });
  registerAttentionIpc({
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    store, isTrustedSender: (e) => e.trusted !== false,
  });
  assert.strictEqual(handlers['attention:sync']({ trusted: false }, [base()]), null);
  const synced = handlers['attention:sync']({}, [base()]);
  assert.strictEqual(synced.counts.active, 1);
  assert.strictEqual(handlers['attention:ack']({}, { id: 'stale:claude-week' }), null);
  const acked = handlers['attention:ack']({}, { id: 'stale:claude-week', fingerprint: 'stale|1000' });
  assert.strictEqual(acked.items[0].state, 'acknowledged');
  assert.strictEqual(acked.items[0].title, 'Claude week reading is stale');
  const wall = handlers['attention:wall']({});
  assert.strictEqual(wall.items.length, 0);
  assert.strictEqual(handlers['attention:wall']({ trusted: false }), null);
});

test('connector actions keep the connector target', () => {
  const store = createAttentionStore({ now: () => 5000 });
  const synced = store.sync([base({
    id: 'connector:claude', kind: 'connector', category: 'Connectors',
    action: { label: 'Configure', target: 'connector' }, fingerprint: 'connector|claude',
  })]);
  assert.deepStrictEqual(synced.items[0].action, { label: 'Configure', target: 'connector' });
});

test('same-fingerprint refreshes keep an acknowledgement without bumping the revision', () => {
  const c = clock();
  const store = createAttentionStore({ now: c.now });
  const first = store.sync([base()]);
  const acked = store.acknowledge({ id: 'stale:claude-week', fingerprint: 'stale|1000' });
  c.tick();
  const refreshed = store.sync([base({ detail: 'Last saved 4h ago.' })]);
  assert.strictEqual(refreshed.revision, acked.revision);
  assert.strictEqual(first.revision + 1, acked.revision);
  assert.strictEqual(refreshed.items[0].state, 'acknowledged');
  assert.strictEqual(refreshed.items[0].detail, 'Last saved 4h ago.');
});

test('an acknowledgement survives a restart until its fingerprint changes', () => {
  let disk = null;
  const ackStore = { get: () => disk, set: (v) => { disk = v; } };
  const item = { id: 'worker:codex', kind: 'worker', severity: 'action', title: 'Codex is unavailable', fingerprint: 'worker|off|missing', action: { target: 'worker' } };
  const first = createAttentionStore({ ackStore });
  first.sync([item]);
  first.acknowledge({ id: item.id, fingerprint: item.fingerprint });
  const second = createAttentionStore({ ackStore });
  assert.strictEqual(second.sync([item]).items[0].state, 'acknowledged');
  const third = createAttentionStore({ ackStore });
  assert.strictEqual(third.sync([{ ...item, fingerprint: 'worker|off|other' }]).items[0].state, 'active');
  second.reactivate();
  assert.strictEqual(createAttentionStore({ ackStore }).sync([item]).items[0].state, 'active');
});

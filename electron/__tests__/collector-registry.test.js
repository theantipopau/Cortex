'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRegistry } = require('../collectors/registry.js');

test('a collector whose start throws yields a no-data snapshot while others still emit', async () => {
  const emitted = [];
  const emit = (s) => emitted.push(s);

  const broken = {
    id: 'broken',
    start() {
      throw new Error('boom');
    },
  };
  const healthy = {
    id: 'healthy',
    async start(emitFn) {
      emitFn({ source: 'healthy', health: 'ok', at: 1, data: { n: 1 } });
      return () => {};
    },
  };
  const rejecting = {
    id: 'rejecting',
    start() {
      return Promise.reject(new Error('nope'));
    },
  };

  const registry = createRegistry([broken, healthy, rejecting], emit);
  await registry.startAll();

  const broke = emitted.find((s) => s.source === 'broken');
  assert.ok(broke, 'expected a snapshot for the throwing collector');
  assert.equal(broke.health, 'no-data');
  assert.equal(typeof broke.at, 'number');
  assert.ok(
    emitted.some((s) => s.source === 'healthy' && s.health === 'ok'),
    'healthy collector should still emit'
  );
  const rej = emitted.find((s) => s.source === 'rejecting');
  assert.ok(rej, 'expected a snapshot for the rejecting collector');
  assert.equal(rej.health, 'no-data');
  registry.stopAll();
});

test('stopAll calls every returned stop function, tolerating one that throws', async () => {
  const calls = [];
  const make = (id, stopImpl) => ({
    id,
    async start() {
      return () => {
        calls.push(id);
        if (stopImpl) stopImpl();
      };
    },
  });

  const registry = createRegistry(
    [
      make('a'),
      make('b', () => {
        throw new Error('stop failed');
      }),
      make('c'),
    ],
    () => {}
  );
  await registry.startAll();
  assert.doesNotThrow(() => registry.stopAll());
  assert.deepEqual(calls.sort(), ['a', 'b', 'c']);
});

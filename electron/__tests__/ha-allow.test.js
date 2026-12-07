'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createHaAllow } = require('../ha-allow');

test('only the Home Assistant host (resolved, IPv4-mapped or not) and this PC get in', async () => {
  let lookups = 0;
  const allow = createHaAllow({
    getUrl: () => 'http://homeassistant.local:8123',
    lookup: async (host) => { lookups++; assert.strictEqual(host, 'homeassistant.local'); return [{ address: '192.168.50.20', family: 4 }]; },
  });
  assert.strictEqual(await allow('192.168.50.20'), true);
  assert.strictEqual(await allow('::ffff:192.168.50.20'), true);
  assert.strictEqual(await allow('127.0.0.1'), true);
  assert.strictEqual(await allow('192.168.50.21'), false);
  assert.strictEqual(lookups, 1, 'cached');
});

test('no Home Assistant link, or a failed lookup, lets only this PC in', async () => {
  const none = createHaAllow({ getUrl: () => null, lookup: async () => { throw new Error('no'); } });
  assert.strictEqual(await none('192.168.50.20'), false);
  assert.strictEqual(await none('::1'), true);
  const down = createHaAllow({ getUrl: () => 'http://ha.home.arpa:8123', lookup: async () => { throw new Error('ENOTFOUND'); } });
  assert.strictEqual(await down('192.168.50.20'), false);
  const ip = createHaAllow({ getUrl: () => 'http://192.168.50.20:8123', lookup: async (h) => [{ address: h, family: 4 }] });
  assert.strictEqual(await ip('192.168.50.20'), true);
});

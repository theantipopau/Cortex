'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { configureDebugPort } = require('../debug-port');

function appWith(initial = {}) {
  const switches = new Map(Object.entries(initial));
  return {
    switches,
    commandLine: {
      hasSwitch: (name) => switches.has(name),
      getSwitchValue: (name) => switches.get(name) || '',
      appendSwitch: (name, value) => switches.set(name, value),
      removeSwitch: (name) => switches.delete(name),
    },
  };
}

test('does not enable debugging by default and removes externally supplied switches', () => {
  const app = appWith({ 'remote-debugging-port': '9222', 'remote-debugging-address': '0.0.0.0', inspect: '9229' });
  assert.strictEqual(configureDebugPort(app, {}), null);
  assert.deepStrictEqual([...app.switches.keys()], []);
});

test('enables the requested port on loopback only', () => {
  const app = appWith({ 'remote-debugging-address': '0.0.0.0' });
  assert.strictEqual(configureDebugPort(app, { OVERLAY_DEBUG_PORT: '9222' }), 9222);
  assert.strictEqual(app.switches.get('remote-debugging-port'), '9222');
  assert.strictEqual(app.switches.get('remote-debugging-address'), '127.0.0.1');
  assert.strictEqual(app.switches.has('inspect'), false);
});

test('ignores invalid or out-of-range ports', () => {
  for (const value of ['', '0', '80', '65536', 'nope', '9222.5']) {
    const app = appWith();
    assert.strictEqual(configureDebugPort(app, { OVERLAY_DEBUG_PORT: value }), null);
    assert.strictEqual(app.switches.size, 0);
  }
});
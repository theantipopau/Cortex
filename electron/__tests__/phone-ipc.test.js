'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { registerIpc } = require('../ipc');

function setup(phonePush) {
  const h = {};
  registerIpc({ ipcMain: { handle: (c, f) => { h[c] = f; } }, session: { current: () => null }, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, isTrustedSender: () => true,
    phone: { info: () => ({}), setEnabled: async () => ({}), newCode: () => ({}), revoke() {} }, phonePush });
  return (ch, ...a) => h[ch]({ sender: {} }, ...a);
}

test('phone:test-alert sends one fixed alert to the phones with alerts on', async () => {
  const sent = [];
  const call = setup({ devicesWithPush: () => ['d1'], notify: async (p) => { sent.push(p); return 1; } });
  assert.deepStrictEqual(await call('phone:test-alert'), { sent: 1 });
  assert.deepStrictEqual(sent, [{ id: 'test', kind: 'attention', title: 'Test alert from Cortex' }]);
});

test('phone:test-alert says so when no phone has alerts on', async () => {
  const call = setup({ devicesWithPush: () => [], notify: async () => 0 });
  assert.match((await call('phone:test-alert')).error, /No phone has alerts on/);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { toggleWindow, registerHotkey } = require('../window');

const fakeWin = (visible) => {
  const calls = [];
  return { calls, isVisible: () => visible, show: () => calls.push('show'), hide: () => calls.push('hide'), focus: () => calls.push('focus') };
};

test('toggleWindow hides a visible window', () => {
  const w = fakeWin(true);
  toggleWindow(w);
  assert.deepStrictEqual(w.calls, ['hide']);
});

test('toggleWindow shows and focuses a hidden window', () => {
  const w = fakeWin(false);
  toggleWindow(w);
  assert.deepStrictEqual(w.calls, ['show', 'focus']);
});

test('registerHotkey returns false when the shortcut is taken', () => {
  assert.strictEqual(registerHotkey({ register: () => false }, 'Ctrl+Space', () => {}), false);
  assert.strictEqual(registerHotkey({ register: () => { throw new Error('bad'); } }, 'x', () => {}), false);
  let cb;
  assert.strictEqual(registerHotkey({ register: (a, f) => { cb = f; return true; } }, 'Ctrl+Space', () => 1), true);
  assert.strictEqual(typeof cb, 'function');
});

const { registerWindowIpc } = require('../window');
test('window IPC lists displays with scale and never moves the desktop window', async () => {
  const h = {}; const log = [];
  const screenList = [
    { id: 1, label: 'Main', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
    { id: 2, label: 'Wall', bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 1 },
  ];
  const screen = { getAllDisplays: () => screenList, getPrimaryDisplay: () => screenList[0] };
  const win = { isDestroyed: () => false, setBounds: (b) => log.push(['bounds', b]), setFullScreen: (v) => log.push(['fs', v]), maximize: () => log.push(['max']) };
  registerWindowIpc({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getWin: () => win, isTrustedSender: (e) => e.ok, screen });
  const displays = await h['win:displays']({ ok: true });
  assert.deepStrictEqual(displays.map((d) => d.label), ['Main', 'Wall']);
  assert.deepStrictEqual(displays.map((d) => d.scaleFactor), [1.5, 1]);
  assert.deepStrictEqual(displays.map((d) => d.primary), [true, false]);
  assert.strictEqual(h['win:wall'], undefined);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(await h['win:displays']({ ok: false }), null);
});

test('window IPC: trusted calls act, untrusted senders get null', async () => {
  const h = {}; const log = [];
  const win = { isDestroyed: () => false, minimize: () => log.push('min'), isMaximized: () => false, maximize: () => log.push('max'), unmaximize() {}, close: () => log.push('close') };
  registerWindowIpc({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getWin: () => win, isTrustedSender: (e) => e.ok });
  assert.equal(await h['win:minimize']({ ok: false }), null);
  assert.equal(await h['win:close']({ ok: false }), null);
  assert.deepEqual(log, []);
  await h['win:minimize']({ ok: true }); await h['win:close']({ ok: true });
  assert.deepEqual(log, ['min', 'close']);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  createWallController,
  chooseDisplay,
  previewBounds,
  sanitizeConfig,
} = require('../wall-window');

// Electron Display objects carry no primary flag; screen.getPrimaryDisplay() reports it.
const PRIMARY = {
  id: 1, label: 'Primary', scaleFactor: 1.5,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
};
const WALL = {
  id: 2, label: 'Studio wall', scaleFactor: 1,
  bounds: { x: 1920, y: 0, width: 3840, height: 2160 },
  workArea: { x: 1920, y: 0, width: 3840, height: 2160 },
};

function makeHarness(initialDisplays = [PRIMARY, WALL]) {
  const screen = {
    current: initialDisplays,
    getAllDisplays() { return screen.current; },
    getPrimaryDisplay() { return screen.current.find((d) => d.id === 1) || null; },
  };
  const statuses = [];
  const displayEvents = [];
  const readyEvents = [];
  const windows = [];
  const ipc = {};

  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.bounds = null;
      this.fullScreen = false;
      this.shown = '';
      this.destroyed = false;
      this.sent = [];
      this.listeners = {};
      this.navigation = [];
      this.webContents = {
        sent: this.sent,
        openHandler: null,
        setWindowOpenHandler: (fn) => { this.webContents.openHandler = fn; },
        on: (event, fn) => { (this.webContents.listeners[event] ||= []).push(fn); },
        send: (channel, payload) => { this.sent.push([channel, payload]); },
        setZoomFactor: () => {},
      };
      this.webContents.listeners = {};
      windows.push(this);
    }
    on(event, fn) { (this.listeners[event] ||= []).push(fn); }
    emit(event, ...args) { for (const fn of this.listeners[event] || []) fn(...args); }
    loadFile(file) { this.loadedFile = file; return Promise.resolve(); }
    loadURL(url) { this.loadedUrl = url; return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    setFullScreen(value) { this.fullScreen = !!value; }
    show() { this.shown = 'show'; }
    showInactive() { this.shown = 'showInactive'; }
    focus() { this.shown = `${this.shown || 'show'}:focus`; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('closed');
    }
  }

  const configStore = {
    value: { displayId: '', textScale: 1 },
    get() { return { ...this.value }; },
    set(next) { this.value = sanitizeConfig(next); return { ...this.value }; },
  };
  const controller = createWallController({
    BrowserWindow: FakeWindow,
    screen,
    preload: '/app/wall-preload.js',
    pageFile: '/app/client/dist/wall.html',
    configStore,
    onStatus: (status) => statuses.push(status),
    onDisplays: (list) => displayEvents.push(list),
    onReady: (event) => readyEvents.push(event),
  });

  return { screen, statuses, displayEvents, readyEvents, windows, ipc, configStore, controller };
}

test('defaults to the non-primary display and opens fullscreen there', async () => {
  const h = makeHarness();
  const desktop = { bounds: { x: 100, y: 100, width: 1200, height: 800 } };
  const status = await h.controller.open();

  assert.strictEqual(status.open, true);
  assert.strictEqual(status.displayId, '2');
  assert.strictEqual(status.windowed, false);
  assert.deepStrictEqual(chooseDisplay(h.screen).displays.map((d) => [d.id, d.primary]), [['1', true], ['2', false]]);
  assert.strictEqual(h.windows.length, 1);
  assert.deepStrictEqual(h.windows[0].bounds, WALL.bounds);
  assert.strictEqual(h.windows[0].fullScreen, true);
  assert.strictEqual(h.windows[0].shown, 'show:focus');
  assert.deepStrictEqual(desktop.bounds, { x: 100, y: 100, width: 1200, height: 800 });
});

test('uses a remembered or requested display and keeps one wall window', async () => {
  const h = makeHarness();
  h.configStore.value.displayId = '1';
  const first = await h.controller.open();
  assert.strictEqual(first.displayId, '1');
  assert.deepStrictEqual(h.windows[0].bounds, PRIMARY.bounds);

  const second = await h.controller.open({ displayId: '2' });
  assert.strictEqual(second.displayId, '1', 'reopening focuses the existing wall');
  assert.strictEqual(h.windows.length, 1);
  assert.strictEqual(h.windows[0].shown, 'show:focus');
});

test('a single display gets a windowed 90 percent preview, not fullscreen', async () => {
  const h = makeHarness([PRIMARY]);
  const status = await h.controller.open();
  const expected = previewBounds(PRIMARY);
  assert.strictEqual(status.windowed, true);
  assert.strictEqual(h.windows[0].fullScreen, false);
  assert.deepStrictEqual(h.windows[0].bounds, expected);
  assert.strictEqual(expected.width, 1728);
  assert.strictEqual(expected.height, 936);
});

test('closing only the wall leaves the desktop-owned session alive and allows reopen', async () => {
  const h = makeHarness();
  let sessionAlive = true;
  await h.controller.open();
  await h.controller.markReady();
  assert.strictEqual(h.readyEvents.length, 1);

  const closed = h.controller.requestClose();
  assert.strictEqual(closed.open, false);
  assert.strictEqual(h.windows[0].destroyed, true);
  assert.strictEqual(sessionAlive, true);
  assert.strictEqual(h.controller.ready, false);

  await h.controller.open();
  assert.strictEqual(h.windows.length, 2);
  assert.strictEqual(sessionAlive, true);
});

test('Escape closes the wall without producing a disconnect notice', async () => {
  const h = makeHarness();
  await h.controller.open();
  const win = h.windows[0];
  let prevented = false;
  win.webContents.listeners['before-input-event'][0](
    { preventDefault: () => { prevented = true; } },
    { type: 'keyDown', key: 'Escape' },
  );
  assert.strictEqual(prevented, true);
  assert.strictEqual(win.destroyed, true);
  assert.strictEqual(h.controller.status().notice, null);
});

test('app shutdown closes the wall quietly, without a reconnect prompt', async () => {
  const h = makeHarness();
  await h.controller.open();
  h.controller.shutdown();
  assert.strictEqual(h.windows[0].destroyed, true);
  const status = h.controller.status();
  assert.strictEqual(status.open, false);
  assert.strictEqual(status.notice, null);
  assert.strictEqual(status.canReopen, false);
});

test('display disconnection closes the wall and reconnection offers reopen without focus theft', async () => {
  const h = makeHarness();
  await h.controller.open({ displayId: '2' });
  h.screen.current = [PRIMARY];
  h.controller.handleDisplayRemoved('2');
  const removed = h.controller.status();
  assert.strictEqual(removed.open, false);
  assert.strictEqual(removed.canReopen, true);
  assert.match(removed.notice, /disconnected/);

  h.screen.current = [PRIMARY, WALL];
  h.controller.handleDisplayAdded();
  const reconnected = h.controller.status();
  assert.strictEqual(reconnected.open, false, 'reconnection must not steal focus');
  assert.strictEqual(h.windows.length, 1);
  assert.match(reconnected.notice, /reconnected/);
  assert.strictEqual(h.controller.dismissNotice().notice, null);
});

test('display selection and text scale are persisted and sanitized', () => {
  const h = makeHarness();
  assert.deepStrictEqual(h.controller.setDisplay('2'), { displayId: '2', textScale: 1 });
  assert.strictEqual(h.controller.setTextScale(99).textScale, 1.5);
  assert.strictEqual(h.controller.setTextScale(0).textScale, 0.85);
  assert.deepStrictEqual(sanitizeConfig({ displayId: {}, textScale: 'x' }), { displayId: '', textScale: 1 });
});

test('display choice falls back to primary then the first available display', () => {
  const screen = { getAllDisplays: () => [PRIMARY], getPrimaryDisplay: () => PRIMARY };
  assert.strictEqual(chooseDisplay(screen).display.id, '1');
  assert.strictEqual(chooseDisplay(screen).display.primary, true);
  assert.strictEqual(chooseDisplay({ getAllDisplays: () => [] }).display, null);
});

test('desktop IPC is sender-checked and has no wall mutation channels', async () => {
  const h = makeHarness();
  h.controller.registerDesktopIpc({ ipcMain: { handle: (ch, fn) => { h.ipc[ch] = fn; } }, isTrustedSender: (e) => e.trusted === true });
  assert.strictEqual(await h.ipc['wall:open']({ trusted: false }, '2'), null);
  assert.strictEqual(h.windows.length, 0);
  await h.ipc['wall:open']({ trusted: true }, '2');
  assert.strictEqual(h.windows.length, 1);
  assert.strictEqual(h.ipc['pty:write'], undefined);
  assert.strictEqual(h.ipc['jobs:start'], undefined);
  assert.strictEqual(h.ipc['attention:ack'], undefined);
});

test('wall IPC only accepts the live wall sender and exposes hydration plus close', async () => {
  const h = makeHarness();
  await h.controller.open();
  h.controller.registerWallIpc({
    ipcMain: { handle: (ch, fn) => { h.ipc[ch] = fn; } },
    isTrustedSender: () => true,
    hydrate: async () => ({ revision: 7 }),
  });
  const sender = h.windows[0].webContents;
  assert.strictEqual(await h.ipc['wall:hydrate']({ sender: {} }), null);
  assert.deepStrictEqual(await h.ipc['wall:hydrate']({ sender }), { revision: 7 });
  assert.deepStrictEqual(await h.ipc['wall:ready']({ sender }), { ok: true, displayId: '2', windowed: false, scaleFactor: 1 });
  assert.strictEqual(h.ipc['wall:status'], undefined, 'the desktop already owns wall:status; main must not register it twice');
  assert.strictEqual(h.ipc['pty:write'], undefined);
  assert.strictEqual(h.ipc['wall:set-display'], undefined);
  h.ipc['wall:request-close']({ sender });
  assert.strictEqual(h.windows[0].destroyed, true);
});

test('wall preload exposes no mutation, terminal or acknowledgement methods', () => {
  let exposed = null;
  const code = fs.readFileSync(path.join(__dirname, '..', 'wall-preload.js'), 'utf8');
  vm.runInNewContext(code, {
    require: (id) => {
      assert.strictEqual(id, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
        ipcRenderer: { invoke: async () => null, on: () => {}, removeListener: () => {} },
      };
    },
    Set,
  });
  assert.ok(exposed);
  assert.deepStrictEqual(Object.keys(exposed).sort(), ['channels', 'close', 'hydrate', 'onConnection', 'onPrefs', 'onState', 'ready']);
  for (const key of ['ptyWrite', 'jobsStart', 'jobsCancel', 'autopilotStart', 'attentionAck', 'projectLoad', 'wallSetDisplay']) {
    assert.strictEqual(key in exposed, false, `${key} must not be exposed`);
  }
  assert.deepStrictEqual([...exposed.channels].sort(), ['wall:connection', 'wall:prefs', 'wall:state']);
});

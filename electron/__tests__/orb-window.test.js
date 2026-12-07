'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { orbState } = require('../orb-window');

test('the orb shows decisions first, then voice, pause, work and idle', () => {
  assert.strictEqual(orbState({ decisions: 2, running: 3 }).key, 'needs');
  assert.strictEqual(orbState({ decisions: 2 }).count, 2);
  assert.strictEqual(orbState({ decisions: 1, voice: 'listening' }).key, 'listening');
  assert.strictEqual(orbState({ paused: true, running: 1 }).key, 'paused');
  assert.match(orbState({ running: 1, queued: 2 }).detail, /1 running, 2 queued/);
  assert.strictEqual(orbState({}).key, 'idle');
});

test('the orb hides while the Cortex window has focus and returns when it loses it', () => {
  const { createOrbWindow } = require('../orb-window');
  const log = [];
  let readyCb = null;
  class FakeWin {
    constructor() { this.webContents = { executeJavaScript: async () => {}, setWindowOpenHandler() {}, on() {} }; }
    setAlwaysOnTop() {} on() {} loadURL() { return Promise.resolve(); } isDestroyed() { return false; }
    once(ev, cb) { if (ev === 'ready-to-show') readyCb = cb; }
    showInactive() { log.push('show'); } hide() { log.push('hide'); } destroy() {}
  }
  const orb = createOrbWindow({ BrowserWindow: FakeWin, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
    store: { get: () => ({}), set() {} }, getFacts: () => ({}), onOpen() {}, intervalMs: 1e9 });
  orb.setAppFocused(true);
  orb.start();
  readyCb();
  assert.deepStrictEqual(log, []); // started behind a focused app: stays hidden
  orb.setAppFocused(false);
  orb.setAppFocused(true);
  assert.deepStrictEqual(log, ['show', 'hide']);
  orb.hide();
});

test('the orb stays hidden while it would cover a visible Cortex window, and shows when the app is minimised or clear of it', () => {
  const { createOrbWindow } = require('../orb-window');
  const log = [];
  let readyCb = null;
  let at = [732, 532];
  class FakeWin {
    constructor(o) { at = [o.x, o.y]; this.webContents = { executeJavaScript: async () => {}, setWindowOpenHandler() {}, on() {} }; }
    setAlwaysOnTop() {} on() {} loadURL() { return Promise.resolve(); } isDestroyed() { return false; }
    once(ev, cb) { if (ev === 'ready-to-show') readyCb = cb; }
    getPosition() { return at; } getSize() { return [44, 44]; }
    showInactive() { log.push('show'); } hide() { log.push('hide'); } isVisible() { return log[log.length - 1] === 'show'; } destroy() {}
  }
  // A maximised Cortex window fills the work area, so the default corner sits on top of it (30 Nov: over the chat's Send button).
  let app = { x: 0, y: 0, width: 800, height: 600 };
  const orb = createOrbWindow({ BrowserWindow: FakeWin, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
    store: { get: () => ({}), set() {} }, getFacts: () => ({}), onOpen() {}, intervalMs: 1e9, getAppBounds: () => app });
  orb.start();
  readyCb();
  assert.deepStrictEqual(log, [], 'unfocused but on top of the visible app: hidden');
  app = null; // minimised or hidden to the tray
  orb.appChanged();
  assert.deepStrictEqual(log, ['show']);
  app = { x: 0, y: 0, width: 400, height: 300 }; // restored small, away from the orb
  orb.appChanged();
  assert.deepStrictEqual(log, ['show'], 'clear of the app: stays');
  app = { x: 0, y: 0, width: 800, height: 600 };
  orb.appChanged();
  assert.deepStrictEqual(log, ['show', 'hide']);
  orb.hide();
});

test('the orb carries the Cortex mark and the look colours (3.1.6)', () => {
  const { PAGE, orbState } = require('../orb-window');
  assert.match(PAGE, /<svg[^>]*aria-label="Cortex"/);
  assert.match(PAGE, /stop-color="#a78bfa"[\s\S]*stop-color="#5eead4"/);
  assert.strictEqual((PAGE.match(/data-part="team"/g) || []).length, 4);
  assert.strictEqual(orbState({ running: 1 }).color, '#5eead4'); // live work is mint
  assert.strictEqual(orbState({}).color, '#5c6878'); // idle is the off grey
  assert.doesNotMatch(PAGE + JSON.stringify(orbState({ running: 1 })), /#2ee6c5/i);
});

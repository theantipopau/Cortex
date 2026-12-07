'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');
const { fileStore } = require('./home-assistant');

const MIN_TEXT_SCALE = 0.85;
const MAX_TEXT_SCALE = 1.5;
const DEFAULT_TEXT_SCALE = 1;
const PREVIEW_RATIO = 0.9;

const clampScale = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TEXT_SCALE;
  return Math.round(Math.min(MAX_TEXT_SCALE, Math.max(MIN_TEXT_SCALE, n)) * 100) / 100;
};

const cleanId = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 80) : '');

function sanitizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    displayId: cleanId(source.displayId),
    textScale: clampScale(source.textScale),
  };
}

function createWallConfigStore({ file, fs = nodeFs }) {
  const store = fileStore({ file, fs });
  return {
    get() { return sanitizeConfig(store.get()); },
    set(next) { const clean = sanitizeConfig(next); store.set(clean); return clean; },
  };
}

function displaySummary(display, index = 0, primary = false) {
  const bounds = display && display.bounds && typeof display.bounds === 'object' ? display.bounds : {};
  const workArea = display && display.workArea && typeof display.workArea === 'object' ? display.workArea : bounds;
  const scaleFactor = Number(display && display.scaleFactor);
  return {
    id: cleanId(display && display.id),
    label: typeof (display && display.label) === 'string' && display.label.trim()
      ? display.label.trim() : `Display ${index + 1}`,
    primary: !!primary,
    width: Number.isFinite(bounds.width) ? Math.max(0, bounds.width) : 0,
    height: Number.isFinite(bounds.height) ? Math.max(0, bounds.height) : 0,
    scaleFactor: Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1,
    bounds: { x: Number(bounds.x) || 0, y: Number(bounds.y) || 0, width: Math.max(0, Number(bounds.width) || 0), height: Math.max(0, Number(bounds.height) || 0) },
    workArea: { x: Number(workArea.x) || 0, y: Number(workArea.y) || 0, width: Math.max(0, Number(workArea.width) || 0), height: Math.max(0, Number(workArea.height) || 0) },
  };
}

function listedDisplays(screen) {
  try {
    if (!screen || typeof screen.getAllDisplays !== 'function') return [];
    // Electron Display objects do not expose a primary flag; compare ids with
    // screen.getPrimaryDisplay() instead of treating every display as secondary.
    const primary = typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
    const primaryId = primary ? cleanId(primary.id) : '';
    return screen.getAllDisplays().map((display, index) => displaySummary(
      display,
      index,
      primaryId ? cleanId(display && display.id) === primaryId : !!(display && display.primary),
    ));
  } catch { return []; }
}

/** Requested id, then remembered id, then a non-primary display, then primary. */
function chooseDisplay(screen, requestedId = '', rememberedId = '') {
  const displays = listedDisplays(screen);
  if (!displays.length) return { displays, display: null };
  const wanted = cleanId(requestedId) || cleanId(rememberedId);
  const selected = (wanted && displays.find((d) => d.id === wanted))
    || displays.find((d) => !d.primary)
    || displays.find((d) => d.primary)
    || displays[0];
  return { displays, display: selected };
}

function previewBounds(display) {
  if (!display) return { x: 40, y: 40, width: 1280, height: 720 };
  const area = display.workArea && display.workArea.width > 0 ? display.workArea : display.bounds;
  const width = Math.max(320, Math.min(area.width, Math.round(area.width * PREVIEW_RATIO)));
  const height = Math.max(240, Math.min(area.height, Math.round(area.height * PREVIEW_RATIO)));
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}

/**
 * Owns the one read-only wall window. It never touches the desktop BrowserWindow,
 * the pty manager, jobs, collectors or the attention store.
 */
function createWallController({
  BrowserWindow,
  screen,
  preload,
  pageFile,
  devUrl = '',
  configStore,
  onStatus = () => {},
  onDisplays = () => {},
  onReady = () => {},
  app = null,
}) {
  let win = null;
  let wallDisplayId = null;
  let windowed = false;
  let scaleFactor = 1;
  let notice = null;
  let canReopen = false;
  let removedDisplayId = '';
  let ready = false;
  let closingReason = '';
  let shown = false;
  const config = () => configStore.get();

  function status() {
    const displays = listedDisplays(screen);
    const display = displays.find((d) => d.id === wallDisplayId) || null;
    return {
      open: !!win && !win.isDestroyed(),
      displayId: wallDisplayId,
      displayLabel: display ? display.label : null,
      displayCount: displays.length,
      windowed,
      scaleFactor,
      notice,
      canReopen,
      config: config(),
    };
  }

  function emitStatus() {
    try { onStatus(status()); } catch { /* desktop notice is best effort */ }
  }

  function emitDisplays() {
    try { onDisplays(listedDisplays(screen)); } catch { /* display refresh is best effort */ }
  }

  function emitPrefs() {
    if (!win || win.isDestroyed() || !ready) return;
    try { win.webContents.send('wall:prefs', config()); } catch { /* window is going away */ }
  }

  function guard(event, url) {
    let allowed = false;
    try {
      if (devUrl) allowed = new URL(url).origin === new URL(devUrl).origin;
      else allowed = String(url).split(/[?#]/)[0] === new URL(`file:///${String(pageFile).replace(/\\/g, '/')}`).href;
    } catch { allowed = false; }
    if (!allowed) event.preventDefault();
  }

  function applyDisplayBounds(display) {
    if (!win || win.isDestroyed() || !display) return;
    const bounds = windowed ? previewBounds(display) : display.bounds;
    try { win.setBounds(bounds); } catch { /* keep current bounds */ }
    if (!windowed) {
      try { win.setFullScreen(true); } catch { /* caller falls back to the display-sized window */ }
    }
  }

  function finishShow(activate) {
    if (!win || win.isDestroyed() || shown) return;
    shown = true;
    if (activate) {
      try { win.show(); win.focus(); } catch { /* window is going away */ }
    } else {
      try { win.showInactive(); } catch { try { win.show(); } catch { /* window is going away */ } }
    }
  }

  async function open({ displayId = '', activate = true } = {}) {
    if (win && !win.isDestroyed()) {
      try { win.show(); if (activate) win.focus(); } catch { /* window is going away */ }
      notice = null;
      canReopen = false;
      removedDisplayId = '';
      emitStatus();
      return status();
    }
    const selected = chooseDisplay(screen, displayId, config().displayId);
    const display = selected.display;
    if (!display) {
      notice = 'No display is available for the wall window.';
      canReopen = false;
      emitStatus();
      return status();
    }
    wallDisplayId = display.id;
    windowed = selected.displays.length < 2;
    scaleFactor = display.scaleFactor;
    ready = false;
    shown = false;
    closingReason = '';
    notice = null;
    canReopen = false;
    removedDisplayId = '';
    const wallUrl = devUrl || pageFile;
    const wall = new BrowserWindow({
      icon: require('node:path').join(__dirname, 'assets', 'cortex.ico'),
      show: false,
      frame: false,
      fullscreen: false,
      autoHideMenuBar: true,
      backgroundColor: '#0B1418',
      title: 'Cortex Wall Display',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        preload,
      },
    });
    win = wall;
    wall.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    wall.webContents.on('before-input-event', (event, input) => {
      if (input && input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        requestClose();
      }
    });
    wall.webContents.on('will-navigate', guard);
    wall.webContents.on('will-redirect', guard);
    wall.webContents.on('will-attach-webview', (event) => event.preventDefault());
    wall.webContents.on('did-start-loading', () => { ready = false; });
    wall.webContents.on('render-process-gone', () => {
      closingReason = 'crash';
      if (!wall.isDestroyed()) wall.destroy();
    });
    wall.on('closed', () => {
      const reason = closingReason;
      const oldId = wallDisplayId;
      win = null;
      ready = false;
      shown = false;
      wallDisplayId = null;
      windowed = false;
      scaleFactor = 1;
      closingReason = '';
      if (reason === 'display-removed') {
        removedDisplayId = oldId || removedDisplayId;
        notice = 'Wall display disconnected. Reconnect it, then reopen the wall when ready.';
        canReopen = true;
      } else if (reason === 'crash') {
        notice = 'Wall display stopped unexpectedly. Reopen it from Wall Display.';
        canReopen = true;
      } else if (reason !== 'quit') {
        notice = null;
        canReopen = false;
      }
      emitStatus();
    });
    try {
      const loaded = devUrl ? wall.loadURL(devUrl) : wall.loadFile(pageFile);
      await loaded;
      if (wall.isDestroyed()) return status();
      try { wall.webContents.setZoomFactor(1); } catch { /* zoom is best effort */ }
      applyDisplayBounds(display);
      finishShow(activate);
      emitStatus();
    } catch (error) {
      closingReason = 'load-failed';
      notice = `Wall display could not load${error && error.message ? `: ${error.message}` : '.'}`;
      canReopen = true;
      try { if (!wall.isDestroyed()) wall.destroy(); } catch { /* already gone */ }
      emitStatus();
    }
    return status();
  }

  function close({ reason = 'user', notify = true } = {}) {
    if (!win || win.isDestroyed()) {
      if (notify) emitStatus();
      return status();
    }
    closingReason = reason;
    const oldId = wallDisplayId;
    try { win.destroy(); } catch { /* already gone */ }
    if (!notify) {
      notice = null;
      canReopen = false;
    } else if (reason === 'display-removed') {
      removedDisplayId = oldId || removedDisplayId;
      notice = 'Wall display disconnected. Reconnect it, then reopen the wall when ready.';
      canReopen = true;
    }
    emitStatus();
    return status();
  }

  function shutdown() {
    if (win && !win.isDestroyed()) close({ reason: 'quit', notify: false });
  }

  function markReady() {
    if (!win || win.isDestroyed()) return null;
    ready = true;
    emitPrefs();
    try { onReady({ window: win, displayId: wallDisplayId, windowed, scaleFactor }); } catch { /* bridge can recover on hydrate */ }
    return { ok: true, displayId: wallDisplayId, windowed, scaleFactor };
  }

  function requestClose() {
    return close({ reason: 'user' });
  }

  function sendState(payload) {
    if (!win || win.isDestroyed() || !ready) return false;
    try { win.webContents.send('wall:state', payload); return true; } catch { return false; }
  }

  function setDisplay(displayId) {
    const next = cleanId(displayId);
    const displays = listedDisplays(screen);
    if (next && !displays.some((d) => d.id === next)) return config();
    configStore.set({ ...config(), displayId: next });
    const selected = chooseDisplay(screen, next, next);
    if (win && !win.isDestroyed() && selected.display) {
      wallDisplayId = selected.display.id;
      windowed = selected.displays.length < 2;
      scaleFactor = selected.display.scaleFactor;
      try { if (!windowed) win.setFullScreen(false); } catch { /* already windowed */ }
      applyDisplayBounds(selected.display);
    }
    emitStatus();
    return config();
  }

  function setTextScale(value) {
    const next = configStore.set({ ...config(), textScale: value });
    emitPrefs();
    emitStatus();
    return next;
  }

  function dismissNotice() {
    notice = null;
    canReopen = false;
    removedDisplayId = '';
    emitStatus();
    return status();
  }

  function handleDisplayRemoved(displayId) {
    const id = cleanId(displayId);
    if (win && !win.isDestroyed() && wallDisplayId === id) {
      close({ reason: 'display-removed' });
      return;
    }
    if (win && !win.isDestroyed() && !listedDisplays(screen).some((d) => d.id === wallDisplayId)) {
      close({ reason: 'display-removed' });
    }
  }

  function handleDisplayAdded() {
    const displays = listedDisplays(screen);
    if (!win && removedDisplayId && displays.some((d) => d.id === removedDisplayId) && canReopen) {
      const reconnected = displays.find((d) => d.id === removedDisplayId);
      notice = `Wall display ${reconnected.label} reconnected. Reopen the wall when ready.`;
      canReopen = true;
    }
    emitDisplays();
    emitStatus();
  }

  function handleDisplayMetricsChanged() {
    if (win && !win.isDestroyed() && wallDisplayId) {
      const display = listedDisplays(screen).find((d) => d.id === wallDisplayId);
      if (display) {
        scaleFactor = display.scaleFactor;
        applyDisplayBounds(display);
      }
    }
    emitDisplays();
    emitStatus();
  }

  function registerDesktopIpc({ ipcMain, isTrustedSender }) {
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) return null;
      return fn(...args);
    });
    handle('wall:open', (displayId) => open({ displayId: cleanId(displayId), activate: true }));
    handle('wall:close', () => close({ reason: 'user' }));
    handle('wall:status', () => status());
    handle('wall:config', () => config());
    handle('wall:set-display', (displayId) => setDisplay(displayId));
    handle('wall:set-text-scale', (value) => setTextScale(value));
    handle('wall:dismiss-notice', () => dismissNotice());
  }

  function registerWallIpc({ ipcMain, isTrustedSender, hydrate = async () => null }) {
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event) || !win || win.isDestroyed() || event.sender !== win.webContents) return null;
      return fn(...args);
    });
    handle('wall:ready', () => markReady());
    handle('wall:hydrate', () => hydrate());
    handle('wall:request-close', () => requestClose());
  }

  return {
    open, close, shutdown, markReady, requestClose, setDisplay, setTextScale, dismissNotice, status, config,
    handleDisplayRemoved, handleDisplayAdded, handleDisplayMetricsChanged,
    registerDesktopIpc, registerWallIpc,
    isWallSender: (event) => !!win && !win.isDestroyed() && event && event.sender === win.webContents,
    sendPrefs: emitPrefs,
    sendState,
    get window() { return win; },
    get ready() { return ready; },
  };
}

module.exports = {
  MIN_TEXT_SCALE,
  MAX_TEXT_SCALE,
  DEFAULT_TEXT_SCALE,
  sanitizeConfig,
  createWallConfigStore,
  displaySummary,
  listedDisplays,
  chooseDisplay,
  previewBounds,
  createWallController,
};

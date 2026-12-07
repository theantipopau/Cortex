'use strict';

function toggleWindow(win) {
  if (win.isVisible()) {
    win.hide();
  } else {
    win.show();
    win.focus();
  }
}

// false when the accelerator is taken or invalid
function registerHotkey(globalShortcut, accelerator, cb) {
  try { return globalShortcut.register(accelerator, cb) === true; } catch { return false; }
}

/** Safe display summaries for the renderer; no Electron objects cross IPC. */
function displayList(screen) {
  try {
    if (!screen || typeof screen.getAllDisplays !== 'function') return [];
    // Electron's Display objects have no primary property; derive it from screen.
    const primary = typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
    const primaryId = primary ? String(primary.id) : '';
    return screen.getAllDisplays().map((d, i) => ({
      id: String(d.id),
      label: typeof d.label === 'string' && d.label.trim() ? d.label : `Display ${i + 1}`,
      primary: primaryId ? String(d.id) === primaryId : !!d.primary,
      width: d.bounds && Number(d.bounds.width) || 0,
      height: d.bounds && Number(d.bounds.height) || 0,
      scaleFactor: Number(d.scaleFactor) > 0 ? Number(d.scaleFactor) : 1,
    }));
  } catch { return []; }
}

// window chrome for the custom title bar; untrusted senders get null
function registerWindowIpc({ ipcMain, getWin, isTrustedSender, screen = null }) {
  const h = (ch, fn) => ipcMain.handle(ch, (e, ...a) => {
    if (!isTrustedSender(e)) return null;
    const w = getWin();
    return w && !w.isDestroyed() ? fn(w, ...a) : null;
  });
  h('win:minimize', (w) => { w.minimize(); });
  h('win:toggleMaximize', (w) => { if (w.isMaximized()) w.unmaximize(); else w.maximize(); return w.isMaximized(); });
  h('win:close', (w) => { w.close(); }); // main's close handler hides to tray
  h('win:isMaximized', (w) => w.isMaximized());
  h('win:displays', () => displayList(screen));
}

function watchWindow(win, send) {
  for (const ev of ['maximize', 'unmaximize']) win.on(ev, () => send('win:state', { maximized: win.isMaximized() }));
}

module.exports = { toggleWindow, registerHotkey, registerWindowIpc, watchWindow, displayList };

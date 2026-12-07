'use strict';

// A small always-on-top orb: Cortex's state at a glance without opening the dashboard.
// No preload and no node: the page only draws. A click sets document.title, which main reads.
const SIZE = 84;
const STATES = {
  idle: { color: '#5c6878', label: 'Idle' },
  working: { color: '#5eead4', label: 'Working' },
  paused: { color: '#8f9bff', label: 'Paused' },
  needs: { color: '#fbbf24', label: 'Needs you' },
  listening: { color: '#fb7185', label: 'Listening' },
  speaking: { color: '#7fd4ff', label: 'Speaking' },
};

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;font:600 10px Segoe UI,sans-serif;user-select:none}
#ring{position:absolute;inset:4px;border-radius:50%;-webkit-app-region:drag;background:radial-gradient(circle,rgba(12,13,16,.92) 55%,rgba(12,13,16,.6) 70%,transparent 72%)}
#core{position:absolute;inset:18px;border-radius:50%;-webkit-app-region:no-drag;cursor:pointer;display:grid;place-items:center;text-align:center;
  background:#121318;border:2px solid var(--c);box-shadow:0 0 12px var(--c);transition:border-color .4s,box-shadow .4s}
#core svg{width:62%;height:62%;pointer-events:none}
body.pulse #core{animation:p 1.6s ease-in-out infinite}
@keyframes p{50%{box-shadow:0 0 26px var(--c),0 0 8px var(--c) inset;transform:scale(1.05)}}
#n{position:absolute;right:4px;top:4px;min-width:16px;height:16px;border-radius:8px;background:#fbbf24;color:#111;display:none;place-items:center;padding:0 3px;-webkit-app-region:no-drag}
</style></head><body><div id="ring"></div><div id="core" title="Cortex"><svg viewBox="0 0 48 48" fill="none" role="img" aria-label="Cortex"><defs><linearGradient id="g" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse"><stop stop-color="#a78bfa"/><stop offset="1" stop-color="#5eead4"/></linearGradient></defs><path d="M34.5 12a16 16 0 1 0 0 24" stroke="url(#g)" stroke-linecap="round" stroke-width="4.2"/><circle cx="24" cy="24" r="5" fill="url(#g)"/><circle data-part="team" cx="38.2" cy="9.6" r="3" fill="#a78bfa"/><circle data-part="team" cx="41.6" cy="18" r="2.8" fill="#8fb6ee"/><circle data-part="team" cx="41.6" cy="30" r="2.8" fill="#76d2dc"/><circle data-part="team" cx="38.2" cy="38.4" r="3" fill="#5eead4"/></svg></div><div id="n"></div>
<script>
const core=document.getElementById('core'),n=document.getElementById('n');
window.setState=(s)=>{document.documentElement.style.setProperty('--c',s.color);document.body.classList.toggle('pulse',!!s.pulse);
  core.title='Cortex: '+s.label+(s.detail?' - '+s.detail:'')+'\\nClick to open';n.textContent=s.count||'';n.style.display=s.count?'grid':'none';};
core.addEventListener('click',()=>{document.title='open:'+Date.now();});
</script></body></html>`;

/** State from app facts: open decisions win, then voice, then a run or jobs. */
function orbState({ decisions = 0, paused = false, running = 0, queued = 0, voice = null }) {
  if (voice === 'listening' || voice === 'speaking') return { key: voice, ...STATES[voice], pulse: true, count: decisions || 0 };
  if (decisions > 0) return { key: 'needs', ...STATES.needs, pulse: true, count: decisions, detail: `${decisions} decision${decisions === 1 ? '' : 's'} waiting` };
  if (paused) return { key: 'paused', ...STATES.paused, pulse: false, count: 0 };
  if (running + queued > 0) return { key: 'working', ...STATES.working, pulse: true, count: 0, detail: `${running} running${queued ? `, ${queued} queued` : ''}` };
  return { key: 'idle', ...STATES.idle, pulse: false, count: 0 };
}

function createOrbWindow({ BrowserWindow, screen, store, getFacts, onOpen, intervalMs = 2000, getAppBounds = () => null }) {
  let win = null;
  let timer = null;
  let last = '';
  let appFocused = false; // the orb is for when Cortex is not in front; over the app it covered the terminal (22 Nov)
  const cfg = () => store.get() || {};
  // Also hidden while it would sit on top of a visible Cortex window: the default corner covered the
  // chat's Send button whenever the app lost focus (30 Nov). getAppBounds is null when the app is minimised or hidden.
  function coversApp() {
    let b = null; try { b = getAppBounds(); } catch { return false; }
    if (!b || !win || win.isDestroyed() || typeof win.getPosition !== 'function') return false;
    const [x, y] = win.getPosition(); const [w, h] = typeof win.getSize === 'function' ? win.getSize() : [SIZE, SIZE];
    return x < b.x + b.width && x + w > b.x && y < b.y + b.height && y + h > b.y;
  }
  function sync() {
    if (!win || win.isDestroyed()) return;
    const want = !appFocused && !coversApp();
    const shown = typeof win.isVisible === 'function' ? win.isVisible() : null;
    if (want && shown !== true) { last = ''; push(); win.showInactive(); } else if (!want && shown !== false) win.hide();
  }
  function push() {
    if (!win || win.isDestroyed()) return;
    let s;
    try { s = orbState(getFacts()); } catch { return; }
    const key = JSON.stringify(s);
    if (key === last) return;
    last = key;
    win.webContents.executeJavaScript(`setState(${key})`).catch(() => {});
  }
  function show() {
    if (win && !win.isDestroyed()) return;
    const area = screen.getPrimaryDisplay().workArea;
    const pos = cfg().pos;
    const x = pos && Number.isFinite(pos.x) ? pos.x : area.x + area.width - SIZE - 24;
    const y = pos && Number.isFinite(pos.y) ? pos.y : area.y + area.height - SIZE - 24;
    win = new BrowserWindow({ width: SIZE, height: SIZE, x, y, frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true,
      focusable: false, hasShadow: false, show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    win.setAlwaysOnTop(true, 'floating');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('page-title-updated', (e, title) => { e.preventDefault(); if (String(title).startsWith('open:')) onOpen(); });
    win.on('moved', () => { try { const [px, py] = win.getPosition(); store.set({ ...cfg(), pos: { x: px, y: py } }); } catch { /* best effort */ } });
    win.once('ready-to-show', () => { last = ''; push(); if (!appFocused && !coversApp()) win.showInactive(); });
    win.on('closed', () => { win = null; });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
    timer = setInterval(push, intervalMs);
    if (timer.unref) timer.unref();
  }
  function hide() {
    if (timer) clearInterval(timer);
    timer = null;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }
  return {
    enabled: () => cfg().enabled !== false,
    setEnabled(on) { store.set({ ...cfg(), enabled: !!on }); if (on) show(); else hide(); return !!on; },
    start() { if (cfg().enabled !== false) show(); },
    refresh: () => { last = ''; push(); },
    /** Hidden while the Cortex window has focus, back when it loses it. */
    setAppFocused(on) {
      appFocused = !!on;
      if (!win || win.isDestroyed()) return;
      if (appFocused) win.hide(); else if (!coversApp()) { last = ''; push(); win.showInactive(); }
    },
    /** The Cortex window moved, resized, minimised, restored, showed or hid. */
    appChanged: sync,
    hide,
  };
}

module.exports = { createOrbWindow, orbState, STATES, PAGE };

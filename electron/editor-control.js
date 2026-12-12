'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');

// Opens and closes Unreal Editor and Blender for Cortex, so editor jobs do not
// wait for the user. Rules:
// - only when the Settings toggle editorAuto is on (callers check enabled());
// - an editor the user opened is never closed: only ones opened here this session;
// - close is graceful (CloseMainWindow). If a save prompt keeps it open, report
//   it as blocked. Never taskkill /F or Stop-Process.
const KINDS = ['unreal', 'blender'];
const IMAGE = { unreal: 'UnrealEditor.exe', blender: 'blender.exe' };
const PROC = { unreal: 'UnrealEditor', blender: 'blender' };
const POLL_MS = 3000;
const BLENDER_SETTLE_MS = 20000; // the Blender add-on socket cannot be probed; give it time after the process starts
const LABEL = { unreal: 'Unreal Editor', blender: 'Blender' };

function createEditorControl({
  spawn, execFile, probeTcp, probeProcess, findUnreal, getProjectPath, store,
  isBusy = () => false, fs = fsDefault, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  platform = process.platform, env = process.env, saveUnreal = null, onClose = () => {},
}) {
  const opened = new Set();
  const openedAt = {};
  const openMap = {}; // kind -> map Cortex opened it on (null: the project's default) // kind -> when Cortex started it (a later config or C++ change makes it stale)
  const state = { unreal: 'closed', blender: 'closed' };
  const cfg = () => ({ editorAuto: false, closeWhenIdle: true, unrealPath: '', blenderPath: '', ...(store.get() || {}) });
  const check = (kind) => { if (!KINDS.includes(kind)) throw new Error('editor must be unreal or blender'); };

  const execText = (cmd, args) => new Promise((resolve) => {
    try { execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (err, out) => resolve(err ? null : String(out || ''))); } catch { resolve(null); }
  });

  function uproject() {
    const root = getProjectPath();
    if (!root) return null;
    try { const f = fs.readdirSync(root).find((n) => /\.uproject$/i.test(n)); return f ? path.join(root, f) : null; } catch { return null; }
  }

  async function unrealExe() {
    const set = cfg().unrealPath;
    if (set) return fs.existsSync(set) ? set : null;
    const up = uproject();
    let ver = null;
    try { ver = up ? JSON.parse(fs.readFileSync(up, 'utf8')).EngineAssociation : null; } catch { /* unreadable */ }
    if (!ver || !/^[\w.{}-]{1,64}$/.test(ver) || platform !== 'win32') return null;
    const editorIn = (dir) => { const exe = dir ? path.join(String(dir).trim(), 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe') : null; return exe && fs.existsSync(exe) ? exe : null; };
    const out = await execText('reg', ['query', `HKLM\\SOFTWARE\\EpicGames\\Unreal Engine\\${ver}`, '/v', 'InstalledDirectory']);
    const m = out && out.match(/InstalledDirectory\s+REG_SZ\s+(.+)/);
    const fromReg = editorIn(m && m[1]);
    if (fromReg) return fromReg;
    // 13 Nov: the registry had only a 4.0 key; the Epic Launcher's own list named UE_5.8.
    try {
      const dat = path.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat');
      const hit = (JSON.parse(fs.readFileSync(dat, 'utf8')).InstallationList || []).find((x) => x && x.AppName === `UE_${ver}`);
      const fromLauncher = editorIn(hit && hit.InstallLocation);
      if (fromLauncher) return fromLauncher;
    } catch { /* no launcher list */ }
    // A source build: EngineAssociation is a GUID registered under HKCU Builds.
    const built = await execText('reg', ['query', 'HKCU\\Software\\Epic Games\\Unreal Engine\\Builds', '/v', ver]);
    const b = built && built.match(/REG_SZ\s+(.+)/);
    return editorIn(b && b[1]);
  }

  function blenderExe() {
    const set = cfg().blenderPath;
    if (set) return fs.existsSync(set) ? set : null;
    const base = path.join(env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation');
    let dirs = [];
    try { dirs = fs.readdirSync(base).filter((d) => /^Blender /i.test(d)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })); } catch { return null; }
    for (const d of dirs) { const exe = path.join(base, d, 'blender.exe'); if (fs.existsSync(exe)) return exe; }
    return null;
  }

  const running = (kind) => probeProcess([IMAGE[kind]]);
  async function mcpUp(kind) {
    if (kind !== 'unreal') return null;
    const u = findUnreal(getProjectPath());
    return u && u.def && u.def.url ? probeTcp(u.def.url) : null;
  }

  async function status(kind) {
    check(kind);
    const [run, mcp] = await Promise.all([running(kind), mcpUp(kind)]);
    if (state[kind] !== 'opening' && state[kind] !== 'closing') state[kind] = run ? (kind === 'unreal' && mcp === false ? 'starting' : 'ready') : 'closed';
    return { kind, state: state[kind], running: run, mcp, openedByCortex: opened.has(kind), busy: !!isBusy(kind), auto: !!cfg().editorAuto };
  }

  async function waitReady(kind, timeoutMs, start) {
    state[kind] = 'opening';
    while (now() - start < timeoutMs) {
      if (kind === 'unreal') {
        if (await mcpUp(kind)) { state[kind] = 'ready'; return { ok: true, waitedMs: now() - start }; }
      } else if (await running(kind)) {
        await sleep(BLENDER_SETTLE_MS);
        state[kind] = 'ready';
        return { ok: true, waitedMs: now() - start, note: 'Blender add-on readiness cannot be probed; waited 20 s after start' };
      }
      await sleep(POLL_MS);
    }
    state[kind] = (await running(kind)) ? 'starting' : 'closed';
    return { ok: false, reason: `${kind === 'unreal' ? 'Unreal MCP' : 'Blender'} was not ready after ${Math.round(timeoutMs / 1000)} s` };
  }

  async function open(kind, { timeoutMs = 240000, file = null, map = null } = {}) {
    check(kind);
    if (await running(kind)) {
      if (kind === 'unreal' && (await mcpUp(kind)) === false) return waitReady(kind, timeoutMs, now());
      state[kind] = 'ready';
      return { ok: true, already: true };
    }
    const exe = kind === 'unreal' ? await unrealExe() : blenderExe();
    if (!exe) return { ok: false, reason: `${LABEL[kind]} was not found: set its path in Settings, Editors` };
    const args = [];
    const root = getProjectPath();
    if (kind === 'unreal') {
      const up = uproject();
      if (!up) return { ok: false, reason: 'No .uproject in the project folder' };
      // Epic's MCP plugin does not start its server on its own (13 Nov: two editor jobs waited
      // 240 s for a port nobody opened). The project's own launch notes use this flag.
      // A map on the command line opens the editor on it; switching maps from Python crashed the editor (15 Nov).
      const m = typeof map === 'string' && /^\/Game\/[A-Za-z0-9_/]{1,200}$/.test(map) ? map : null;
      args.push(up, ...(m ? [m] : []), '-ExecCmds=ModelContextProtocol.StartServer');
      openMap[kind] = m;
    } else if (file) {
      const abs = root ? path.resolve(root, file) : null;
      if (!abs || !abs.startsWith(path.resolve(root) + path.sep) || !/\.blend$/i.test(abs)) return { ok: false, reason: 'The .blend file must be inside the project' };
      args.push(abs);
    }
    state[kind] = 'opening';
    try {
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false, ...(root ? { cwd: root } : {}) });
      if (child && typeof child.unref === 'function') child.unref();
    } catch (e) { state[kind] = 'closed'; return { ok: false, reason: `could not start: ${e.message}` }; }
    opened.add(kind);
    openedAt[kind] = now();
    return waitReady(kind, timeoutMs, now());
  }

  // Every close outcome (idle or editor_close) is reported, so a save-before-close can be checked afterwards.
  async function close(kind, opts = {}) {
    const r = await doClose(kind, opts);
    try { onClose(kind, r, { save: !!opts.save }); } catch { /* logging must not break a close */ }
    return r;
  }

  async function doClose(kind, { graceMs = 60000, save = false } = {}) {
    check(kind);
    if (!opened.has(kind)) return { ok: false, reason: 'Cortex only closes an editor it opened; this one was opened by the user' };
    if (isBusy(kind)) return { ok: false, reason: 'an editor job is running' };
    if (!(await running(kind))) { opened.delete(kind); state[kind] = 'closed'; return { ok: true, already: true }; }
    // The save prompt on close blocked every idle close (14 Nov). Saving first is only asked
    // for when the last editor job's changes are wanted; otherwise the prompt is left to the user.
    let saved = null;
    if (save && kind === 'unreal' && saveUnreal) {
      try { saved = await saveUnreal(); } catch (e) { saved = { ok: false, reason: e.message }; }
      if (!saved || !saved.ok) return { ok: false, blocked: true, reason: `Unreal Editor was not closed: saving its changes failed (${(saved && saved.reason) || 'no answer'}). Save or discard them in the editor.` };
    }
    // Only Windows can ask the editor window to close (and so show its save prompt); a signal elsewhere could lose work.
    if (platform !== 'win32') return { ok: false, blocked: true, reason: `Close ${LABEL[kind]} yourself: Cortex can only close it on Windows.` };
    state[kind] = 'closing';
    await execText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-Process ${PROC[kind]} -ErrorAction SilentlyContinue | ForEach-Object { [void]$_.CloseMainWindow() }`]);
    const start = now();
    while (now() - start < graceMs) {
      await sleep(POLL_MS);
      if (!(await running(kind))) { opened.delete(kind); state[kind] = 'closed'; return saved ? { ok: true, saved: saved.packages ?? true } : { ok: true }; }
    }
    state[kind] = 'ready';
    return { ok: false, blocked: true, reason: `${LABEL[kind]} did not close, probably a save prompt. Answer it in the editor.` };
  }

  return {
    status, open, close,
    enabled: () => !!cfg().editorAuto,
    closeWhenIdle: () => cfg().closeWhenIdle !== false,
    openedByCortex: (k) => opened.has(k),
    openedAt: (k) => openedAt[k] || 0,
    mapOf: (k) => openMap[k] ?? null,
    config: cfg,
    setConfig: (v) => { store.set({ ...cfg(), ...v }); return cfg(); },
  };
}

// Files Unreal only reads at startup (or needs a rebuild for): config, C++ and plugin descriptors.
const STALE_RE = /^(Config\/.*\.ini|Source\/.*|Plugins\/[^/]+\/(Source\/.*|Config\/.*\.ini|[^/]+\.uplugin)|[^/]+\.uproject)$/i;

/** First config or C++ file a job finished after `since` changed, or null: the open editor has not seen it. */
function staleEditorChange(jobs, since) {
  for (const j of jobs || []) {
    if (!j.endedAt || j.endedAt <= since) continue;
    const f = (j.changedFiles || []).find((p) => STALE_RE.test(String(p).replace(/\\/g, '/')));
    if (f) return f;
  }
  return null;
}

/** The newest finished job with this editor power ended done and reported done (or no report). */
function lastEditorJobClean(jobs, kind) {
  const last = (jobs || []).filter((j) => (j.powers || []).includes(kind) && j.endedAt)
    .sort((a, b) => b.endedAt - a.endedAt)[0];
  return !!last && last.state === 'done' && (!last.report || last.report.status === 'done');
}

/**
 * Saves every dirty map and content package through Unreal's MCP execute_python_code tool.
 * The argument names are read from the tool's own schema, so a renamed field does not break it.
 */
function createUnrealSaver({ findUnreal, getProjectPath, connect = null, timeoutMs = 60000 }) {
  const SCRIPT = 'import unreal\nok = unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)\nprint("cortex-save", ok)';
  return async function saveUnreal() {
    const u = findUnreal(getProjectPath());
    const url = u && u.def && u.def.url;
    if (!url) return { ok: false, reason: 'no Unreal MCP server for this project' };
    const client = connect ? await connect(url) : await (async () => {
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
      const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
      const c = new Client({ name: 'cortex-editor-save', version: '1.0.0' });
      await c.connect(new StreamableHTTPClientTransport(new URL(url)));
      return c;
    })();
    try {
      const { tools = [] } = await client.listTools();
      const tool = tools.find((t) => t.name === 'execute_python_code');
      if (!tool) return { ok: false, reason: 'the Unreal MCP server has no execute_python_code tool' };
      const props = (tool.inputSchema && tool.inputSchema.properties) || {};
      const codeKey = ['code', 'script', 'python', 'source'].find((k) => k in props)
        || Object.keys(props).find((k) => props[k] && props[k].type === 'string');
      if (!codeKey) return { ok: false, reason: 'execute_python_code takes no code argument' };
      const r = await client.callTool({ name: tool.name, arguments: { [codeKey]: SCRIPT } }, undefined, { timeout: timeoutMs });
      if (r && r.isError) {
        const text = (Array.isArray(r.content) ? r.content.map((c) => c && c.text).filter(Boolean).join(' ') : '') || 'tool error';
        return { ok: false, reason: text.slice(0, 200) };
      }
      return { ok: true };
    } finally {
      try { await client.close(); } catch { /* best effort */ }
    }
  };
}

/**
 * Closes an editor Cortex opened once no running or queued job needs it for
 * idleMs. A new editor job cancels the timer. A save prompt is reported, not forced.
 * 8 minutes: with 2, Cortex's next editor job (often 2-4 min later) reopened Unreal twice in 40 min (14 Nov).
 */
function createEditorIdleCloser({ editor, listJobs, setT = setTimeout, clearT = clearTimeout, idleMs = 8 * 60000, onBlocked = () => {} }) {
  const timers = { unreal: null, blender: null };
  function check() {
    for (const k of KINDS) {
      const needed = listJobs().some((j) => (j.state === 'running' || j.state === 'queued') && (j.powers || []).includes(k));
      if (needed || !editor.enabled() || !editor.closeWhenIdle() || !editor.openedByCortex(k)) {
        if (timers[k]) { clearT(timers[k]); timers[k] = null; }
        continue;
      }
      if (timers[k]) continue;
      timers[k] = setT(async () => {
        timers[k] = null;
        const r = await editor.close(k, { save: lastEditorJobClean(listJobs(), k) });
        if (r && r.blocked) onBlocked(k, r);
      }, idleMs);
      if (timers[k] && timers[k].unref) timers[k].unref();
    }
  }
  return { check, pending: (k) => !!timers[k] };
}

module.exports = { createEditorControl, createEditorIdleCloser, createUnrealSaver, lastEditorJobClean, staleEditorChange, KINDS, LABEL };

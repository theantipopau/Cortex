'use strict';

const childProcess = require('node:child_process');
const { launchSpec } = require('./launch');

// A PTY's child can own a shell and several grandchildren. On Windows the
// process tree must be ended explicitly; killing only the PTY leaves CLIs
// (claude, codex, agy, freebuff) running after Cortex quits.
function killProcessTree(pid, platform = process.platform, execFileSync = childProcess.execFileSync) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    if (platform === 'win32') {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
    } else {
      process.kill(-pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
}

// Real spawn wrapper. node-pty is lazy-required so tests/module load need no native module.
function nodePtySpawn(command, args, { cwd, env, cols, rows }) {
  const pty = require('node-pty');
  const launch = launchSpec(command, args);
  // node-pty accepts a pre-escaped command line on Windows; use it for the
  // cmd.exe fallback so the already-quoted command is not quoted again.
  const p = pty.spawn(launch.command, launch.viaShell ? launch.args.join(' ') : launch.args, {
    name: 'xterm-256color',
    cwd,
    env: env || process.env, // session passes a full, scrubbed env; used as-is
    cols: cols || 80,
    rows: rows || 24,
  });
  return {
    onData: (cb) => { p.onData(cb); },
    onExit: (cb) => { p.onExit(({ exitCode }) => cb(exitCode)); },
    write: (s) => p.write(s),
    resize: (c, r) => p.resize(c, r),
    kill: () => p.kill(),
  };
}

function createPtyManager({ spawnPty, getAllowedCwd, maxBuffer = 1048576, killTree = killProcessTree }) {
  const panes = new Map(); // paneId -> { child, state, buf, emitted }
  const dataListeners = new Set();
  const stateListeners = new Set();
  const resizeListeners = new Set();

  const fire = (set, ...args) => {
    for (const l of [...set]) {
      try { l(...args); } catch { /* a bad listener must not break others */ }
    }
  };
  const subscribe = (set, l) => { set.add(l); return () => set.delete(l); };

  const setState = (paneId, pane, state, detail) => {
    pane.state = state;
    fire(stateListeners, paneId, state, detail);
  };

  function kill(pane) {
    const pid = pane.child?.pid;
    try { if (Number.isInteger(pid)) killTree(pid); } catch { /* already gone */ }
    try { pane.child?.kill(); } catch { /* already dead */ }
  }

  const lastSize = new Map(); // paneId -> last size, kept across close and reopen
  function close(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return;
    lastSize.set(paneId, { cols: pane.cols, rows: pane.rows });
    panes.delete(paneId);
    pane.closed = true;
    kill(pane);
  }

  function open(paneId, spec) {
    const allowed = getAllowedCwd();
    if (!allowed || spec.cwd !== allowed) throw new Error('cwd not allowed');
    // A restarted pane (engine switch, fresh session) keeps the size the window last sent:
    // the window skips a resize it already sent, so a new pty at 80 columns stayed 80 while
    // xterm showed ~110 and Cortex's redraws left garbled text (13 Nov).
    const prev = panes.get(paneId) || lastSize.get(paneId);
    const cols = spec.cols || (prev && prev.cols) || 80;
    const rows = spec.rows || (prev && prev.rows) || 24;
    close(paneId);
    const pane = { child: null, state: 'running', buf: '', emitted: 0, closed: false, cols, rows };
    panes.set(paneId, pane);
    try {
      const child = spawnPty(spec.command, spec.args, {
        cwd: spec.cwd, env: spec.env, cols, rows,
      });
      pane.child = child;
      child.onData((chunk) => {
        if (pane.closed) return;
        pane.emitted += chunk.length;
        pane.buf += chunk;
        if (pane.buf.length > maxBuffer) pane.buf = pane.buf.slice(pane.buf.length - maxBuffer);
        fire(dataListeners, paneId, chunk);
      });
      child.onExit((code) => {
        if (pane.closed) return;
        setState(paneId, pane, 'exited', code === undefined ? undefined : String(code));
      });
    } catch (e) {
      kill(pane);
      setState(paneId, pane, 'error', e && e.message ? e.message : String(e));
      return;
    }
    setState(paneId, pane, 'running');
  }

  const live = (paneId) => {
    const p = panes.get(paneId);
    return p && p.state === 'running' && p.child ? p : null;
  };

  return {
    open,
    close,
    closeAll() { for (const id of [...panes.keys()]) close(id); },
    write(paneId, text) {
      try { live(paneId)?.child.write(text); } catch { /* no-op */ }
    },
    resize(paneId, cols, rows) {
      const pane = live(paneId);
      if (!pane) return;
      try { pane.child.resize(cols, rows); } catch { /* pane gone */ }
      if (pane.cols === cols && pane.rows === rows) return;
      pane.cols = cols;
      pane.rows = rows;
      fire(resizeListeners, paneId, cols, rows);
    },
    size(paneId) {
      const pane = panes.get(paneId);
      return pane ? { cols: pane.cols, rows: pane.rows } : null;
    },
    onData: (l) => subscribe(dataListeners, l),
    onState: (l) => subscribe(stateListeners, l),
    onResize: (l) => subscribe(resizeListeners, l),
    read(paneId, since = 0) {
      const sinceCursor = Math.max(0, Number(since) || 0);
      const p = panes.get(paneId);
      if (!p) return { text: '', cursor: 0, truncated: false };
      const start = p.emitted - p.buf.length;
      const truncated = sinceCursor < start;
      const text = truncated ? p.buf : p.buf.slice(Math.max(0, sinceCursor - start));
      return { text, cursor: p.emitted, truncated };
    },
    state: (paneId) => panes.get(paneId)?.state || 'none',
    count: () => panes.size,
  };
}

module.exports = { createPtyManager, nodePtySpawn, killProcessTree };

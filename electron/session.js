'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writeCortexPrompt } = require('./cortex-prompt');
const { createPromptSubmitter, createHandshakeSubmitter } = require('./cortex-submit');
const { hasCortexReady } = require('./cortex-ready');
const { classifyStartupScreen, stableInputKey } = require('./cortex-startup');
const { acquireProjectLock } = require('./project-lock');

const EXTS = ['.exe', '.cmd', '.bat', '.com'];
const KNOWN_INSTALLS = { codex: (env) => env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe') };
// Freebuff paints ads, plan notices and training copy around its first composer.
// Those are static chrome, not a reason to withhold the handshake. Only a real
// trust/auth prompt, a loading state without a composer, or an active turn
// blocks. The composer itself must be unchanged for 750 ms; body clocks and ads
// are deliberately outside the stability key.
const STARTUP_STABLE_MS = 750;
const STARTUP_GATE_MS = 60000;

// win32 only: node-pty can't spawn npm shims (claude.cmd) by bare name, so resolve to an absolute path.
function resolveCommand(command, env = process.env, platform = process.platform) {
  if (platform !== 'win32') return command;
  const dirs = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of EXTS) {
      const full = path.join(dir, command + ext);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* keep looking */ }
    }
  }
  // known installs that are not on PATH (Codex desktop CLI)
  const known = KNOWN_INSTALLS[command] && KNOWN_INSTALLS[command](env);
  try { if (known && fs.statSync(known).isFile()) return known; } catch { /* not installed */ }
  return command;
}

// Host Claude Code session vars make child `claude` misbehave when the app is started from inside one.
const scrubbed = (k) => /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_.*|ANTHROPIC_BASE_URL)$/i.test(k)
  && !/^CLAUDE_CODE_GIT_BASH_PATH$/i.test(k); // Claude needs this one on Windows

function paneEnv(host, launchEnv = {}, platform = process.platform) {
  const env = {};
  for (const [k, v] of Object.entries(host)) if (!scrubbed(k)) env[k] = v;
  if (platform === 'win32') { // env names are case-insensitive: launch.env replaces, never duplicates
    const own = new Set(Object.keys(launchEnv).map((k) => k.toUpperCase()));
    for (const k of Object.keys(env)) if (own.has(k.toUpperCase())) delete env[k];
  }
  return { ...env, ...launchEnv };
}

function createSession({ projects, workers, advisor: initialAdvisor, ptyManager, readScreen = null, resolve = resolveCommand, env = process.env, platform = process.platform, lock = acquireProjectLock, onAdvisorStart = () => {}, onHandshakeSubmitted = () => {}, onHandshakeAccepted = () => {}, onHandshakeUncertain = () => {}, onPromptError = () => {}, onStartupEvent = () => {}, onStartupBlocked = () => {}, startupStableMs = STARTUP_STABLE_MS, startupGateMs = STARTUP_GATE_MS, setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout }) {
  let cur = null;
  let advisor = initialAdvisor;
  let advisorCleanup = null;
  let initialCancel = null;
  let handshake = null;
  let lease = null;

  function cleanupAdvisor() {
    const cleanup = advisorCleanup;
    const cancelInitial = initialCancel;
    advisorCleanup = null;
    initialCancel = null;
    handshake = null;
    if (cancelInitial) { try { (cancelInitial.cancel || cancelInitial)(); } catch { /* best effort */ } }
    if (cleanup) { try { cleanup(); } catch { /* best effort */ } }
  }

  // Freebuff has no system-prompt flag: its first user message carries the Cortex instructions.
  // Wait for the *rendered* composer to be idle and empty, then type and submit separately.
  // Raw output silence is not readiness: the 2.5.0 trace typed into the startup ad before the
  // input box existed, then sent two Enters that the TUI swallowed. A user who types first
  // keeps the handshake queued until the composer is empty again.
  function sendInitial(wk) {
    const text = wk && wk.launch && wk.launch.initial;
    if (!text) return { cancel() {} };
    if (typeof readScreen === 'function') {
      let stopped = false;
      let queued = true;
      let confirmed = false;
      let current = null;
      let gateTimer = null;
      let gateKey = null;
      let gateToken = 0;
      let gateDeadline = null;
      let composerSeen = false;
      let blockingKey = null;
      let blockedReported = false;
      let accepted = false;
      let lastCols = null;
      let lastRows = null;
      const report = (state, detail = {}) => { try { onStartupEvent({ state, ...detail }); } catch { /* diagnostics are best effort */ } };
      const cancelCurrent = () => { if (current) { try { current.cancel(); } catch { /* best effort */ } current = null; } };
      const clearGate = () => {
        gateToken += 1;
        if (gateTimer) { clearT(gateTimer); gateTimer = null; }
        gateKey = null;
      };
      const clearDeadline = () => { if (gateDeadline) { clearT(gateDeadline); gateDeadline = null; } };
      const note = (view) => {
        const state = classifyStartupScreen(view);
        if (state.composer && !composerSeen) { composerSeen = true; report('composer-detected'); }
        const reason = state.state === 'ready' ? null : state.reason;
        if (reason) {
          if (reason !== blockingKey) { blockingKey = reason; report('blocking', { reason }); }
        } else blockingKey = null;
        return state;
      };
      const fail = (detail) => { if (!stopped) { try { onPromptError(detail); } catch { /* status is best effort */ } } };
      const keyOf = (view) => stableInputKey(view);
      const beginNow = (view) => {
        if (stopped || current || !queued) return false;
        clearGate();
        clearDeadline();
        queued = false;
        current = createHandshakeSubmitter({
          write: (chunk) => ptyManager.write(wk.id, chunk),
          onDone: () => { current = null; },
          onFail: (detail) => { current = null; if (!accepted) fail(detail); },
          onSubmitted: () => {
            report('handshake-submitted');
            try { onHandshakeSubmitted(); } catch { /* status is best effort */ }
          },
          onAccepted: (evidence) => {
            if (accepted) return;
            accepted = true;
            report('handshake-accepted', { evidence });
            try { onHandshakeAccepted(evidence); } catch { /* status is best effort */ }
          },
          onUncertain: (reason) => {
            if (accepted) return;
            report('handshake-uncertain', { reason });
            try { onHandshakeUncertain(reason); } catch { /* status is best effort */ }
          },
          onRetry: (reason) => { if (!accepted) report('handshake-retry', { reason }); },
        });
        if (!current.send(text)) current = null;
        return true;
      };
      const resetWindow = (reason) => {
        if (!gateTimer && !gateKey) return;
        report('stable-window-reset', { reason });
        clearGate();
      };
      // Re-read after the stability window: a screen can be painted once and
      // then stay silent, so waiting for the next output chunk is not enough.
      const arm = () => {
        const token = ++gateToken;
        gateTimer = setT(() => {
          gateTimer = null;
          if (token !== gateToken || stopped || current || !queued) return;
          let view = null;
          try { view = readScreen(); } catch { view = null; }
          const state = note(view);
          if (state.state !== 'ready') { gateKey = null; return; }
          const key = keyOf(view);
          if (key !== gateKey) { gateKey = null; check(view); return; }
          beginNow(view);
        }, Math.max(0, startupStableMs));
        if (gateTimer && gateTimer.unref) gateTimer.unref();
      };
      const check = (view) => {
        if (stopped || current || !queued) return false;
        const state = note(view);
        if (state.state !== 'ready') { resetWindow(state.reason || 'not ready'); return false; }
        const key = keyOf(view);
        if (key !== gateKey || !gateTimer) {
          resetWindow('composer changed');
          gateKey = key;
          gateToken += 1;
          report('stable-window-started', { windowMs: Math.max(0, startupStableMs) });
          arm();
        }
        return false;
      };
      // No silent STARTING forever. This is a recoverable state: the gate keeps
      // watching the screen, and Re-send re-arms the same deadline without a
      // restart or an interrupt.
      const armDeadline = () => {
        clearDeadline();
        gateDeadline = setT(() => {
          gateDeadline = null;
          if (stopped || confirmed || current || !queued) return;
          let view = null;
          try { view = readScreen(); } catch { view = null; }
          const state = note(view);
          if (state.state === 'ready') {
            if (!gateTimer) check(view);
            return;
          }
          if (blockedReported) return;
          blockedReported = true;
          const reason = state.reason || 'no usable composer';
          report('startup-blocked', { reason });
          try { onStartupBlocked(reason); } catch { /* status is best effort */ }
        }, Math.max(0, startupGateMs));
        if (gateDeadline && gateDeadline.unref) gateDeadline.unref();
      };
      let first = null;
      try { first = readScreen(); } catch { first = null; }
      note(first);
      check(first);
      armDeadline();
      return {
        tryScreen: (view) => {
          // Readiness is the end of the handshake, not a reason to let its
          // submit checker send another Enter or report a late failure. Cancel
          // the stability gate and every pending submit/retry timer here.
          if (hasCortexReady(((view && view.lines) || []).join('\n'))) {
            if (!confirmed) report('confirmation');
            confirmed = true;
            queued = false;
            clearGate();
            clearDeadline();
            cancelCurrent();
            return false;
          }
          if (confirmed) return false;
          if (current && typeof current.observeScreen === 'function' && view) {
            const resized = lastCols !== null && (view.cols !== lastCols || view.rows !== lastRows);
            current.observeScreen(view, { allowComposerCleared: !resized });
          }
          if (view && Number.isFinite(view.cols) && Number.isFinite(view.rows)) {
            lastCols = view.cols;
            lastRows = view.rows;
          }
          return check(view);
        },
        resend: () => {
          if (stopped || accepted) return false;
          if (current) cancelCurrent();
          if (queued && gateTimer) return false; // already queued for the next stable composer
          queued = true;
          blockedReported = false;
          clearGate();
          clearDeadline();
          armDeadline();
          let view = null;
          try { view = readScreen(); } catch { view = null; }
          note(view);
          check(view);
          return true;
        },
        cancel: () => {
          stopped = true;
          queued = false;
          accepted = false;
          clearGate();
          clearDeadline();
          cancelCurrent();
        },
      };
    }
    if (typeof ptyManager.onData !== 'function') return { cancel() {} };
    let done = false; let quiet = null; let fallback = null; let off = null; let prompt = null;
    const cancel = () => {
      if (done) return;
      done = true;
      if (quiet) clearTimeout(quiet);
      if (fallback) clearTimeout(fallback);
      if (prompt) { prompt.cancel(); prompt = null; }
      if (off) { try { off(); } catch { /* best effort */ } }
    };
    const fail = (detail) => { cancel(); try { onPromptError(detail); } catch { /* status is best effort */ } };
    const finish = () => {
      if (done || prompt) return;
      if (quiet) { clearTimeout(quiet); quiet = null; }
      if (fallback) { clearTimeout(fallback); fallback = null; }
      prompt = createPromptSubmitter({
        write: (chunk) => ptyManager.write(wk.id, chunk),
        onDone: cancel,
        onFail: fail,
        onSubmitted: () => { try { onHandshakeSubmitted(); } catch { /* status is best effort */ } },
      });
      if (!prompt.send(text)) cancel();
    };
    off = ptyManager.onData((id, chunk) => {
      if (id !== wk.id || done) return;
      if (prompt) { prompt.observe(chunk); return; }
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(finish, 1200);
    });
    fallback = setTimeout(finish, 8000);
    return { cancel };
  }

  function spawn(wk, kind) {
    if (kind === 'advisor' && wk.launch && wk.launch.promptFile) {
      try { writeCortexPrompt(cur.project.path, wk.launch.promptFile.content); } catch (e) { console.warn('cortex prompt:', e.message); }
    }
    const cleanup = typeof wk.prepare === 'function' ? wk.prepare(cur.project.path) : null;
    try {
      ptyManager.open(wk.id, {
        command: resolve(wk.launch.command),
        args: wk.launch.args,
        env: paneEnv(env, wk.launch.env, platform),
        cwd: cur.project.path,
      });
      if (ptyManager.state && ptyManager.state(wk.id) === 'error') throw new Error(`could not start ${wk.label}`);
    } catch (e) {
      if (cleanup) { try { cleanup(); } catch { /* best effort */ } }
      throw e;
    }
    if (kind === 'advisor') advisorCleanup = typeof cleanup === 'function' ? cleanup : null;
    const pane = { paneId: wk.id, workerId: wk.id, label: wk.label, kind };
    cur.panes.push(pane);
    if (kind === 'advisor' && wk.launch && wk.launch.initial) { initialCancel = sendInitial(wk); handshake = initialCancel; }
    else if (kind === 'advisor') { initialCancel = null; handshake = null; }
    if (kind === 'advisor') { try { onAdvisorStart(); } catch { /* status is best effort */ } }
    return pane;
  }

  // Only the advisor starts with the project; worker panes are opened on demand (openWorkerPane).
  function load(projectId) {
    const project = projects.get(projectId);
    if (!project) throw new Error('unknown project');
    if (cur && cur.project.path === project.path) return cur;
    // Claim before closing the current panes or writing CORTEX.md. A refused
    // claim leaves the existing session and the project's .cortex untouched.
    const nextLease = lock(project.path);
    try {
      cleanupAdvisor();
      ptyManager.closeAll();
      if (lease) { lease.release(); lease = null; }
      // set before open: the manager's getAllowedCwd reads allowedCwd()
      cur = { project, panes: [], workers: workers.map((w) => ({ workerId: w.id, label: w.label, enabled: !!w.enabled })) };
      spawn(advisor, 'advisor');
    } catch (e) {
      try { nextLease.release(); } catch { /* best effort */ }
      cur = null;
      throw e;
    }
    lease = nextLease;
    return cur;
  }

  // Engine switch: only the advisor pane restarts; workers and the loaded project stay.
  function restartAdvisor(next) {
    cleanupAdvisor();
    advisor = next;
    if (!cur) return null;
    cur.panes = cur.panes.filter((p) => p.paneId !== next.id);
    return spawn(next, 'advisor');
  }

  // Idempotent: an already-open worker pane is returned as is (no second spawn).
  function openWorkerPane(workerId) {
    if (!cur) throw new Error('no project loaded');
    const wk = workers.find((x) => x.id === workerId && x.enabled);
    if (!wk) throw new Error('unknown worker');
    return cur.panes.find((p) => p.paneId === wk.id) || spawn(wk, 'worker');
  }

  return {
    load,
    openWorkerPane,
    restartAdvisor,
    onScreen: (view) => { if (handshake && typeof handshake.tryScreen === 'function') handshake.tryScreen(view); },
    resendHandshake: () => !!(handshake && typeof handshake.resend === 'function' && handshake.resend()),
    stop: () => {
      cleanupAdvisor();
      const held = lease;
      lease = null;
      if (held) { try { held.release(); } catch { /* best effort */ } }
    },
    current: () => cur,
    allowedCwd: () => (cur ? cur.project.path : null),
  };
}

module.exports = { createSession, resolveCommand, paneEnv };

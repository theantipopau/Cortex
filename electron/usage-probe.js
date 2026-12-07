'use strict';
const { parseAntigravityUsage, parseClaudeUsage, stripAnsi } = require('./usage-parse');
const { normalizeLine } = require('./cortex-ready');

// This Claude build paints ">" instead of U+276F. Match the last line the
// readiness normalizer sees, so decoration and cursor repaints do not hide it.
const CLAUDE_PROMPT = /^(?:❯|>)(?:\s|$)/;
const CLAUDE_USAGE_READY = /Current\s*(?:session|week)[\s\S]*?%\s*used/i;

// 21 Nov: with Antigravity signed out, the probe's "/usage" + Enter pressed Enter on agy's login menu, picking
// "Google OAuth" and opening the browser every 15 minutes. A login screen is never typed into; that CLI
// is reported signed out and left alone for SIGNED_OUT_MS (a successful probe or job clears it sooner).
const LOGIN_RE = /Google OAuth|Use a Google Cloud project|authorization code|accounts\.google\.com\/o\/oauth2|Sign in with Google|Please (log|sign) ?in/i;
const SIGNED_OUT_MS = 6 * 60 * 60 * 1000;

const CLIS = [
  {
    command: 'claude', parse: parseClaudeUsage, source: 'claude-pane-usage',
    // Claude Code must have drawn its input box, then stopped repainting for a
    // second, before the slash command is safe to submit.
    prompt: CLAUDE_PROMPT, promptQuietMs: 1000, timeoutMs: 20000,
    usageReady: CLAUDE_USAGE_READY,
  },
  { command: 'agy', parse: parseAntigravityUsage, source: 'antigravity-usage', login: LOGIN_RE },
];
const IDLE_MS = 3000; const IDLE_CAP_MS = 30000; const COLLECT_MS = 10000; const HARD_MS = 45000; const SETTLE_MS = 1500; const PROMPT_WAIT_MS = 30000;
const EVERY_MS = 15 * 60 * 1000; const FIRST_MS = 20000;


// Hidden pty, never registered as a pane. Only ever writes "/usage\r", then Escape.
function createUsageProbe({
  spawnPty, resolve, makeEnv, getProjectPath, emit, now = Date.now,
  timers = { setTimeout, clearTimeout }, clis = CLIS, logFail = null, onSignedOut = null, onSignedIn = null,
}) {
  const signedOutAt = new Map(); // command -> when its login screen was seen
  const { setTimeout: later, clearTimeout: cancel } = timers;
  let running = false; let stopped = false; let timer = null;
  const active = new Set(); // probes currently running, so stop() can close every one

  function probeOne(cli, cwd) {
    return new Promise((done) => {
      let child; let buf = ''; let sent = false; let finished = false; let cancelSelf = null;
      let idleT; let capT; let collectT; let hardT; let settleT; let promptT; let usageT;
      const signedOut = () => {
        if (finished) return;
        signedOutAt.set(cli.command, now());
        sent = false; // nothing was typed, and nothing must be on the way out
        finished = true;
        for (const t of [idleT, capT, collectT, hardT, settleT, promptT, usageT]) cancel(t);
        try { child.kill(); } catch { /* already dead */ }
        if (cancelSelf) active.delete(cancelSelf);
        const at = now();
        emit('snapshot', { source: cli.source, health: 'degraded', at, data: { windows: [], signedOut: true, reason: `${cli.command} is signed out: run ${cli.command} once in a terminal to sign in`, capturedAt: new Date(at).toISOString() } });
        try { if (onSignedOut) onSignedOut(cli.command); } catch { /* best effort */ }
        done(null);
      };
      const finish = (windows) => {
        if (finished) return;
        finished = true;
        for (const t of [idleT, capT, collectT, hardT, settleT, promptT, usageT]) cancel(t);
        try { if (sent) child.write('\x1b'); } catch { /* gone */ }
        try { child.kill(); } catch { /* already dead */ }
        if (cancelSelf) active.delete(cancelSelf);
        if (windows) {
          signedOutAt.delete(cli.command);
          try { if (onSignedIn) onSignedIn(cli.command); } catch { /* best effort */ }
          const at = now();
          emit('snapshot', { source: cli.source, health: 'ok', at, data: { windows, capturedAt: new Date(at).toISOString() } });
        } else {
          const at = now();
          emit('snapshot', { source: cli.source, health: 'no-data', at, data: { windows: [], reason: 'probe ran, no data', capturedAt: new Date(at).toISOString() } });
          if (logFail) {
            // what the hidden terminal showed, for diagnosing; emails dropped
            logFail(cli.command, stripAnsi(buf).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>').slice(-3000));
          }
        }
        done(windows || null);
      };
      const send = () => {
        if (sent || finished) return;
        if (cli.login && cli.login.test(stripAnsi(buf))) { signedOut(); return; }
        sent = true;
        cancel(idleT); cancel(capT); cancel(promptT);
        child.write('/usage\r');
        const usageTimeout = Number.isFinite(cli.timeoutMs) ? cli.timeoutMs : HARD_MS;
        usageT = later(() => finish(null), usageTimeout);
        if (!cli.usageReady) collectT = later(() => finish(null), COLLECT_MS);
      };
      try {
        child = spawnPty(resolve(cli.command), [], { cwd, env: makeEnv(), cols: 120, rows: 40 });
      } catch { done(null); return; }
      cancelSelf = () => finish(null);
      active.add(cancelSelf);
      child.onData((chunk) => {
        if (finished) return;
        buf = (buf + chunk).slice(-16384);
        if (sent) {
          const parsed = cli.parse(buf, now());
          if (cli.usageReady) {
            // Wait for the usage screen itself, then use the existing parser.
            if (parsed && cli.usageReady.test(stripAnsi(buf))) finish(parsed);
          } else if (!settleT && parsed) {
            // Antigravity draws its panel in pieces: let it settle, then parse again.
            settleT = later(() => finish(cli.parse(buf, now())), SETTLE_MS);
          }
        } else {
          const text = stripAnsi(buf);
          if (cli.login && cli.login.test(text)) { signedOut(); return; }
          const rendered = text.split(/\r\n|\n|\r/).map(normalizeLine).filter(Boolean);
          if (cli.prompt) {
            if (rendered.some((line) => cli.prompt.test(line))) {
              // The prompt marker stays on screen; only 1 s with no repaint means ready.
              cancel(promptT);
              promptT = later(send, cli.promptQuietMs || 1000);
            }
          } else {
            cancel(idleT);
            idleT = later(send, IDLE_MS);
          }
        }
      });
      child.onExit(() => finish(null));
      if (cli.prompt) {
        // Never type into a CLI that has not shown a usable prompt.
        hardT = later(() => finish(null), PROMPT_WAIT_MS);
      } else {
        idleT = later(send, IDLE_MS);
        capT = later(send, IDLE_CAP_MS);
        hardT = later(() => finish(null), HARD_MS);
      }
    });
  }

  async function runOnce() {
    if (running || stopped) return;
    const cwd = getProjectPath();
    if (!cwd) return; // no project loaded: a new folder may show a trust prompt
    running = true;
    try {
      // The CLIs do not share a session: probe them together so Antigravity is
      // not stuck behind Claude's 45s cap.
      const due = clis.filter((cli) => !(signedOutAt.has(cli.command) && now() - signedOutAt.get(cli.command) < SIGNED_OUT_MS));
      await Promise.all(due.map((cli) => probeOne(cli, cwd).catch(() => null)));
    } finally { running = false; }
  }

  return {
    runOnce,
    /** A job ran on this CLI, so it is signed in again: probe it on the next tick. */
    signedIn: (command) => signedOutAt.delete(command),
    start() {
      const tick = (ms) => { timer = later(() => { void runOnce(); tick(EVERY_MS); }, ms); };
      tick(FIRST_MS);
    },
    stop() {
      stopped = true;
      cancel(timer);
      for (const cancelActive of [...active]) cancelActive();
    },
  };
}

module.exports = { createUsageProbe, CLAUDE_PROMPT, CLAUDE_USAGE_READY, LOGIN_RE, SIGNED_OUT_MS };

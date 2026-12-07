'use strict';
const childProcess = require('node:child_process');
const { loadAllowedCommands, normCommand: norm } = require('./powers');

// Long allow-listed commands (a packaging build takes 30 to 90 minutes) do not
// fit a worker: Freebuff's shell tool stops at 600 s and a job at 20 minutes, so
// on 12 Nov a worker had to start the build detached and nobody watched it.
// This adapter lets the app run one allow-listed command itself: no model, no
// tokens, up to 3 hours, the log tail kept, and Cortex woken when it exits.
//
// Only an exact entry of .cortex/allowed-commands.json runs, as written there
// (the user approves each entry). Entries never contain shell metacharacters
// (powers.js BAD_CMD), and the command the caller typed is never executed.
const MAX_MS = 3 * 60 * 60 * 1000;
const TAIL_LINES = 40;
const ERROR_LINE = /\berror\b|failed|panicked|fatal/i;

/** The allow-list entry this request names, or null. */
function matchAllowed(command, allowed) {
  const want = norm(command);
  return want ? (allowed.find((c) => norm(c) === want) || null) : null;
}

// Per-run settings (a play-test length, a map) go in as env so Cortex does not edit playtest.env
// for one run. Only plain upper-case names; nothing that steers how programs start, and nothing
// that looks like a credential. Values reach the process only: the log names them, never the value.
const ENV_REFUSED = new Set(['PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'NODE_OPTIONS']);
function validateRunEnv(env) {
  if (env == null) return {};
  const bad = (why) => { throw new Error(`run_command env: ${why}`); };
  if (typeof env !== 'object' || Array.isArray(env)) bad('must be an object of NAME: value');
  const keys = Object.keys(env);
  if (keys.length > 20) bad('at most 20 names');
  for (const k of keys) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(k)) bad(`${k.slice(0, 64)} is not an upper-case NAME`);
    if (ENV_REFUSED.has(k) || /KEY|TOKEN|SECRET/.test(k)) bad(`${k} cannot be set per run`);
    const v = env[k];
    if (typeof v !== 'string' || v.length > 400 || /[\r\n]/.test(v)) bad(`${k} needs a one-line string of at most 400 characters`);
  }
  return { ...env };
}

/** cmd.exe reads a leading "Tools/x.cmd" as a switch: the program path needs backslashes. Arguments stay as written. */
function windowsLine(entry) {
  const m = /^("[^"]*"|\S+)([\s\S]*)$/.exec(String(entry).trim());
  if (!m) return String(entry);
  const program = m[1].replace(/\//g, '\\');
  // cmd.exe hands a bare .ps1 to its file association, which opens it in Notepad and exits 0: on 30 Nov
  // "scripts/play-test.ps1" was reported done without running. Run it with PowerShell, as the other
  // allow-listed entries already do.
  if (/\.ps1"?$/i.test(program)) return `powershell -NoProfile -ExecutionPolicy Bypass -File ${program}${m[2]}`;
  return program + m[2];
}

function createCommandAdapter({
  spawn = childProcess.spawn, execFile = childProcess.execFile, loadAllowed = loadAllowedCommands,
  platform = process.platform, timeoutMs = MAX_MS,
} = {}) {
  return {
    command: true, // file changes are the command's own work, not a read-job violation
    rawTask: true, // the task is the command; no reply-format text is appended
    timeoutMs,
    /** Throws unless the command is on the project's allow-list; returns the entry to run. */
    resolve(command, cwd) {
      const entry = matchAllowed(command, loadAllowed(cwd));
      if (!entry) throw new Error('not on the allow-list: ask the user with ask_decision (tag power) to add it to .cortex/allowed-commands.json, then call run_command with the entry as listed');
      return entry;
    },
    run({ task, cwd, signal, onLine, env }) {
      const entry = this.resolve(task, cwd);
      const extra = validateRunEnv(env);
      const names = Object.keys(extra);
      const envOpt = names.length ? { env: { ...process.env, ...extra } } : {};
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'));
        if (names.length) { try { onLine(`[env] ${names.join(', ')}`); } catch { /* output must not stop the run */ } }
        const child = platform === 'win32'
          ? spawn('cmd.exe', ['/d', '/s', '/c', `"${windowsLine(entry)}"`], { cwd, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'], ...envOpt })
          : spawn('sh', ['-c', entry], { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...envOpt });
        const tail = [];
        // One partial line per stream: a shared buffer glued cargo's stdout to its stderr (6 Dec).
        const carry = { out: '', err: '' };
        let settled = false;
        const feed = (k) => (d) => {
          const parts = (carry[k] + String(d)).split(/\r?\n/);
          carry[k] = parts.pop();
          for (const l of parts) { if (!l.trim()) continue; tail.push(l.slice(0, 400)); if (tail.length > TAIL_LINES) tail.shift(); try { onLine(l.slice(0, 400)); } catch { /* output must not stop the run */ } }
        };
        const done = (fn, v) => { if (settled) return; settled = true; signal.removeEventListener('abort', onAbort); fn(v); };
        const onAbort = () => {
          try {
            if (platform === 'win32') execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], () => {});
            else child.kill('SIGTERM');
          } catch { /* already gone */ }
          done(reject, new Error('aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        child.stdout.on('data', feed('out'));
        child.stderr.on('data', feed('err'));
        child.on('error', (e) => done(reject, new Error(`could not start: ${e.message}`)));
        child.on('close', (code) => {
          for (const k of ['out', 'err']) if (carry[k].trim()) feed(k)('\n');
          // 3.1.7 (R8): a failure's last line is often a warning (cargo test, 6 Dec): name the last error line.
          const last = [...tail].reverse().find((l) => ERROR_LINE.test(l)) || (tail.length ? tail[tail.length - 1] : '');
          if (code !== 0) return done(reject, new Error(`exit code ${code}${last ? `: ${last.slice(0, 160)}` : ''}`));
          done(resolve, { result: `Command: ${entry}\nExit code: 0\nLast lines:\n${tail.join('\n')}`.slice(0, 8000) });
        });
      });
    },
  };
}

module.exports = { createCommandAdapter, matchAllowed, windowsLine, validateRunEnv, MAX_MS };

'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');

const MAX_STACK = 4000;
const str = (v, max = 1000) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * Durable crash/quit evidence. `last-exit.json` is written before every exit
 * path and only marked clean at will-quit, so the next start can distinguish a
 * clean quit from a renderer crash, a main-process exception or a kill.
 */
function createExitDiagnostics({
  dir, trace = null, app = null, process: proc = process, fs = fsDefault, now = Date.now,
} = {}) {
  if (typeof dir !== 'string' || !dir) throw new Error('exit diagnostics need a log directory');
  const file = path.join(dir, 'exit.log');
  const marker = path.join(dir, 'last-exit.json');
  let last = null;
  let installed = false;

  const ensure = () => { try { fs.mkdirSync(dir, { recursive: true }); } catch { /* best effort */ } };
  const readMarker = () => {
    try {
      const value = JSON.parse(fs.readFileSync(marker, 'utf8'));
      return value && typeof value === 'object' ? value : null;
    } catch { return null; }
  };
  const previous = readMarker();
  const previousExit = () => {
    if (!previous) {
      // A log without a marker is still stronger evidence than silence.
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean);
        if (lines.length) {
          const row = JSON.parse(lines[lines.length - 1]);
          return { at: row.at || null, reason: row.reason || row.event || 'unrecorded exit', event: row.event || 'unknown', log: file };
        }
      } catch { /* first run */ }
      return null;
    }
    if (previous.clean === true) return null;
    return {
      at: previous.at || null,
      reason: str(previous.reason || previous.event || 'unrecorded exit', 300),
      event: str(previous.event || 'unknown', 80),
      log: file,
    };
  };

  const append = (record) => {
    ensure();
    try { fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 }); } catch { /* logging must not crash quit */ }
    try { trace?.event('exit', record); } catch { /* trace may already be closed */ }
  };

  const mark = (clean, event, details = {}) => {
    const at = new Date(now()).toISOString();
    const record = {
      at, event, clean: !!clean,
      pid: proc.pid,
      reason: str(details.reason || event, 500),
      ...(details.code !== undefined ? { code: details.code } : {}),
      ...(details.exitCode !== undefined ? { exitCode: details.exitCode } : {}),
      ...(details.reason && typeof details.reason === 'string' ? { detail: str(details.reason, 1000) } : {}),
      ...(details.stack ? { stack: str(details.stack, MAX_STACK) } : {}),
      ...(details.name ? { name: str(details.name, 120) } : {}),
      ...(details.type ? { type: str(details.type, 120) } : {}),
    };
    last = { at, clean: !!clean, event, reason: record.reason };
    ensure();
    try { fs.writeFileSync(marker, `${JSON.stringify(last)}\n`, { mode: 0o600 }); } catch { /* best effort */ }
    append(record);
    return record;
  };

  const install = () => {
    if (installed) return api;
    installed = true;
    const on = (target, name, fn) => { try { target?.on?.(name, fn); } catch { /* absent in tests */ } };
    on(proc, 'uncaughtException', (error) => {
      mark(false, 'uncaught-exception', { reason: error?.message || String(error), stack: error?.stack });
    });
    on(proc, 'unhandledRejection', (reason) => {
      const error = reason instanceof Error ? reason : null;
      mark(false, 'unhandled-rejection', { reason: error?.message || String(reason), stack: error?.stack });
    });
    on(app, 'render-process-gone', (_event, _contents, details = {}) => {
      mark(false, 'renderer-gone', { reason: details.reason || 'renderer process gone', exitCode: details.exitCode });
    });
    on(app, 'child-process-gone', (_event, details = {}) => {
      mark(false, 'child-process-gone', { reason: details.reason || 'child process gone', type: details.type, name: details.name, exitCode: details.exitCode });
    });
    on(app, 'before-quit', () => mark(false, 'before-quit', { reason: 'quit requested' }));
    on(app, 'will-quit', () => mark(true, 'will-quit', { reason: 'clean quit' }));
    on(proc, 'exit', (code) => {
      if (!last || last.clean !== true) mark(false, 'process-exit', { reason: 'process exited without will-quit', code });
    });
    return api;
  };

  const api = {
    file,
    logDir: dir,
    install,
    previousExit,
    markClean: (reason = 'clean quit') => mark(true, 'clean-exit', { reason }),
    markUnexpected: (reason, details = {}) => mark(false, 'unexpected-exit', { reason, ...details }),
  };
  return api;
}

module.exports = { createExitDiagnostics };

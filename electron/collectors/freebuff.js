'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** @typedef {import('./types.js').Collector} Collector */

const GENERIC_ERROR = 'freebuff state unreadable';
const EMPTY = { projects: [] };

// Reads ONLY state.json and the projects/ listing. Never touches *auth-secrets* or credential files.
function readState(file) {
  let lastErr;
  for (let i = 0; i < 2; i++) { // one retry: Desktop rewrites state.json non-atomically
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// projects/ dirs are "<name>-<uuid>"; dir mtime is the cheap last-activity signal.
// ponytail: dir mtime only, per-thread timestamps live in per-project sqlite (not read).
function dirTimes(dir) {
  const out = new Map();
  let names = [];
  try { names = fs.readdirSync(path.join(dir, 'projects')); } catch { return out; }
  for (const n of names) {
    const name = n.replace(/-[0-9a-f]{8}-[0-9a-f-]{4,}$/i, '');
    try {
      const t = fs.statSync(path.join(dir, 'projects', n)).mtimeMs;
      if (t > (out.get(name) || 0)) out.set(name, t);
    } catch { /* skip */ }
  }
  return out;
}

function mapState(state, times) {
  const threads = new Map();
  const tabs = state && state.workspace && Array.isArray(state.workspace.tabs) ? state.workspace.tabs : [];
  for (const t of tabs) threads.set(t && t.projectPath, (threads.get(t && t.projectPath) || 0) + 1);
  const projects = [];
  const entries = state && state.projects && typeof state.projects === 'object' ? Object.entries(state.projects) : [];
  for (const [key, p] of entries) {
    if (!p || p.noFolder) continue;
    const name = String(p.name || key.split(/[\\/]/).filter(Boolean).pop() || '').slice(0, 60);
    const t = times.get(name);
    projects.push({
      id: String(p.id || name),
      name,
      threads: threads.get(key) || 0,
      lastActivity: t ? new Date(t).toISOString() : null,
    });
  }
  projects.sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  return { projects: projects.slice(0, 50) };
}

/**
 * @param {string} [root]
 * @param {{ intervalMs?: number }} [opts]
 * @returns {Collector}
 */
function freebuff(root, opts) {
  const dir = root === undefined ? path.join(os.homedir(), '.config', 'freebuff-desktop') : root;
  const { intervalMs = 5000 } = opts || {};
  const file = path.join(dir, 'state.json');

  return {
    id: 'freebuff',
    async start(emit) {
      let stopped = false;
      let running = false;
      let lastData = EMPTY;
      let lastKey = null;

      function out(health, data) {
        if (stopped) return;
        const key = health + JSON.stringify(data);
        if (key === lastKey) return;
        lastKey = key;
        try {
          emit({ source: 'freebuff', health, at: Date.now(), data });
        } catch {
          // a throwing emit must not break the collector
        }
      }

      function poll() {
        if (running || stopped) return;
        running = true;
        try {
          if (!fs.existsSync(file)) return out('no-data', EMPTY);
          try {
            lastData = mapState(readState(file), dirTimes(dir));
            out('ok', lastData);
          } catch {
            out('degraded', { ...lastData, error: GENERIC_ERROR });
          }
        } catch {
          out('no-data', EMPTY);
        } finally {
          running = false;
        }
      }

      poll();
      const timer = setInterval(poll, intervalMs);
      timer.unref();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}

module.exports = { freebuff, GENERIC_ERROR };

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** @typedef {import('./types.js').Collector} Collector */

const WANTED = ['conversation_id', 'title', 'step_count', 'last_modified_time', 'workspace_uris', 'status', 'project_id', 'agent_name'];
const EMPTY = { conversationsToday: 0, sessions: [] };
const GENERIC_ERROR = 'antigravity db unreadable';

// ms epoch, s epoch, numeric string, or ISO string -> ms or null
function toMs(v) {
  let n = typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  if (typeof n === 'bigint') n = Number(n);
  if (typeof n === 'number') return Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : null;
  if (typeof n === 'string') {
    const t = Date.parse(n);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// workspace_uris: JSON array, delimited list, or single URI/path. Use first entry's basename.
function projectOf(uris, projectId) {
  let first = '';
  if (typeof uris === 'string' && uris.trim()) {
    const s = uris.trim();
    try {
      const j = JSON.parse(s);
      first = Array.isArray(j) ? String(j[0] ?? '') : typeof j === 'string' ? j : s;
    } catch {
      first = s.split(/[,;\n]/)[0].trim();
    }
  }
  if (!first && typeof projectId === 'string') first = projectId;
  const base = safeDecode(first.replace(/[\/]+$/, '')).split(/[\/]/).pop() || '';
  return base.slice(0, 60);
}

function readRows(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 0');
    const have = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map((c) => c.name));
    const cols = WANTED.filter((c) => have.has(c));
    if (!cols.length) throw new Error('no table');
    return db.prepare(`SELECT ${cols.join(', ')} FROM conversation_summaries${have.has('last_modified_time') ? ' ORDER BY last_modified_time DESC LIMIT 50' : ''}`).all();
  } finally {
    db.close();
  }
}

function mapRows(rows, nowMs) {
  const dayStart = new Date(nowMs).setHours(0, 0, 0, 0);
  let today = 0;
  const sessions = [];
  for (const r of rows) {
    const t = toMs(r.last_modified_time);
    if (t !== null && t >= dayStart) today++;
    sessions.push({
      id: String(r.conversation_id ?? ''),
      project: projectOf(r.workspace_uris, r.project_id),
      title: String(r.title ?? '').slice(0, 80),
      lastActivity: t !== null ? new Date(t).toISOString() : null,
      stepCount: Number(r.step_count) || 0,
      status: r.status == null ? '' : String(r.status),
      agent: r.agent_name == null ? '' : String(r.agent_name),
    });
  }
  sessions.sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  return { conversationsToday: today, sessions: sessions.slice(0, 50) };
}

/**
 * @param {string} [root]
 * @param {{ intervalMs?: number }} [opts]
 * @returns {Collector}
 */
function antigravity(root, opts) {
  const dir = root === undefined ? path.join(os.homedir(), '.gemini', 'antigravity-cli') : root;
  const { intervalMs = 5000, now = Date.now } = opts || {};
  const file = path.join(dir, 'conversation_summaries.db');

  return {
    id: 'antigravity',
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
          emit({ source: 'antigravity', health, at: Date.now(), data });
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
            lastData = mapRows(readRows(file), now());
            out('ok', lastData);
          } catch {
            // busy/locked/corrupt: keep previous data, never echo raw error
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

module.exports = { antigravity, GENERIC_ERROR };

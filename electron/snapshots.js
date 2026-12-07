'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createRegistry } = require('./collectors/registry');
const { API_WORKER_IDS } = require('./api-workers');

// The registry turns a throwing collector into a no-data snapshot.
// `ready` resolves when all collectors have started.
function startSnapshots({ collectors, send }) {
  const registry = createRegistry(collectors, (s) => send('snapshot', s));
  const ready = registry.startAll();
  return {
    ready,
    async stop() {
      await ready;
      registry.stopAll();
    },
  };
}

const PERSISTED_SOURCES = new Set([
  'claude-usage', 'claude-pane-usage', 'antigravity-usage', 'codex-usage',
  'copilot-usage', 'freebuff-usage', ...API_WORKER_IDS.map((id) => `${id}-usage`),
]);
const PERSIST_VERSION = 1;

function validSnapshot(s) {
  return !!s && typeof s === 'object' && typeof s.source === 'string' && Number.isFinite(s.at);
}

function readSavedSnapshots(file) {
  if (!file) return [];
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const raw = Array.isArray(saved) ? saved : saved && saved.snapshots;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
    return list.filter(validSnapshot);
  } catch {
    return [];
  }
}

function writeSavedSnapshots(file, list) {
  if (!file) return;
  const snapshots = Object.fromEntries(
    list.filter((s) => validSnapshot(s) && PERSISTED_SOURCES.has(s.source)).map((s) => [s.source, s]),
  );
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: PERSIST_VERSION, savedAt: Date.now(), snapshots }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
  }
}

// Latest snapshot per source, replayed when the renderer (re)loads. The cache is
// hydrated from disk before any collector starts, so the first paint can show
// the last known reading instead of a dash.
const MERGED_SOURCES = new Set(['claude-pane-usage']);

function createSnapshotCache({ file = null, readFile = fs.readFileSync } = {}) {
  const latest = new Map();
  if (file) {
    try {
      const saved = JSON.parse(readFile(file, 'utf8'));
      const raw = Array.isArray(saved) ? saved : saved && saved.snapshots;
      const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
      for (const s of list) {
        if (!validSnapshot(s)) continue;
        const prev = latest.get(s.source);
        if (!prev || (Number.isFinite(prev.at) ? s.at >= prev.at : true)) latest.set(s.source, s);
      }
    } catch { /* first run or unreadable file: start empty */ }
  }
  const persist = () => writeSavedSnapshots(file, [...latest.values()]);
  return {
    set: (s) => {
      if (!validSnapshot(s)) return false;
      const prev = latest.get(s.source);
      // A late collector must not replace a newer reading loaded at startup.
      if (prev && Number.isFinite(prev.at) && s.at < prev.at) return false;
      // A failed refresh must not erase the last useful reading. Keep the
      // reading and attach the probe failure as metadata so the UI can show its
      // exact age and reason instead of pretending the reading is fresh.
      const hasWindows = (x) => Array.isArray(x && x.data && x.data.windows) && x.data.windows.length > 0;
      if (prev && PERSISTED_SOURCES.has(s.source) && hasWindows(prev) && !hasWindows(s)) {
        const reason = s.data && typeof s.data.reason === 'string' && s.data.reason
          ? s.data.reason
          : s.data && typeof s.data.error === 'string' && s.data.error
            ? s.data.error
          : s.health === 'ok' ? 'The probe returned no usable windows' : 'The probe returned no data';
        latest.set(s.source, { ...prev, probe: { at: s.at, health: s.health, reason } });
        persist();
        return true;
      }
      // Claude's pane footer names one window ("weekly limit"); it must not drop the
      // 5-hour reading a /usage panel gave earlier (14 Nov: the Claude 5h gauge went blank).
      // Older windows stay only until their own reset time.
      if (prev && MERGED_SOURCES.has(s.source) && hasWindows(prev) && hasWindows(s)) {
        // Spaces ignored: the /usage panel draws "week (allmodels)", the footer "week (all models)".
        const norm = (l) => String(l).replace(/\s+/g, '').toLowerCase();
        const labels = new Set(s.data.windows.map((w) => norm(w.label)));
        const nowMs = Number.isFinite(s.at) ? s.at : Date.now();
        const keep = prev.data.windows.filter((w) => !labels.has(norm(w.label)) && !(w.resetsAt && Date.parse(w.resetsAt) <= nowMs));
        if (keep.length) s = { ...s, data: { ...s.data, windows: [...keep, ...s.data.windows] } };
      }
      latest.set(s.source, s);
      persist();
      return true;
    },
    get: (source) => latest.get(source) || null,
    list: () => [...latest.values()],
    replay: (send) => { for (const s of latest.values()) send('snapshot', s); },
  };
}

module.exports = { startSnapshots, createSnapshotCache, readSavedSnapshots, writeSavedSnapshots };

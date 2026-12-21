'use strict';

const MAX_ITEMS = 100;
const MAX_RESOLVED = 20;
const MAX_TEXT = 600;
const SEVERITIES = new Set(['critical', 'action', 'degraded', 'info']);
const STATES = new Set(['active', 'acknowledged', 'resolved']);
const TARGETS = new Set(['job', 'task', 'worker', 'usage', 'provider', 'allowed', 'exit', 'connector', 'setup']);

const text = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, max) : '');
const finite = (v, fallback) => (Number.isFinite(v) ? Number(v) : fallback);

/**
 * Attention lifecycle lives in the main process so a renderer reload cannot
 * forget an acknowledgement and a future wall can read the same revision.
 * The renderer still derives the current conditions; this store owns the ids,
 * fingerprints, active/acknowledged/resolved state and the session history.
 */
function createAttentionStore({ now = () => Date.now(), ackStore = null } = {}) {
  const entries = new Map(); // id -> { item, firstSeenAt, changedAt }
  // Acknowledgements survive a restart: id -> fingerprint. A changed
  // fingerprint still reactivates the item. Never pruned on sync, because the
  // first sync after launch can run before every probe has reported.
  const saved = new Map();
  try {
    const raw = ackStore && ackStore.get();
    if (raw && typeof raw === 'object') for (const [id, fp] of Object.entries(raw)) if (typeof fp === 'string') saved.set(text(id, 160), text(fp, 300));
  } catch { /* unreadable: start empty */ }
  const persist = () => {
    while (saved.size > MAX_ITEMS) saved.delete(saved.keys().next().value);
    try { if (ackStore) ackStore.set(Object.fromEntries(saved)); } catch { /* best effort */ }
  };
  const remember = (item) => { saved.delete(item.id); saved.set(item.id, item.fingerprint); };
  let resolved = []; // newest first, max 20
  let revision = 0;
  let generatedAt = now();
  const listeners = new Set();

  function normalize(raw, at) {
    if (!raw || typeof raw !== 'object') return null;
    const id = text(raw.id, 160);
    const fingerprint = text(raw.fingerprint, 300);
    if (!id || !fingerprint) return null;
    const severity = SEVERITIES.has(raw.severity) ? raw.severity : 'info';
    const action = raw.action && typeof raw.action === 'object' ? raw.action : {};
    const target = TARGETS.has(action.target) ? action.target : 'usage';
    return {
      id,
      kind: text(raw.kind, 40) || 'unknown',
      severity,
      category: text(raw.category, 40),
      title: text(raw.title, 200),
      detail: text(raw.detail, 600),
      sourceId: text(raw.sourceId, 160),
      detectedAt: finite(raw.detectedAt, at),
      updatedAt: at,
      state: 'active',
      action: {
        label: text(action.label, 80) || 'Review',
        target,
        ...(typeof action.jobId === 'string' ? { jobId: action.jobId.slice(0, 160) } : {}),
        ...(typeof action.taskId === 'string' ? { taskId: action.taskId.slice(0, 160) } : {}),
        ...(typeof action.workerId === 'string' ? { workerId: action.workerId.slice(0, 160) } : {}),
      },
      fixHint: text(raw.fixHint, 300),
      fingerprint,
    };
  }

  function snapshot() {
    const items = [...entries.values()].map((entry) => ({ ...entry.item }));
    const acknowledged = {};
    for (const item of items) if (item.state === 'acknowledged') acknowledged[item.id] = item.fingerprint;
    return {
      revision,
      generatedAt,
      items,
      acknowledged,
      resolved: resolved.map((item) => ({ ...item })),
      counts: {
        active: items.filter((item) => item.state === 'active').length,
        acknowledged: items.filter((item) => item.state === 'acknowledged').length,
        resolved: resolved.length,
        total: items.length,
      },
    };
  }

  /** The wall projection has no action, fix hint or mutation path. */
  function wallSnapshot() {
    const full = snapshot();
    const active = full.items.filter((item) => item.state === 'active');
    return {
      revision,
      generatedAt,
      readOnly: true,
      counts: { active: active.length, acknowledged: full.counts.acknowledged, resolved: resolved.length },
      items: active.slice(0, 5).map((item) => ({
        id: item.id, kind: item.kind, severity: item.severity, category: item.category,
        title: item.title, detail: item.detail, sourceId: item.sourceId,
        detectedAt: item.detectedAt, updatedAt: item.updatedAt,
      })),
    };
  }

  function publish(changed) {
    if (changed) revision += 1;
    generatedAt = now();
    const snap = snapshot();
    const wall = wallSnapshot();
    for (const listener of listeners) listener(snap, wall);
    return snap;
  }

  function archive(entry, at) {
    resolved = [{ ...entry.item, state: 'resolved', updatedAt: at, resolvedAt: at }, ...resolved].slice(0, MAX_RESOLVED);
  }

  function sync(items) {
    if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
    const at = now();
    const candidates = new Map();
    for (const raw of items) {
      const item = normalize(raw, at);
      if (item && !candidates.has(item.id)) candidates.set(item.id, item);
    }
    let changed = false;
    for (const [id, entry] of entries) {
      const candidate = candidates.get(id);
      if (!candidate || candidate.fingerprint !== entry.item.fingerprint) {
        archive(entry, at);
        entries.delete(id);
        changed = true;
      }
    }
    for (const candidate of candidates.values()) {
      const current = entries.get(candidate.id);
      if (!current) {
        entries.set(candidate.id, { item: { ...candidate, state: saved.get(candidate.id) === candidate.fingerprint ? 'acknowledged' : 'active' }, firstSeenAt: at, changedAt: at });
        changed = true;
        continue;
      }
      // A same-fingerprint refresh keeps an acknowledgement; only lifecycle
      // changes bump the revision. detectedAt stays at first observation.
      entries.set(candidate.id, {
        ...current,
        item: { ...candidate, state: current.item.state, detectedAt: current.item.detectedAt, updatedAt: at },
      });
    }
    return publish(changed);
  }

  function acknowledge(change) {
    if (!change || typeof change !== 'object') return null;
    const id = text(change.id, 160);
    const fingerprint = text(change.fingerprint, 300);
    const entry = entries.get(id);
    if (!entry || !fingerprint || entry.item.fingerprint !== fingerprint || entry.item.state !== 'active') return null;
    entry.item = { ...entry.item, state: 'acknowledged', updatedAt: now() };
    remember(entry.item);
    persist();
    return publish(true);
  }

  function acknowledgeAll(changes) {
    const list = Array.isArray(changes) ? changes : changes && Array.isArray(changes.items) ? changes.items : null;
    if (!list || list.length > MAX_ITEMS) return null;
    let changed = false;
    for (const change of list) {
      if (!change || typeof change !== 'object') continue;
      const entry = entries.get(text(change.id, 160));
      if (!entry || entry.item.fingerprint !== text(change.fingerprint, 300) || entry.item.state !== 'active') continue;
      entry.item = { ...entry.item, state: 'acknowledged', updatedAt: now() };
      remember(entry.item);
      changed = true;
    }
    if (changed) { persist(); return publish(true); }
    return snapshot();
  }

  function reactivate() {
    let changed = false;
    for (const entry of entries.values()) {
      if (entry.item.state !== 'acknowledged') continue;
      entry.item = { ...entry.item, state: 'active', updatedAt: now() };
      saved.delete(entry.item.id);
      changed = true;
    }
    if (changed) { persist(); return publish(true); }
    return snapshot();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    listener(snapshot(), wallSnapshot());
    return () => listeners.delete(listener);
  }

  return { sync, acknowledge, acknowledgeAll, reactivate, snapshot, wallSnapshot, subscribe };
}

function registerAttentionIpc({ ipcMain, store, isTrustedSender = () => false }) {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) return null;
    return fn(...args);
  });
  handle('attention:get', () => store.snapshot());
  handle('attention:wall', () => store.wallSnapshot());
  handle('attention:sync', (items) => store.sync(items));
  handle('attention:ack', (change) => store.acknowledge(change));
  handle('attention:ack-all', (changes) => store.acknowledgeAll(changes));
  handle('attention:reactivate', () => store.reactivate());
}

module.exports = { createAttentionStore, registerAttentionIpc, MAX_RESOLVED, STATES };

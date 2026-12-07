'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** @typedef {import('./types.js').Collector} Collector */

const ROOT = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
const TAIL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 5;

const clampPct = (n) => Math.min(100, Math.max(0, n));

/** resets_at is epoch seconds in Codex rollouts; tolerate ISO strings and milliseconds too. */
function resetIso(v) {
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const t = new Date(n > 1e12 ? n : n * 1000);
  return Number.isFinite(t.getTime()) ? t.toISOString() : null;
}

function labelFor(minutes) {
  const m = Number(minutes);
  if (m === 300) return 'Codex · session (5-hour)';
  if (m === 10080) return 'Codex · week';
  if (m === 43200) return 'Codex · month';
  if (Number.isFinite(m) && m > 0) {
    if (m % 1440 === 0) return `Codex · ${m / 1440}-day`;
    if (m % 60 === 0) return `Codex · ${m / 60}-hour`;
    return `Codex · ${m}-minute`;
  }
  return 'Codex · window';
}

/** Pure: a rate_limits object from a token_count event -> snapshot data. Never throws. */
function mapRateLimits(rl, atMs) {
  const plan = rl && typeof rl.plan_type === 'string' ? rl.plan_type : null;
  const note = plan ? `${plan[0].toUpperCase()}${plan.slice(1)} plan` : undefined;
  const windows = [];
  for (const raw of [rl && rl.primary, rl && rl.secondary]) {
    if (!raw || typeof raw !== 'object') continue;
    const pct = Number(raw.used_percent);
    if (!Number.isFinite(pct)) continue;
    windows.push({
      label: labelFor(raw.window_minutes),
      percentUsed: clampPct(pct),
      resetsAt: resetIso(raw.resets_at),
      ...(note ? { note } : {}),
    });
  }
  return {
    windows,
    ...(plan ? { planType: plan } : {}),
    ...(Number.isFinite(atMs) ? { capturedAt: new Date(atMs).toISOString() } : {}),
  };
}

function readTail(file, max = TAIL_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - max);
    const len = size - start;
    if (!len) return '';
    const buf = Buffer.alloc(len);
    const read = fs.readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, read).toString('utf8');
    if (start === 0) return text;
    const cut = text.indexOf('\n'); // first line is likely partial
    return cut >= 0 ? text.slice(cut + 1) : '';
  } finally {
    fs.closeSync(fd);
  }
}

// Newest session files first; a resumed session keeps writing to its original day's file.
function sessionFiles(root, max = MAX_FILES) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try { out.push({ file: p, mtime: fs.statSync(p).mtimeMs }); } catch { /* vanished */ }
      }
    }
  };
  walk(root);
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, max);
}

function latestRateLimits(file) {
  const text = readTail(file);
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  let newestEmpty = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('rate_limits')) continue;
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    const p = o && o.payload;
    if (!p || p.type !== 'token_count' || !p.rate_limits) continue;
    const t = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    const hit = { rateLimits: p.rate_limits, at: Number.isFinite(t) ? t : fs.statSync(file).mtimeMs };
    if (mapRateLimits(hit.rateLimits, hit.at).windows.length) return hit;
    newestEmpty = newestEmpty || hit;
  }
  return newestEmpty;
}

/** Pure read of the newest usable Codex reading, or an exact no-data reason. */
function readCodexUsage(root = ROOT, now = Date.now()) {
  const dir = root === undefined ? ROOT : root;
  const no = (reason, data = {}) => ({ source: 'codex-usage', health: 'no-data', at: now, data: { windows: [], reason, ...data } });
  try {
    if (!fs.existsSync(dir)) return no(`Codex sessions folder not found: ${dir}`);
    let empty = null;
    for (const f of sessionFiles(dir)) {
      const hit = latestRateLimits(f.file);
      if (!hit) continue;
      const data = mapRateLimits(hit.rateLimits, hit.at);
      const snap = { source: 'codex-usage', health: data.windows.length ? 'ok' : 'no-data', at: now, data };
      if (data.windows.length) return snap;
      if (!empty) empty = snap;
    }
    if (empty) return no('The latest Codex rate-limit event has no quota windows', { capturedAt: empty.data.capturedAt, planType: empty.data.planType });
    return no('No Codex rate-limit event was found in recent sessions');
  } catch (e) {
    return { source: 'codex-usage', health: 'degraded', at: now, data: { windows: [], reason: `Codex usage read failed: ${e && e.message ? e.message : e}` } };
  }
}

/**
 * @param {string} [root]
 * @param {{ intervalMs?: number }} [opts]
 * @returns {Collector}
 */
function codexUsage(root, opts) {
  const dir = root === undefined ? ROOT : root;
  const { intervalMs = 30000 } = opts || {};

  return {
    id: 'codex-usage',
    async start(emit) {
      let stopped = false;
      let lastKey = null;

      const out = (health, data) => {
        if (stopped) return;
        const key = health + JSON.stringify(data);
        if (key === lastKey) return;
        lastKey = key;
        try { emit({ source: 'codex-usage', health, at: Date.now(), data }); } catch { /* a throwing emit must not break the collector */ }
      };

      const poll = () => {
        if (stopped) return;
        const snap = readCodexUsage(dir);
        out(snap.health, snap.data);
      };

      poll();
      const timer = setInterval(poll, intervalMs);
      if (timer.unref) timer.unref();
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}

module.exports = { codexUsage, readCodexUsage, mapRateLimits, labelFor };

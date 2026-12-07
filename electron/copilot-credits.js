'use strict';
const childProcess = require('node:child_process');
const { resolveCommand } = require('./session');

// GitHub's own monthly Copilot AI-credit count, read through the gh CLI so the
// app never handles the GitHub token. It counts all Copilot use (VS Code, CLI,
// this app), which the app's per-job totals cannot see.
const EVERY_MS = 30 * 60 * 1000;
const FIRST_MS = 30 * 1000;
const DEFAULT_ALLOWANCE = 1500;

function ghJson(args, { execFile = childProcess.execFile, gh = resolveCommand('gh') } = {}) {
  return new Promise((resolve, reject) => {
    execFile(gh, args, { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) { reject(new Error(err.code === 'ENOENT' ? 'gh is not installed' : String(err.message || err).split('\n')[0].slice(0, 160))); return; }
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('gh returned no JSON')); }
    });
  });
}

/** Used credits this month from a billing usage summary, or null. */
function creditsFrom(summary) {
  const items = summary && Array.isArray(summary.usageItems) ? summary.usageItems : [];
  const hits = items.filter((i) => i && /copilot/i.test(String(i.product)) && /ai_unit|ai credit/i.test(String(i.sku)) && Number.isFinite(i.grossQuantity));
  return hits.length ? hits.reduce((n, i) => n + i.grossQuantity, 0) : null;
}

function nextMonthUtc(nowMs) {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

function createCopilotCredits({ emit, getAllowance = () => DEFAULT_ALLOWANCE, run = ghJson, now = Date.now, later = setTimeout, clear = clearTimeout } = {}) {
  let login = null;
  let timer = null;
  let hadReading = false; // a later gh failure keeps the last good reading
  async function runOnce() {
    const at = now();
    try {
      if (!login) login = String((await run(['api', 'user'])).login || '');
      if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) { login = null; throw new Error('gh is not signed in'); }
      const used = creditsFrom(await run(['api', `users/${login}/settings/billing/usage/summary`]));
      if (used === null) throw new Error('no Copilot credits in the billing summary');
      const limit = Number(getAllowance()) > 0 ? Number(getAllowance()) : DEFAULT_ALLOWANCE;
      const w = { label: 'Copilot · month (GitHub)', percentUsed: Math.min(100, (used / limit) * 100), used: Math.round(used * 10) / 10, limit, unit: 'credits', resetsAt: nextMonthUtc(at) };
      hadReading = true;
      emit('snapshot', { source: 'copilot-usage', health: 'ok', at, data: { windows: [w], capturedAt: new Date(at).toISOString() } });
      return w;
    } catch (e) {
      if (!hadReading) emit('snapshot', { source: 'copilot-usage', health: 'no-data', at, data: { windows: [], reason: e.message } });
      return null;
    }
  }
  return {
    runOnce,
    start() {
      const tick = (ms) => { timer = later(() => { void runOnce(); tick(EVERY_MS); }, ms); };
      tick(FIRST_MS);
    },
    stop() { if (timer) clear(timer); timer = null; },
  };
}

module.exports = { createCopilotCredits, creditsFrom, DEFAULT_ALLOWANCE };

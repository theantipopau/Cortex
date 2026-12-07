'use strict';

/**
 * @typedef {import('./types.js').Collector} Collector
 * @typedef {import('./types.js').Snapshot} Snapshot
 */

/**
 * ASSUMED raw shape (adjust ONLY in mapUsage if the real endpoint differs):
 *   { windows: [ { label: string, percent_used: number, resets_at: string(ISO) } ] }
 * @typedef {{ windows?: Array<{ label?: string, percent_used?: number|string, resets_at?: string }> }} UsageResponse
 * Same shape, entered by hand when no token/fetch is available.
 * @typedef {UsageResponse} ManualUsage
 * @typedef {{ label: string, percentUsed: number, resetsAt: string|null }} UsageWindow
 */

const GENERIC_ERROR = 'usage fetch failed'; // never echo raw errors: they may contain a token

/**
 * Pure: raw response -> UsageWindow[]. Never throws.
 * percentUsed clamped to 0..100 (non-numeric -> 0); invalid/missing date -> resetsAt null.
 * @param {unknown} raw
 * @returns {UsageWindow[]}
 */
function mapUsage(raw) {
  const list = raw && Array.isArray(raw.windows) ? raw.windows : [];
  return list
    .filter((w) => w && typeof w === 'object' && typeof w.label === 'string')
    .map((w) => {
      const n = Number(w.percent_used);
      const t = typeof w.resets_at === 'string' ? new Date(w.resets_at) : null;
      return {
        label: w.label,
        percentUsed: Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0,
        resetsAt: t && !Number.isNaN(t.getTime()) ? t.toISOString() : null,
      };
    });
}

// real reader pending Alex approval (reads ~/.claude/.credentials.json)
async function defaultReadToken() {
  return null;
}

/**
 * @param {{ readToken: () => Promise<string|null>, fetchUsage: (token: string) => Promise<UsageResponse>, manual?: ManualUsage, intervalMs?: number }} opts
 * @returns {Collector}
 */
function claudeUsage(opts) {
  const { readToken = defaultReadToken, fetchUsage, manual, intervalMs = 60000 } = opts || {};

  async function poll(emit, state) {
    const out = (health, data) => {
      if (state.stopped) return; // in-flight poll must not emit after stop
      try {
        emit({ source: 'claude-usage', health, at: Date.now(), data });
      } catch {
        // a throwing emit must not break this collector or the process
      }
    };
    const manualWindows = manual ? mapUsage(manual) : null;
    let token = null;
    try {
      token = await readToken();
    } catch {
      token = null;
    }
    if (!token) {
      return manualWindows ? out('degraded', { windows: manualWindows }) : out('no-data', { windows: [] });
    }
    try {
      out('ok', { windows: mapUsage(await fetchUsage(token)) });
    } catch {
      out('degraded', { windows: manualWindows || [], error: GENERIC_ERROR });
    }
  }

  return {
    id: 'claude-usage',
    async start(emit) {
      const state = { stopped: false };
      await poll(emit, state);
      const timer = setInterval(() => poll(emit, state).catch(() => {}), intervalMs);
      timer.unref();
      return () => {
        state.stopped = true;
        clearInterval(timer);
      };
    },
  };
}

module.exports = { claudeUsage, mapUsage, defaultReadToken };

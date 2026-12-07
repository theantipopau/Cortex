'use strict';
const net = require('node:net');

// Is the internet path slow? Times a plain TCP connect (nothing is sent) to two public anycast resolvers.
// 22-24 Nov: a home fibre link was down and traffic went over Wi-Fi backhaul: 1-2 s round trips, every
// Freebuff start timed out and half of the Home Assistant writes failed, with nothing saying why.
const TARGETS = [['1.1.1.1', 443], ['8.8.8.8', 443]];
const SLOW_MS = 400;
const TIMEOUT_MS = 5000;
const INTERVAL_MS = 2 * 60000;

function connectMs(host, port, { timeoutMs = TIMEOUT_MS, now = Date.now } = {}) {
  return new Promise((resolve) => {
    const start = now();
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(null));
    s.once('connect', () => done(now() - start));
    s.once('error', () => done(null));
  });
}

/** probe(host, port) -> ms or null. emit(state) on a change. */
/** confirm: readings in a row a new status needs before it counts (the first reading always counts). */
function createNetHealth({ probe = connectMs, intervalMs = INTERVAL_MS, emit = () => {}, now = Date.now, confirm = 1 } = {}) {
  let state = { status: 'unknown', ms: null, at: 0 };
  let timer = null;
  let candidate = null;
  let streak = 0;

  async function check() {
    const times = [];
    for (const [h, p] of TARGETS) times.push(await probe(h, p)); // one after another: parallel connects skew each other
    const ok = times.filter((t) => Number.isFinite(t));
    const best = ok.length ? Math.min(...ok) : null;
    const status = best === null ? 'down' : best > SLOW_MS ? 'slow' : 'ok';
    const prev = state.status;
    if (status !== prev && prev !== 'unknown') {
      streak = status === candidate ? streak + 1 : 1;
      candidate = status;
      if (streak < confirm) return state; // one odd reading is not a change
    }
    candidate = null; streak = 0;
    state = { status, ms: best, at: now() };
    if (status !== prev) { try { emit(state); } catch { /* best effort */ } }
    return state;
  }

  return {
    start() {
      if (timer) return;
      void check();
      timer = setInterval(() => { void check(); }, intervalMs);
      if (timer.unref) timer.unref();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
    check,
    info: () => ({ ...state }),
    /** Short text for an error or a status line when the network is bad, else null. */
    note() {
      if (state.status === 'slow') return `network slow: internet round trip ${(state.ms / 1000).toFixed(1)} s`;
      if (state.status === 'down') return 'network down: the internet did not answer';
      return null;
    },
  };
}

module.exports = { createNetHealth, connectMs, SLOW_MS };

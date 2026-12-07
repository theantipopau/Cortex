'use strict';

// Network monitor for the System tab: ping latency to hosts the user lists (GPU and CPU come from
// telemetry.js), and an alert when the gateway is slow while the
// LAN is fast (a broken uplink: on 16 Nov the house fibre link died that way). Light: one ping per host
// every 30 s, only while the app is open.
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const ROLES = ['gateway', 'lan', 'internet', 'other'];
const HISTORY = 20;
const SLOW_GATEWAY_MS = 150;
const FAST_LAN_MS = 10;
const ALERT_GAP_MS = 30 * 60 * 1000;

function parsePing(out) {
  const m = /time[=<](\d+(?:\.\d+)?)\s*ms/i.exec(String(out || ''));
  return m ? Math.max(0, Number(m[1])) : null;
}

/** The uplink-down signature: every gateway slow or silent while some LAN host answers fast. */
function uplinkDown(hosts) {
  const gw = hosts.filter((h) => h.role === 'gateway' && h.history.length);
  const lan = hosts.filter((h) => h.role === 'lan' && h.ms !== null);
  if (!gw.length || !lan.length) return null;
  const slow = gw.every((h) => h.ms === null || h.ms > SLOW_GATEWAY_MS);
  const fast = lan.some((h) => h.ms <= FAST_LAN_MS);
  return slow && fast ? `${gw.map((h) => `${h.name} ${h.ms === null ? 'not answering' : `${h.ms} ms`}`).join(', ')} while ${lan.filter((h) => h.ms <= FAST_LAN_MS).map((h) => `${h.name} ${h.ms} ms`).join(', ')}` : null;
}

function createNetSys({ execFile, store, extraHosts = () => [], emit = () => {}, notify = () => {}, now = Date.now, intervalMs = 30000, platform = process.platform }) {
  const cfg = () => store.get() || {};
  const history = new Map(); // host -> [ms|null]
  let timer = null; let lastAlert = -Infinity; let state = null;
  const run = (cmd, args, timeout) => new Promise((resolve) => {
    try { execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err && !stdout ? '' : String(stdout || ''))); } catch { resolve(''); }
  });
  const hosts = () => {
    const list = (Array.isArray(cfg().hosts) ? cfg().hosts : [{ name: 'Internet', host: '1.1.1.1', role: 'internet' }]).concat(extraHosts());
    const seen = new Set();
    return list.filter((h) => h && HOST_RE.test(h.host) && !seen.has(h.host) && seen.add(h.host));
  };
  async function tick() {
    const list = hosts();
    const results = await Promise.all(list.map(async (h) => {
      const ms = parsePing(await run('ping', platform === 'win32' ? ['-n', '1', '-w', '1000', h.host] : ['-c', '1', '-W', '1', h.host], 3000));
      const hist = (history.get(h.host) || []).concat([ms]).slice(-HISTORY);
      history.set(h.host, hist);
      return { name: String(h.name || h.host).slice(0, 40), host: h.host, role: ROLES.includes(h.role) ? h.role : 'other', ms, history: hist };
    }));
    for (const k of history.keys()) if (!list.some((h) => h.host === k)) history.delete(k);
    const down = uplinkDown(results);
    if (down && now() - lastAlert > ALERT_GAP_MS) {
      lastAlert = now();
      try { notify({ kind: 'info', message: `Network: the uplink looks down (${down}).` }); } catch { /* best effort */ }
    }
    state = { at: now(), hosts: results, uplinkDown: down };
    try { emit(state); } catch { /* renderer gone */ }
    return state;
  }
  return {
    tick,
    state: () => state,
    hosts: () => hosts().map((h) => ({ name: h.name, host: h.host, role: h.role || 'other' })),
    setHosts(list) {
      if (!Array.isArray(list) || list.length > 16) throw new Error('up to 16 hosts');
      const clean = list.map((h) => ({ name: String(h && h.name || h && h.host || '').trim().slice(0, 40), host: String(h && h.host || '').trim(), role: ROLES.includes(h && h.role) ? h.role : 'other' }));
      const bad = clean.find((h) => !HOST_RE.test(h.host));
      if (bad) throw new Error(`"${bad.host}" is not a host name or IP address`);
      store.set({ ...cfg(), hosts: clean });
      return this.hosts();
    },
    start() { if (timer) return; const loop = async () => { await tick().catch(() => {}); timer = setTimeout(loop, intervalMs); if (timer.unref) timer.unref(); }; void loop(); },
    stop() { clearTimeout(timer); timer = null; },
  };
}

module.exports = { createNetSys, parsePing, uplinkDown, HOST_RE };

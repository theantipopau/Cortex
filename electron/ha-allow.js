'use strict';
const dns = require('node:dns');

// Who may use Cortex's Home Assistant services (voice and tools): the Home Assistant machine from
// Settings, Connections (its URL host, resolved) and this PC. Re-resolved every 5 minutes.
const LOCAL = new Set(['127.0.0.1', '::1']);
const TTL_MS = 5 * 60000;

function createHaAllow({ getUrl, lookup = (host) => dns.promises.lookup(host, { all: true }), now = Date.now }) {
  let cache = { key: null, at: 0, ips: new Set() };
  return async (remote) => {
    const ip = String(remote || '').replace(/^::ffff:/, '');
    if (LOCAL.has(ip)) return true;
    let host = null;
    try { host = new URL(getUrl()).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
    if (cache.key !== host || now() - cache.at > TTL_MS) {
      let ips = new Set();
      try { ips = new Set((await lookup(host)).map((a) => String(a.address).replace(/^::ffff:/, ''))); } catch { /* unknown host: nobody */ }
      cache = { key: host, at: now(), ips };
    }
    return cache.ips.has(ip);
  };
}

module.exports = { createHaAllow };

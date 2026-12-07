'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

const TIMEOUT_MS = 5000;
const NOTIFY_RE = /^[a-z0-9_]+$/;
const INPUT_TEXT_RE = /^input_text\.[a-z0-9_]+$/;

const isHttpUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try { const u = new URL(v); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && !u.search && !u.hash; } catch { return false; }
};
const normalize = (v) => v.replace(/\/+$/, '');
const hostOf = (v) => { try { return new URL(v).host; } catch { return null; } };

/** GET with an AbortController timeout. Resolves to the HTTP status, or null on network error/timeout. */
async function probe(fetch, url, headers, { setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}) {
  const ac = new AbortController();
  const timer = setTimeoutFn(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { method: 'GET', headers, signal: ac.signal, redirect: 'error' });
    return r.status;
  } catch { return null; } finally { clearTimeoutFn(timer); }
}

// ponytail: plain setInterval, no backoff; add if probes ever get heavy
const defaultSchedule = (fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return () => clearInterval(t); };

/** Single-file store: get() -> value|null, set(value|null) (null deletes). */
// A crash mid-write must not destroy a saved secret or setting: write a temp file, then rename over.
function writeFileAtomic(file, text, fs = nodeFs) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw e;
  }
}

function fileStore({ file, fs = nodeFs, encode = (v) => v, decode = (v) => v }) {
  return {
    get() {
      try { return decode(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; }
    },
    set(v) {
      if (v === null) { fs.rmSync(file, { force: true }); return; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, JSON.stringify(encode(v)), fs);
    },
  };
}

/** Token encrypted with Electron safeStorage; refuses to save (never plain text) when unavailable. */
function createSafeStorageStore({ file, safeStorage, fs = nodeFs }) {
  const s = fileStore({
    file, fs,
    encode: (v) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage (OS encryption) is unavailable; the token was not saved.');
      return { url: v.url, enc: safeStorage.encryptString(v.token).toString('base64'), ...(v.notifyService ? { notifyService: v.notifyService } : {}) };
    },
    decode: (j) => {
      if (!safeStorage.isEncryptionAvailable()) return null;
      return { url: j.url, token: safeStorage.decryptString(Buffer.from(j.enc, 'base64')), ...(j.notifyService ? { notifyService: j.notifyService } : {}) };
    },
  });
  return s;
}

/**
 * store: { get(): {url, token}|null, set(v|null) }. The token never leaves this closure
 * except in the Authorization header of GET <url>/api/.
 */
function createHomeAssistant({
  store, fetch: rawFetch = globalThis.fetch, intervalMs = 60000, emit, schedule = defaultSchedule,
  setTimeoutFn, clearTimeoutFn, now = Date.now, onResult = () => {},
}) {
  // 19-21 Nov: about every other sensor write after an idle gap failed with a network error and the
  // next one, seconds later, worked: a keep-alive socket Home Assistant had already closed. One
  // immediate retry on a network error (never on a timeout or an HTTP status) absorbs it.
  const fetch = async (url, opts) => {
    try { return await rawFetch(url, opts); } catch (e) {
      if ((opts && opts.signal && opts.signal.aborted) || (e && e.name === 'AbortError')) throw e;
      return rawFetch(url, opts);
    }
  };
  let current = 'not-configured';
  let host = null;
  let cancel = null;
  let gen = 0; // bumped by configure/clear so an older in-flight probe cannot overwrite a newer result
  // Pushes and sensor writes failed silently (15 Nov): keep the last result of each so Settings and the log show why.
  const last = { push: null, sensor: null };
  const record = (kind, ok, status, reason = null) => {
    const prev = last[kind];
    last[kind] = { ok, status, reason, at: now() };
    if (!prev || prev.ok !== ok || prev.status !== status) { try { onResult(kind, last[kind]); } catch { /* logging must not break a push */ } }
    return ok;
  };
  const info = () => {
    const cfg = store.get();
    const last4 = cfg && typeof cfg.token === 'string' && cfg.token ? cfg.token.slice(-4) : null;
    return { status: current, host, last4, url: cfg && typeof cfg.url === 'string' ? cfg.url : null,
      ...(last.push ? { lastPush: last.push } : {}), ...(last.sensor ? { lastSensor: last.sensor } : {}) };
  };

  async function check() {
    const g = gen;
    const cfg = store.get();
    let next, nextHost = null;
    if (!cfg || !isHttpUrl(cfg.url) || typeof cfg.token !== 'string' || !cfg.token) {
      next = 'not-configured';
    } else {
      nextHost = hostOf(cfg.url);
      const code = await probe(fetch, new URL('api/', `${normalize(cfg.url)}/`).href, { Authorization: `Bearer ${cfg.token}` }, { setTimeoutFn, clearTimeoutFn });
      next = code === 200 ? 'connected' : code === 401 || code === 403 ? 'unauthorized' : 'unreachable';
    }
    if (g !== gen) return info();
    current = next; host = nextHost;
    try { emit('snapshot', {
      source: 'home-assistant', health: current === 'connected' ? 'ok' : current === 'not-configured' ? 'no-data' : 'degraded',
      at: now(), data: { status: current, host },
    }); } catch { /* emit must not break probing */ }
    return info();
  }

  return {
    status: () => current,
    info,
    check,
    async configure({ url, token } = {}) {
      if (!isHttpUrl(url)) throw new Error('URL must start with http:// or https://');
      if (typeof token !== 'string' || token.length < 1 || token.length > 512) throw new Error('Token must be 1-512 characters');
      const prev = store.get();
      store.set({ url: normalize(url), token, ...(prev && prev.notifyService ? { notifyService: prev.notifyService } : {}) });
      gen++;
      return check();
    },
    /** Optional notify.<service> to push Cortex messages; null/'' turns it off. */
    setNotifyService(name) {
      const cfg = store.get();
      if (!cfg) throw new Error('Connect Home Assistant first');
      const { notifyService, ...rest } = cfg; // eslint-disable-line no-unused-vars
      if (name === null || name === '') { store.set(rest); return null; }
      if (typeof name !== 'string' || !NOTIFY_RE.test(name) || name.length > 100) throw new Error('Notify service must be lowercase letters, digits and underscores');
      store.set({ ...rest, notifyService: name });
      return name;
    },
    notifyService: () => { const c = store.get(); return (c && c.notifyService) || null; },
    /** POST /api/services/notify/<service>; false when no service configured. Errors never carry the token. */
    async notify(title, message, data) {
      const cfg = store.get();
      if (!cfg || !isHttpUrl(cfg.url)) return false;
      if (!cfg.notifyService || !NOTIFY_RE.test(cfg.notifyService)) return record('push', false, null, 'no notify service set');
      const ac = new AbortController();
      const timer = (setTimeoutFn || setTimeout)(() => ac.abort(), TIMEOUT_MS);
      try {
        const r = await fetch(new URL(`api/services/notify/${cfg.notifyService}`, `${normalize(cfg.url)}/`).href, {
          method: 'POST', redirect: 'error', signal: ac.signal,
          headers: { Authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ title, message, ...(data && typeof data === 'object' ? { data } : {}) }),
        });
        return record('push', r.status >= 200 && r.status < 300, r.status);
      } catch (e) { return record('push', false, null, e && e.name === 'AbortError' ? 'timed out' : 'network error'); } finally { (clearTimeoutFn || clearTimeout)(timer); }
    },
    /** Authenticated request to <url>/api/<rel>; { status, json } or null on network error. The token only travels in the header. */
    async call(method, rel, body) {
      const cfg = store.get();
      if (!cfg || !isHttpUrl(cfg.url) || typeof cfg.token !== 'string' || !cfg.token) return null;
      const ac = new AbortController();
      const timer = (setTimeoutFn || setTimeout)(() => ac.abort(), TIMEOUT_MS);
      try {
        const r = await fetch(new URL(`api/${rel}`, `${normalize(cfg.url)}/`).href, {
          method, redirect: 'error', signal: ac.signal,
          headers: { Authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        let json = null;
        if (method === 'GET') { try { json = await r.json(); } catch { /* no body */ } }
        return { status: r.status, json };
      } catch { return null; } finally { (clearTimeoutFn || clearTimeout)(timer); }
    },
    /** State string of an input_text entity; null on any problem or invalid id. */
    async inputText(entityId) {
      if (!INPUT_TEXT_RE.test(String(entityId))) return null;
      const r = await this.call('GET', `states/${entityId}`);
      return r && r.status === 200 && r.json && typeof r.json.state === 'string' ? r.json.state : null;
    },
    async clearInputText(entityId) {
      if (!INPUT_TEXT_RE.test(String(entityId))) return false;
      const r = await this.call('POST', 'services/input_text/set_value', { entity_id: entityId, value: '' });
      return !!r && r.status >= 200 && r.status < 300;
    },
    /** POST /api/states/sensor.cortex_<name> (not persisted by HA: callers re-push). */
    async pushSensor(name, state, attributes) {
      if (!NOTIFY_RE.test(String(name))) return false;
      const r = await this.call('POST', `states/sensor.cortex_${name}`, { state: String(state), attributes });
      return record('sensor', !!r && r.status >= 200 && r.status < 300, r ? r.status : null, r ? null : 'network error');
    },
    async clear() { store.set(null); gen++; return check(); },
    async start() {
      await check();
      cancel = schedule(() => { check().catch(() => {}); }, intervalMs);
    },
    stop() { if (cancel) cancel(); cancel = null; },
  };
}

module.exports = { writeFileAtomic, INPUT_TEXT_RE, createHomeAssistant, createSafeStorageStore, fileStore, probe, isHttpUrl, normalize, hostOf, defaultSchedule };

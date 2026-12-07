'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { voiceIntent, isYes } = require('./voice-intent');

// Cortex on the phone. A small HTTP server on 127.0.0.1 only: the phone reaches it through
// `tailscale serve` (private HTTPS on the tailnet, which the browser needs for the microphone).
// A phone pairs once with a six-digit code shown in Settings and gets a random token; only its
// SHA-256 hash is stored. No CORS headers, so other web pages cannot call this API.
const HOST = '127.0.0.1';
const DEFAULT_PORT = 5390;
const CODE_MS = 10 * 60000;
const CODE_TRIES = 5;
const MAX_DEVICES = 5;
const MAX_JSON = 8 * 1024;
const MAX_AUDIO = 10 * 1024 * 1024;
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' data: blob:; img-src 'self' data:; connect-src 'self'; worker-src 'self'; font-src 'self'; manifest-src 'self'";
// The installable shell (3.1.6): fixed names only, no data, no token needed. Icons come from the
// look item; until they exist cortex.png stands in. Fonts are the woff2 files Vite already copies
// into client/dist/assets (hashed names), found by their @fontsource prefix.
const SHELL = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
};
const ICONS = { '/icons/apple-touch-icon.png': 'apple-touch-icon.png', '/icons/cortex-512.png': 'cortex-512.png' };
const FONTS = new Set(['sora-latin-600-normal', 'sora-latin-700-normal', 'inter-latin-400-normal', 'inter-latin-600-normal', 'geist-mono-latin-400-normal']);

const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * store: { get(): {devices: [{id, name, hash, createdAt, lastSeen}]}|null, set(v) }
 * assistant: { answer(deviceId, text) -> reply, forget(deviceId) }
 * transcribe(buffer, mime) -> {text}|{error}; speak(text) -> {url}|{error}
 */
function createPhoneServer({
  store, assistant, transcribe, speak, page = null, cortex = null, push = null, port = DEFAULT_PORT,
  shellDir = path.join(__dirname, 'assets', 'phone'), iconsDir = path.join(__dirname, 'assets'),
  fontsDir = path.join(__dirname, '..', 'client', 'dist', 'assets'),
  now = Date.now, maxAudio = MAX_AUDIO, log = (m) => console.warn(m),
}) {
  let server = null;
  let boundPort = null;
  let code = null; // { value, expiresAt, misses }
  let lastError = null;
  const busy = new Set(); // device ids with an answer in flight
  const pending = new Map(); // confirm token -> { deviceId, id, optionId, expiresAt }: a read-back waiting for yes
  const CONFIRM_MS = 2 * 60000;

  const list = () => { const v = store.get(); return v && Array.isArray(v.devices) ? v.devices : []; };
  const devices = () => { const on = new Set(push ? push.devicesWithPush() : []); return list().map(({ id, name, createdAt, lastSeen }) => ({ id, name, createdAt, lastSeen, push: on.has(id) })); };
  const save = (devices) => store.set({ ...(store.get() || {}), devices });

  function deviceFor(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const h = hash(m[1]);
    return list().find((d) => typeof d.hash === 'string' && same(d.hash, h)) || null;
  }

  function send(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      ...(type.startsWith('text/html') ? { 'content-security-policy': CSP } : {}) });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const tooLarge = () => Object.assign(new Error('too large'), { status: 413 });
      if (Number(req.headers['content-length']) > limit) { req.resume(); reject(tooLarge()); return; }
      const chunks = []; let size = 0; let over = false;
      // Past the limit, keep draining without storing so the 413 still reaches the phone.
      req.on('data', (c) => {
        if (over) return;
        size += c.length;
        if (size > limit) { over = true; chunks.length = 0; reject(tooLarge()); return; }
        chunks.push(c);
      });
      req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
      req.on('error', reject);
    });
  }

  async function readJson(req) {
    const buf = await readBody(req, MAX_JSON);
    try { const v = JSON.parse(buf.toString('utf8') || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  }

  async function pair(req, res) {
    const body = await readJson(req);
    const ok = code && now() < code.expiresAt && typeof body.code === 'string' && same(hash(body.code), hash(code.value));
    if (!ok) {
      if (code && ++code.misses >= CODE_TRIES) code = null;
      return send(res, 403, { error: 'That code is wrong or has expired. Make a new one in Cortex Settings.' });
    }
    code = null;
    const token = crypto.randomBytes(32).toString('base64url');
    const device = { id: crypto.randomBytes(6).toString('hex'), name: String(body.name || 'Phone').replace(/[^\w .'-]/g, '').slice(0, 40) || 'Phone', hash: hash(token), createdAt: now(), lastSeen: now() };
    save([...list(), device].slice(-MAX_DEVICES));
    return send(res, 200, { token, name: device.name });
  }

  async function ask(req, res, device) {
    if (busy.has(device.id)) return send(res, 429, { error: 'Still answering your last question.' });
    busy.add(device.id);
    try {
      save(list().map((d) => (d.id === device.id ? { ...d, lastSeen: now() } : d)));
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      let heard;
      if (type.startsWith('audio/')) {
        const heardR = await transcribe(await readBody(req, maxAudio), type);
        if (!heardR || heardR.error) return send(res, 422, { error: (heardR && heardR.error) || 'nothing heard' });
        heard = String(heardR.text);
      } else {
        heard = String((await readJson(req)).text || '').trim().slice(0, 1000);
        if (!heard) return send(res, 400, { error: 'Say or type a question.' });
      }
      let reply;
      try { reply = await assistant.answer(device.id, heard); } catch (e) { return send(res, 502, { heard, error: `No answer: ${e && e.message ? e.message : e}` }); }
      const sp = await Promise.resolve(speak(reply)).catch((e) => ({ error: e && e.message }));
      return send(res, 200, { heard, reply, audio: sp && sp.url ? sp.url : null, ...(sp && sp.error ? { speakError: String(sp.error) } : {}) });
    } finally { busy.delete(device.id); }
  }

  // Data routes (3.1.6 phone app). cortex = { attention, decisions, chat, jobs }; only the
  // listed fields go to the phone, never full job output.
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  const arr = (v) => (Array.isArray(v) ? v : []);
  async function data(req, res, path) {
    if (!cortex) return send(res, 404, { error: 'not found' });
    const jobs = async () => arr(await cortex.jobs.list());
    if (req.method === 'GET' && path === '/api/needs') {
      return send(res, 200, {
        attention: arr(await cortex.attention.list()).map((a) => pick(a, ['id', 'title', 'detail', 'severity', 'state'])),
        decisions: arr(await cortex.decisions.list()).map((d) => pick(d, ['id', 'question', 'options', 'recommended', 'blocking'])),
        running: (await jobs()).filter((j) => j.state === 'running').map((j) => ({ id: j.id, worker: j.worker, task: String(j.task || '').slice(0, 120), startedAt: j.startedAt })),
      });
    }
    if (req.method === 'GET' && path === '/api/jobs') {
      return send(res, 200, { jobs: (await jobs()).slice(-30).map((j) => ({ id: j.id, worker: j.worker, state: j.state, task: String(j.task || '').slice(0, 120), startedAt: j.startedAt, endedAt: j.endedAt, summary: j.summary ? String(j.summary).slice(0, 300) : undefined })) });
    }
    if (req.method === 'GET' && path === '/api/chat') return send(res, 200, { messages: arr(await cortex.chat.read()).slice(-100) });
    if (req.method !== 'POST') return null;
    const body = await readJson(req);
    const id = typeof body.id === 'string' ? body.id : '';
    if (path === '/api/ack') {
      if (!id) return send(res, 400, { error: 'id needed' });
      return send(res, 200, { ok: !!(await cortex.attention.acknowledge(id)) });
    }
    if (path === '/api/decide') {
      // The phone never sets an "always" standing rule; that stays on the desktop.
      if (!id || typeof body.optionId !== 'string' || body.always) return send(res, 400, { error: 'id and optionId needed; always is desktop only' });
      return send(res, 200, { ok: !!(await cortex.decisions.answer(id, body.optionId)) });
    }
    if (path === '/api/chat') {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 4000) return send(res, 400, { error: 'Type 1 to 4000 characters.' });
      await cortex.chat.send(text);
      return send(res, 200, { ok: true });
    }
    return null;
  }

  const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  function shell(p) {
    if (p === '/' || p === '/index.html') { const b = page != null ? page : read(path.join(shellDir, 'index.html')); return b == null ? null : [b, 'text/html; charset=utf-8']; }
    if (SHELL[p]) { const b = read(path.join(shellDir, SHELL[p][0])); return b && [b, SHELL[p][1]]; }
    if (ICONS[p]) { const b = read(path.join(iconsDir, ICONS[p])) || read(path.join(iconsDir, 'cortex.png')); return b && [b, 'image/png']; }
    const f = /^\/fonts\/([a-z0-9-]+)\.woff2$/.exec(p);
    if (f && FONTS.has(f[1])) {
      let names = []; try { names = fs.readdirSync(fontsDir); } catch { /* client not built */ }
      const n = names.find((x) => x.startsWith(`${f[1]}`) && x.endsWith('.woff2') && /^[a-z0-9-]+(?:-[A-Za-z0-9_-]+)?\.woff2$/.test(x));
      const b = n && read(path.join(fontsDir, n));
      return b && [b, 'font/woff2'];
    }
    return null;
  }

  // Spoken (or typed) reply about the item in focus. Audio carries focus and confirm in the query
  // string; JSON carries { text, focus: {kind, id}, confirm, yes }. A decision answer is only read
  // back here and applies on the next request's yes, with the one-time confirm token.
  async function voice(req, res, device, url) {
    if (!cortex) return send(res, 404, { error: 'not found' });
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let heard = ''; let body = {};
    if (type.startsWith('audio/')) {
      const r = await transcribe(await readBody(req, maxAudio), type);
      if (!r || r.error) return send(res, 422, { error: (r && r.error) || 'nothing heard' });
      heard = String(r.text || '').trim().slice(0, 1000);
      const q = url.searchParams;
      body = { confirm: q.get('confirm') || undefined, focus: q.get('kind') ? { kind: q.get('kind'), id: q.get('id') } : null };
    } else {
      body = await readJson(req);
      heard = typeof body.text === 'string' ? body.text.trim().slice(0, 1000) : '';
    }
    const reply = async (out) => {
      const sp = out.say ? await Promise.resolve(speak(out.say)).catch(() => null) : null;
      return send(res, 200, { heard, ...out, audio: sp && sp.url ? sp.url : null });
    };
    for (const [k, v] of pending) if (v.expiresAt < now()) pending.delete(k);
    if (typeof body.confirm === 'string') {
      const p = pending.get(body.confirm);
      if (!p || p.deviceId !== device.id) return send(res, 409, { error: 'That question has expired. Ask again.' });
      pending.delete(body.confirm);
      if (body.yes === true || isYes(heard)) {
        const ok = await cortex.decisions.answer(p.id, p.optionId);
        return reply(ok ? { kind: 'done', say: 'Done.' } : { kind: 'failed', say: 'That card is already answered.' });
      }
      return reply({ kind: 'cancelled', say: 'Very well, I have left it.' });
    }
    if (!heard) return send(res, 400, { error: 'Say or type something.' });
    const f = body.focus && typeof body.focus === 'object' && typeof body.focus.id === 'string' ? { kind: String(body.focus.kind), id: body.focus.id.slice(0, 160) } : null;
    let opts = {};
    if (f && f.kind === 'decision') {
      const d = (await cortex.decisions.list() || []).find((x) => x.id === f.id);
      opts = d ? { options: d.options, recommended: d.recommended } : {};
    }
    const intent = voiceIntent(heard, f, opts);
    if (intent.kind === 'ack') {
      const ok = await cortex.attention.acknowledge(intent.id);
      return reply(ok ? { kind: 'ack', id: intent.id, say: 'Acknowledged.' } : { kind: 'failed', say: 'That matter has changed or gone.' });
    }
    if (intent.kind === 'confirm') {
      const token = crypto.randomBytes(16).toString('base64url');
      pending.set(token, { deviceId: device.id, id: intent.id, optionId: intent.optionId, expiresAt: now() + CONFIRM_MS });
      while (pending.size > 20) pending.delete(pending.keys().next().value);
      return reply({ kind: 'confirm', id: intent.id, optionId: intent.optionId, say: intent.say, confirm: token });
    }
    if (heard.length > 4000) return send(res, 400, { error: 'too long' });
    await cortex.chat.send(heard);
    return reply({ kind: 'message', say: 'I have passed that to Cortex.' });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET') { const hit = shell(url.pathname); if (hit) return send(res, 200, hit[0], hit[1]); }
    if (req.method === 'POST' && url.pathname === '/api/pair') return pair(req, res);
    if (url.pathname.startsWith('/api/')) {
      const device = deviceFor(req);
      if (!device) return send(res, 401, { error: 'This phone is not paired.' });
      if (req.method === 'GET' && url.pathname === '/api/ping') return send(res, 200, { ok: true, name: device.name });
      if (req.method === 'POST' && url.pathname === '/api/ask') return ask(req, res, device);
      if (req.method === 'POST' && url.pathname === '/api/voice') return voice(req, res, device, url);
      if (req.method === 'POST' && url.pathname === '/api/speak') {
        const text = String((await readJson(req)).text || '').trim();
        if (!text || text.length > 600) return send(res, 400, { error: 'Up to 600 characters.' });
        const sp = await Promise.resolve(speak(text)).catch(() => null);
        return send(res, 200, { audio: sp && sp.url ? sp.url : null });
      }
      if (push && url.pathname.startsWith('/api/push/')) {
        if (req.method === 'GET' && url.pathname === '/api/push/key') { const key = push.publicKey(); return key ? send(res, 200, { key }) : send(res, 503, { error: 'Alerts need OS encryption on the PC.' }); }
        if (req.method === 'POST' && url.pathname === '/api/push/subscribe') {
          const body = await readJson(req);
          return push.subscribe(device.id, body.subscription) ? send(res, 200, { ok: true }) : send(res, 400, { error: 'not a push subscription' });
        }
        if (req.method === 'POST' && url.pathname === '/api/push/unsubscribe') { push.unsubscribe(device.id); return send(res, 200, { ok: true }); }
      }
      if (['/api/needs', '/api/ack', '/api/decide', '/api/chat', '/api/jobs'].includes(url.pathname)) {
        const done = await data(req, res, url.pathname);
        if (done !== null) return done;
      }
    }
    return send(res, 404, { error: 'not found' });
  }

  return {
    start() {
      if (server) return Promise.resolve(boundPort);
      return new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => {
          route(req, res).catch((e) => {
            if (res.headersSent) return;
            send(res, e && e.status ? e.status : 500, { error: e && e.status === 413 ? 'Recording too long.' : 'Cortex hit an error.' });
            if (!e || !e.status) log(`phone server: ${e && e.message}`);
          });
        });
        s.once('error', reject);
        s.listen(port, HOST, () => {
          // 3.1.6: an error after a good listen used to hit the settled promise and was lost.
          s.off('error', reject);
          s.on('error', (e) => { lastError = `Stopped: ${e && e.message}`; log(`phone server: ${e && e.message}`); server = null; boundPort = null; });
          server = s; boundPort = s.address().port; resolve(boundPort);
        });
      });
    },
    stop() {
      if (!server) return Promise.resolve();
      const s = server; server = null; boundPort = null;
      return new Promise((r) => s.close(() => r()));
    },
    _server: () => server, // test hook
    info: () => ({ enabled: !!(store.get() || {}).enabled, running: !!server, host: HOST, port: boundPort || port, codeActive: !!(code && now() < code.expiresAt), devices: devices(), ...(lastError ? { error: lastError } : {}) }),
    /** Remembers the choice; starts or stops the server. A failed start is reported in info().error. */
    async setEnabled(on) {
      store.set({ ...(store.get() || {}), enabled: on === true });
      lastError = null;
      if (on === true) {
        try { await this.start(); } catch (e) { lastError = e && e.code === 'EADDRINUSE' ? `Port ${port} is in use by another program.` : `Could not start: ${e && e.message}`; }
      } else await this.stop();
      return this.info();
    },
    /** A fresh six-digit pairing code, valid for ten minutes; replaces any earlier one. */
    newCode() {
      code = { value: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), expiresAt: now() + CODE_MS, misses: 0 };
      return { code: code.value, expiresAt: code.expiresAt };
    },
    devices,
    revoke(id) { save(list().filter((d) => d.id !== id)); assistant.forget(id); if (push) push.unsubscribe(id); return this.devices(); },
  };
}

module.exports = { createPhoneServer, DEFAULT_PORT };

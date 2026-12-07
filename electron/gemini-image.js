'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const TIMEOUT_MS = 90000;
const FILE_RE = /^[\w.-]{1,80}\.png$/;
const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

/**
 * store: { get(): {token}|null, set(v|null) } (safeStorage). counter: { get(): {day,count}|null, set(v) }.
 * The key is only ever sent as the x-goog-api-key header, and never returned.
 */
function createGeminiImage({ store, counter, fetch = globalThis.fetch, now = Date.now, cap = 20, fs = nodeFs }) {
  let mem = null;
  const cnt = counter || { get: () => mem, set: (v) => { mem = v; } };
  const used = () => { const c = cnt.get(); return c && c.day === day(now()) ? c.count : 0; };
  const key = () => { const c = store.get(); if (!c || !c.token) throw new Error('Gemini API key is not set: add it in Cortex settings'); return c.token; };

  async function call(method, url, body) {
    const k = key();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    let r;
    try {
      r = await fetch(url, {
        method, signal: ac.signal, redirect: 'error',
        headers: { 'x-goog-api-key': k, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new Error('Gemini request failed (offline or timed out)'); } finally { clearTimeout(timer); }
    if (!r.ok) {
      // Google's own message says which quota or model failed (e.g. "limit: 0" = no free tier for that model); it never contains the key
      let why = '';
      try { why = String(((await r.json()).error || {}).message || '').replace(/\s+/g, ' ').slice(0, 300); } catch { /* no body */ }
      const e = new Error(`${r.status === 429 ? 'Gemini quota exhausted' : r.status === 400 || r.status === 403 ? 'Gemini rejected the request or key' : 'Gemini request failed'} (HTTP ${r.status})${why ? `: ${why}` : ''}`);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }

  const self = {
    status: () => ({ configured: !!(store.get() || {}).token, used: used(), cap }),
    configure(token) {
      if (typeof token !== 'string' || token.length < 8 || token.length > 512) throw new Error('Key must be 8-512 characters');
      store.set({ url: 'gemini', token });
      return self.status();
    },
    clear() { store.set(null); return self.status(); },
    async listImageModels() {
      const j = await call('GET', `${BASE}/models`);
      return (j.models || [])
        .filter((m) => /image/i.test(m.name || '') && (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')))
        .map((m) => m.name);
    },
    async generate(prompt) {
      if (used() >= cap) throw new Error(`daily image cap reached (${cap}); try again tomorrow`);
      const models = await self.listImageModels();
      if (!models.length) throw new Error('no image-capable Gemini model available for this key');
      // Flash image models first (most likely to have free quota); on a quota error try the next model
      const ordered = [...models].sort((a, b) => /flash/i.test(b) - /flash/i.test(a));
      let j; let last;
      for (const m of ordered.slice(0, 3)) {
        try {
          j = await call('POST', `${BASE}/${m}:generateContent`, {
            contents: [{ parts: [{ text: String(prompt) }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
          });
          break;
        } catch (e) { last = e; if (e.status !== 429) throw e; }
      }
      if (!j) throw last;
      const parts = ((j.candidates || [])[0] || {}).content?.parts || [];
      const img = parts.find((p) => (p.inlineData || p.inline_data || {}).data);
      if (!img) throw new Error('Gemini returned no image (the prompt may have been blocked)');
      const buf = Buffer.from((img.inlineData || img.inline_data).data, 'base64');
      cnt.set({ day: day(now()), count: used() + 1 }); // only successes count
      return buf;
    },
    /** Generate and save to <project>/.cortex/images/<fileName>; never overwrites (-2, -3, ...). */
    async generateToFile(projectPath, prompt, fileName) {
      if (!projectPath) throw new Error('no project loaded');
      if (!FILE_RE.test(fileName) || fileName.includes('..')) throw new Error('fileName must be a plain name ending in .png');
      const buf = await self.generate(prompt);
      const dir = path.join(projectPath, '.cortex', 'images');
      fs.mkdirSync(dir, { recursive: true });
      const base = fileName.slice(0, -4);
      for (let n = 1; n < 1000; n++) {
        const f = path.join(dir, n === 1 ? fileName : `${base}-${n}.png`);
        try { fs.writeFileSync(f, buf, { flag: 'wx' }); return { path: f }; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      throw new Error('too many files with that name');
    },
  };
  return self;
}

module.exports = { createGeminiImage, FILE_RE };

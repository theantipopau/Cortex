'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

const GROQ_STT = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_STT_MODEL = 'whisper-large-v3-turbo';
const MAX_AUDIO = 20 * 1024 * 1024; // Groq's free tier limit is 25 MB; 30 s of opus is far below

const isLocalUrl = (v) => { try { const u = new URL(v); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password; } catch { return false; } };

// CESP v1.0 sound pack (peon-ping / OpenPeon): openpeon.json maps event categories to audio files in the folder.
const PACK_CATEGORIES = ['session.start', 'task.acknowledge', 'task.complete', 'task.error', 'input.required', 'resource.limit'];
const AUDIO = /\.(mp3|wav|ogg)$/i;
const MAX_CLIP = 2 * 1024 * 1024;

/** Reads a pack folder; every file must sit inside it. Returns { name, categories: { cat: [abs] } } or { error }. */
function loadPack(dir, fs = nodeFs) {
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'openpeon.json'), 'utf8')); } catch { return { error: 'No openpeon.json in that folder' }; }
  const root = path.resolve(dir);
  const categories = {};
  for (const cat of PACK_CATEGORIES) {
    const list = (manifest && manifest.categories && manifest.categories[cat] && manifest.categories[cat].sounds) || [];
    const files = list.map((s) => s && typeof s.file === 'string' ? path.resolve(root, s.file) : null)
      .filter((abs) => abs && abs.startsWith(root + path.sep) && AUDIO.test(abs) && fs.existsSync(abs));
    if (files.length) categories[cat] = files;
  }
  if (!Object.keys(categories).length) return { error: 'The pack lists no sound files that exist' };
  return { name: String((manifest && (manifest.display_name || manifest.name)) || path.basename(root)).slice(0, 80), categories };
}

/**
 * Push-to-talk speech to text. A local OpenAI-compatible server (faster-whisper / speaches /
 * whisper.cpp with --convert) is used when its URL is set; otherwise Groq's Whisper with the saved
 * Groq key (the audio then leaves this PC; Settings says so). The key only travels in the header.
 */
function createVoice({ store, getGroqKey = () => null, fetch = globalThis.fetch, timeoutMs = 30000, fs = nodeFs, random = Math.random }) {
  const cfg = () => store.get() || {};
  let pack = null; // cached for cfg().packDir
  const currentPack = () => {
    const dir = cfg().packDir;
    if (!dir) return null;
    if (!pack || pack.dir !== dir) pack = { dir, ...loadPack(dir, fs) };
    return pack.error ? null : pack;
  };
  const engine = () => (cfg().sttUrl ? 'local' : getGroqKey() ? 'groq' : null);
  return {
    info: () => { const p = currentPack(); return { sttUrl: cfg().sttUrl || '', speak: cfg().speak !== false, voiceName: cfg().voiceName || '', neural: cfg().neural === true, neuralVoice: cfg().neuralVoice || 'bm_george', jarvis: cfg().jarvis !== false, engine: engine(), packDir: cfg().packDir || '', packName: p ? p.name : null, packError: cfg().packDir && !p ? (pack && pack.error) || 'pack unreadable' : null }; },
    setPack(dir) {
      if (!dir) { store.set({ ...cfg(), packDir: '' }); pack = null; return this.info(); }
      const p = loadPack(dir, fs);
      if (p.error) return { error: p.error };
      store.set({ ...cfg(), packDir: path.resolve(dir) }); pack = null;
      return this.info();
    },
    /** One random clip for an event category as a data URL, or null (no pack, no clip for it). */
    clip(cat) {
      const p = currentPack();
      const files = p && PACK_CATEGORIES.includes(cat) ? p.categories[cat] : null;
      if (!files || !files.length) return null;
      const abs = files[Math.floor(random() * files.length)];
      try {
        const buf = fs.readFileSync(abs);
        if (buf.length > MAX_CLIP) return null;
        const type = /\.wav$/i.test(abs) ? 'audio/wav' : /\.ogg$/i.test(abs) ? 'audio/ogg' : 'audio/mpeg';
        return `data:${type};base64,${buf.toString('base64')}`;
      } catch { return null; }
    },
    set(v = {}) {
      const next = { ...cfg() };
      if (v.sttUrl !== undefined) {
        const url = String(v.sttUrl || '').trim().replace(/\/+$/, '');
        if (url && !isLocalUrl(url)) throw new Error('The speech server URL must start with http:// or https://');
        next.sttUrl = url;
      }
      if (v.speak !== undefined) next.speak = !!v.speak;
      if (v.voiceName !== undefined) next.voiceName = String(v.voiceName || '').slice(0, 200);
      if (v.neural !== undefined) next.neural = !!v.neural;
      if (v.jarvis !== undefined) next.jarvis = !!v.jarvis;
      if (v.neuralVoice !== undefined && /^[a-z]{2}_[a-z]{2,20}$/.test(String(v.neuralVoice))) next.neuralVoice = String(v.neuralVoice);
      store.set(next);
      return this.info();
    },
    async transcribe(audio, mime = 'audio/webm') {
      const buf = Buffer.from(audio || []);
      if (!buf.length) return { error: 'no audio' };
      if (buf.length > MAX_AUDIO) return { error: 'recording too long' };
      const which = engine();
      if (!which) return { error: 'No speech service: set a local speech server URL in Settings, Voice, or save a Groq key' };
      const url = which === 'local' ? `${cfg().sttUrl}/v1/audio/transcriptions` : GROQ_STT;
      const form = new FormData();
      // The service decodes by file name: iPhones record mp4 (m4a), Firefox ogg.
      const ext = /wav/.test(mime) ? 'wav' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /ogg/.test(mime) ? 'ogg' : 'webm';
      form.append('file', new Blob([buf], { type: mime }), `speech.${ext}`);
      form.append('model', which === 'local' ? 'whisper-1' : GROQ_STT_MODEL);
      form.append('response_format', 'json');
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const r = await fetch(url, { method: 'POST', body: form, signal: ac.signal, redirect: 'error',
          headers: which === 'groq' ? { Authorization: `Bearer ${getGroqKey()}` } : {} });
        if (!r.ok) return { error: `speech service HTTP ${r.status}` };
        const j = await r.json();
        const text = String((j && j.text) || '').trim();
        return text ? { text, engine: which } : { error: 'nothing heard' };
      } catch (e) {
        return { error: e && e.name === 'AbortError' ? 'speech service timed out' : 'speech service not reachable' };
      } finally { clearTimeout(timer); }
    },
  };
}

module.exports = { createVoice, loadPack, PACK_CATEGORIES, GROQ_STT, GROQ_STT_MODEL };

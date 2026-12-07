'use strict';
const net = require('node:net');
const { parseWav, buildWav, jarvisFx } = require('./jarvis-fx');
const { VOICES } = require('./neural-voice');
const { lanAddress } = require('./ha-tools-mcp');

// Home Assistant's voice protocol (Wyoming: JSON line + optional data + PCM payload over TCP).
// Cortex offers speech-to-text (your speech service, Groq Whisper by default) and text-to-speech
// (Kokoro with the JARVIS effect rendered here). Wyoming has no login by design, so only the
// Home Assistant machine may connect (allow(ip)); everything else is dropped on connect.
const DEFAULT_PORT = 10300;
const MAX_EVENT = 16 * 1024 * 1024; // header + data + payload
const MAX_AUDIO = 30 * 16000 * 2 * 2; // 30 s at 16 kHz, 16-bit, stereo at worst
const CHUNK = 4096; // samples per audio-chunk sent back
const ATTRIBUTION = { name: 'Cortex Overlay', url: 'https://github.com/theantipopau/Cortex' };

/** Sentence groups of at most `max` characters (a single over-long sentence is cut at a space). */
function splitText(text, max = 400) {
  const sentences = String(text).replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [];
  const out = [];
  let cur = '';
  for (let s of sentences) {
    while (s.length > max) { const cut = s.lastIndexOf(' ', max) > 0 ? s.lastIndexOf(' ', max) : max; out.push(s.slice(0, cut).trim()); s = s.slice(cut); }
    if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ''; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function encodeEvent(type, data = {}, payload = null) {
  const head = { type, data, ...(payload && payload.length ? { payload_length: payload.length } : {}) };
  return Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), ...(payload && payload.length ? [payload] : [])]);
}

/** Returns a feed(chunk) function that calls onEvent({type, data, payload}) for each whole event. */
function createEventReader(onEvent, { max = MAX_EVENT } = {}) {
  let buf = Buffer.alloc(0);
  let head = null;
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (!head) {
        const nl = buf.indexOf(10);
        if (nl < 0) { if (buf.length > 65536) throw new Error('Wyoming header too long'); return; }
        head = JSON.parse(buf.subarray(0, nl).toString('utf8'));
        buf = buf.subarray(nl + 1);
        head.dl = Number(head.data_length) || 0; head.pl = Number(head.payload_length) || 0;
        if (head.dl + head.pl > max) throw new Error('Wyoming event too large');
      }
      if (buf.length < head.dl + head.pl) return;
      const extra = head.dl ? JSON.parse(buf.subarray(0, head.dl).toString('utf8')) : {};
      const payload = head.pl ? Buffer.from(buf.subarray(head.dl, head.dl + head.pl)) : null;
      buf = buf.subarray(head.dl + head.pl);
      const ev = { type: String(head.type), data: { ...(head.data || {}), ...extra }, payload };
      head = null;
      onEvent(ev);
    }
  };
}

const info = () => ({
  asr: [{
    name: 'cortex-speech', description: 'Cortex speech-to-text (your speech service; Groq Whisper by default)', attribution: ATTRIBUTION, installed: true, version: '1',
    models: [{ name: 'whisper-large-v3-turbo', description: 'Whisper via Cortex', languages: ['en'], attribution: ATTRIBUTION, installed: true, version: '1' }],
  }],
  tts: [{
    name: 'cortex-jarvis', description: 'Cortex JARVIS voice (Kokoro, British, with the JARVIS effect)', attribution: ATTRIBUTION, installed: true, version: '1',
    voices: VOICES.map((v) => ({ name: v, description: `Kokoro ${v.replace('bm_', '')}`, languages: ['en-GB', 'en'], attribution: ATTRIBUTION, installed: true, version: '1', speakers: null })),
  }],
});

/**
 * transcribe(wavBuffer) -> {text}|{error}; speak(text, voice) -> {url: data:audio/wav;base64,...}|{error};
 * fx() -> boolean (JARVIS effect on); allow(ip) -> Promise<boolean>.
 */
function createWyomingServer({ transcribe, speak, fx = () => true, allow, port = DEFAULT_PORT, host = '0.0.0.0', store = { get: () => null, set() {} }, log = (m) => console.warn(m) }) {
  let server = null;
  let boundPort = null;
  let lastError = null;

  function session(sock) {
    const send = (type, data, payload) => { if (!sock.destroyed) sock.write(encodeEvent(type, data, payload)); };
    let audio = null; // { rate, width, channels, chunks, size }
    let busy = Promise.resolve();

    async function synthesize(d) {
      const text = String(d.text || '').trim();
      if (!text) { send('audio-start', { rate: 24000, width: 2, channels: 1 }); send('audio-stop', {}); return; }
      const name = d.voice && typeof d.voice.name === 'string' ? d.voice.name : undefined;
      // Kokoro takes up to 1200 characters: speak sentence groups one after another, so a long
      // morning briefing works and its first words play while the rest is still being made.
      let fmt = null;
      for (const piece of splitText(text)) {
        const r = await speak(piece, name);
        if (!r || !r.url) {
          if (!fmt) { send('error', { text: `Cortex voice: ${(r && r.error) || 'no audio'}`, code: 'tts-failed' }); return; }
          break; // keep what was already spoken
        }
        const wav = parseWav(Buffer.from(r.url.slice(r.url.indexOf(',') + 1), 'base64'));
        const samples = fx() ? jarvisFx(wav.samples, wav.rate) : wav.samples;
        if (!fmt) { fmt = { rate: wav.rate, width: 2, channels: 1 }; send('audio-start', fmt); }
        for (let i = 0; i < samples.length; i += CHUNK) {
          const part = samples.subarray(i, i + CHUNK);
          send('audio-chunk', fmt, Buffer.from(part.buffer, part.byteOffset, part.byteLength));
        }
      }
      send('audio-stop', {});
    }

    async function finishAudio() {
      const a = audio; audio = null;
      if (!a || a.width !== 2) { send('error', { text: 'Cortex speech: only 16-bit audio is supported', code: 'asr-format' }); return; }
      const pcm = Buffer.concat(a.chunks);
      let samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
      if (a.channels > 1) samples = samples.filter((_, i) => i % a.channels === 0); // first channel
      const r = await transcribe(buildWav(Int16Array.from(samples), a.rate));
      if (!r || r.error || typeof r.text !== 'string') { send('error', { text: `Cortex speech: ${(r && r.error) || 'nothing heard'}`, code: 'asr-failed' }); return; }
      send('transcript', { text: r.text });
    }

    function onEvent(ev) {
      const d = ev.data || {};
      switch (ev.type) {
        case 'describe': send('info', info()); break;
        case 'ping': send('pong', {}); break;
        case 'transcribe': audio = null; break;
        case 'audio-start': audio = { rate: Number(d.rate) || 16000, width: Number(d.width) || 2, channels: Number(d.channels) || 1, chunks: [], size: 0 }; break;
        case 'audio-chunk':
          if (!audio) audio = { rate: Number(d.rate) || 16000, width: Number(d.width) || 2, channels: Number(d.channels) || 1, chunks: [], size: 0 };
          if (ev.payload && audio.size + ev.payload.length <= MAX_AUDIO) { audio.chunks.push(ev.payload); audio.size += ev.payload.length; }
          break;
        case 'audio-stop': busy = busy.then(finishAudio); break;
        case 'synthesize': busy = busy.then(() => synthesize(d)); break;
        default: break; // streaming TTS and other events are not offered in info, so they are ignored
      }
      busy = busy.catch((e) => { send('error', { text: `Cortex: ${e && e.message}`, code: 'cortex-error' }); });
    }

    const read = createEventReader(onEvent);
    sock.on('data', (chunk) => { try { read(chunk); } catch (e) { log(`wyoming: ${e.message}`); sock.destroy(); } });
    sock.on('error', () => {});
  }

  const api = {
    start() {
      if (server) return Promise.resolve(boundPort);
      return new Promise((resolve, reject) => {
        const s = net.createServer((sock) => {
          sock.pause();
          Promise.resolve(allow(sock.remoteAddress)).catch(() => false).then((ok) => {
            if (!ok) { sock.destroy(); return; }
            session(sock); sock.resume();
          });
        });
        s.once('error', reject);
        s.listen(port, host, () => {
          // 3.1.6: an error after a good listen used to hit the settled promise and was lost.
          s.off('error', reject);
          s.on('error', (e) => { lastError = `Stopped: ${e && e.message}`; log(`wyoming server: ${e && e.message}`); server = null; boundPort = null; });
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
    port: () => boundPort,
    /** host is the address Home Assistant should use (this PC on the LAN). */
    info: () => ({ enabled: !!(store.get() || {}).enabled, running: !!server, host: host === '0.0.0.0' ? lanAddress() : host, port: boundPort || port, ...(lastError ? { error: lastError } : {}) }),
    async setEnabled(on) {
      store.set({ ...(store.get() || {}), enabled: on === true });
      lastError = null;
      if (on === true) {
        try { await api.start(); } catch (e) { lastError = e && e.code === 'EADDRINUSE' ? `Port ${port} is in use by another program.` : `Could not start: ${e && e.message}`; }
      } else await api.stop();
      return api.info();
    },
  };
  return api;
}

module.exports = { createWyomingServer, encodeEvent, createEventReader, splitText, DEFAULT_PORT };

'use strict';

// The JARVIS-style polish, rendered on the PC so every Home Assistant speaker and the phone app hear it.
// Same chain as the desktop's Web Audio version (client/src/workspace/voiceFx.ts jarvisChain):
// 110 Hz high-pass, +2 dB at 220 Hz, +3.5 dB at 3.2 kHz, +2.5 dB shelf from 9 kHz, a faint copy 14 ms
// behind with a slow 0.6 Hz wobble, then a gentle compressor. Not a copy of any actor's voice.
// ponytail: compressor is a simple feed-forward follower with Web Audio's default 30 dB knee; close, not bit-exact.

/** RBJ cookbook biquad coefficients, normalised by a0. */
function biquad(type, f, fs, { q = Math.SQRT1_2, gainDb = 0 } = {}) {
  const w = (2 * Math.PI * Math.min(f, fs * 0.49)) / fs;
  const cos = Math.cos(w); const sin = Math.sin(w);
  const A = 10 ** (gainDb / 40);
  let b0; let b1; let b2; let a0; let a1; let a2;
  if (type === 'highpass') {
    const al = sin / (2 * q);
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; a0 = 1 + al; a1 = -2 * cos; a2 = 1 - al;
  } else if (type === 'peaking') {
    const al = sin / (2 * q);
    b0 = 1 + al * A; b1 = -2 * cos; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cos; a2 = 1 - al / A;
  } else { // highshelf, slope 1 (as Web Audio)
    const al = (sin / 2) * Math.SQRT2; const s = 2 * Math.sqrt(A) * al;
    b0 = A * ((A + 1) + (A - 1) * cos + s); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - s);
    a0 = (A + 1) - (A - 1) * cos + s; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - s;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

function filter(x, [b0, b1, b2, a1, a2]) {
  const y = new Float64Array(x.length);
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** Int16 mono PCM in, Int16 mono PCM out (same length). */
function jarvisFx(samples, rate, { normalize = true } = {}) {
  const n = samples.length;
  if (!n) return new Int16Array(0);
  let x = Float64Array.from(samples, (v) => v / 32768);
  x = filter(x, biquad('highpass', 110, rate, { q: 10 ** (1 / 20) })); // Web Audio's Q is in dB for high-pass
  x = filter(x, biquad('peaking', 220, rate, { q: 0.9, gainDb: 2 }));
  x = filter(x, biquad('peaking', 3200, rate, { q: 1.1, gainDb: 3.5 }));
  x = filter(x, biquad('highshelf', 9000, rate, { gainDb: 2.5 }));
  // dry + 0.22 x (copy 14 ms behind, wobbling +/-1.5 ms at 0.6 Hz)
  const mixed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const d = (0.014 + 0.0015 * Math.sin((2 * Math.PI * 0.6 * i) / rate)) * rate;
    const p = i - d; const j = Math.floor(p); const f = p - j;
    const late = j >= 0 && j + 1 < n ? x[j] * (1 - f) + x[j + 1] * f : 0;
    mixed[i] = x[i] + 0.22 * late;
  }
  // compressor: threshold -20 dB, ratio 3, knee 30 dB, attack 5 ms, release 200 ms
  const T = -20; const R = 3; const K = 30;
  const att = Math.exp(-1 / (0.005 * rate)); const rel = Math.exp(-1 / (0.2 * rate));
  let env = 0; let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(mixed[i]);
    env = a > env ? att * env + (1 - att) * a : rel * env + (1 - rel) * a;
    const over = 20 * Math.log10(env + 1e-12) - T;
    const knee = over <= -K / 2 ? 0 : over < K / 2 ? ((over + K / 2) ** 2) / (2 * K) : over;
    mixed[i] *= 10 ** (-(knee * (1 - 1 / R)) / 20);
    peak = Math.max(peak, Math.abs(mixed[i]));
  }
  const gain = normalize && peak > 1e-6 ? 0.89 / peak : 1; // about -1 dBFS, like the compressor's makeup gain
  return Int16Array.from(mixed, (v) => Math.max(-32768, Math.min(32767, Math.round(v * gain * 32768))));
}

/** WAV (PCM) -> { rate, channels, width, samples: Int16Array of channel 1 }. */
function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let off = 12; let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); const size = buf.readUInt32LE(off + 4); const body = off + 8;
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), width: buf.readUInt16LE(body + 14) / 8 };
    if (id === 'data') {
      // 16-bit PCM, or 32-bit float (format 3), which is what kokoro-js toWav() writes
      const pcm16 = fmt && fmt.format === 1 && fmt.width === 2;
      const float32 = fmt && fmt.format === 3 && fmt.width === 4;
      if (!pcm16 && !float32) throw new Error('not a WAV file this can read (16-bit PCM or 32-bit float only)');
      const end = Math.min(buf.length, body + size);
      const frame = fmt.width * fmt.channels;
      const frames = Math.floor((end - body) / frame);
      const samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) {
        samples[i] = pcm16 ? buf.readInt16LE(body + i * frame)
          : Math.max(-32768, Math.min(32767, Math.round(buf.readFloatLE(body + i * frame) * 32768)));
      }
      return { rate: fmt.rate, channels: fmt.channels, width: 2, samples };
    }
    off = body + size + (size % 2);
  }
  throw new Error('not a WAV file (no data)');
}

function buildWav(samples, rate) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { jarvisFx, parseWav, buildWav, biquad };

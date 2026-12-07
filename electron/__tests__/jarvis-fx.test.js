'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseWav, buildWav, jarvisFx } = require('../jarvis-fx');

const RATE = 24000;
const tone = (hz, secs, amp = 8000) => Int16Array.from({ length: Math.round(RATE * secs) }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * hz * i) / RATE)));
const rms = (a, from = 0) => Math.sqrt(a.slice(from).reduce((s, v) => s + v * v, 0) / Math.max(1, a.length - from));

test('a WAV survives build and parse, and the parser skips extra chunks', () => {
  const pcm = tone(440, 0.1);
  const wav = buildWav(pcm, RATE);
  const back = parseWav(wav);
  assert.deepStrictEqual([back.rate, back.channels, back.width], [RATE, 1, 2]);
  assert.deepStrictEqual(Array.from(back.samples.slice(0, 50)), Array.from(pcm.slice(0, 50)));
  // a LIST chunk between fmt and data (as some encoders write)
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]);
  const withList = Buffer.concat([wav.subarray(0, 36), list, wav.subarray(36)]);
  withList.writeUInt32LE(withList.length - 8, 4);
  assert.strictEqual(parseWav(withList).samples.length, pcm.length);
  assert.throws(() => parseWav(Buffer.from('not a wav file at all, nope')), /not a WAV/);
});

test('the effect keeps length, stays in range, changes the sound and removes rumble', () => {
  const voice = tone(300, 0.5);
  const out = jarvisFx(voice, RATE);
  assert.strictEqual(out.length, voice.length);
  assert.ok(out.some((v, i) => v !== voice[i]), 'audio is processed');
  assert.ok(out.every((v) => v >= -32768 && v <= 32767));
  const peak = Math.max(...out.map(Math.abs));
  assert.ok(peak > 20000 && peak <= 29500, `peak normalised to about -1 dB (got ${peak})`);
  // 30 Hz rumble is mostly cut by the 110 Hz high-pass, relative to a voice tone at the same level
  const low = jarvisFx(tone(30, 0.5), RATE, { normalize: false });
  const mid = jarvisFx(tone(1000, 0.5), RATE, { normalize: false });
  assert.ok(rms(low, RATE / 10) < rms(mid, RATE / 10) * 0.3, 'rumble cut');
});

test('silence stays silent and an empty clip is fine', () => {
  assert.ok(jarvisFx(new Int16Array(2400), RATE).every((v) => v === 0));
  assert.strictEqual(jarvisFx(new Int16Array(0), RATE).length, 0);
});

test('Kokoro writes 32-bit float WAV: it is read and converted to 16-bit', () => {
  // the shape kokoro-js toWav() writes: format 3 (IEEE float), 32-bit, mono
  const f = Float32Array.from([0, 0.5, -0.5, 1, -1, 1.5]);
  const data = Buffer.from(f.buffer);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(3, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  const w = parseWav(Buffer.concat([h, data]));
  assert.strictEqual(w.rate, RATE);
  assert.deepStrictEqual(Array.from(w.samples), [0, 16384, -16384, 32767, -32768, 32767]);
});

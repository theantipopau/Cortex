'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { createWyomingServer, encodeEvent, createEventReader } = require('../wyoming-server');
const { buildWav, parseWav } = require('../jarvis-fx');

const RATE = 24000;
const tone = Int16Array.from({ length: 2400 }, (_, i) => Math.round(6000 * Math.sin(i / 5)));

async function mk(extra = {}) {
  const seen = { wav: null, spoke: [] };
  const srv = createWyomingServer({
    port: 0, host: '127.0.0.1',
    allow: async (ip) => ip === '127.0.0.1' || ip === '::ffff:127.0.0.1',
    transcribe: async (wav) => { seen.wav = wav; return { text: 'what is cortex doing' }; },
    speak: async (text, voice) => { seen.spoke.push([text, voice]); return { url: `data:audio/wav;base64,${buildWav(tone, RATE).toString('base64')}` }; },
    fx: () => true,
    ...extra,
  });
  const port = await srv.start();
  return { srv, port, seen };
}

/** Connect, send events, collect replies until `until` matches one. */
function talk(port, events, until) {
  return new Promise((resolve, reject) => {
    const got = [];
    const sock = net.connect(port, '127.0.0.1', () => { for (const e of events) sock.write(encodeEvent(e.type, e.data, e.payload)); });
    const read = createEventReader((ev) => { got.push(ev); if (until(ev)) { sock.end(); resolve(got); } });
    sock.on('data', read);
    sock.on('error', (e) => (e.code === 'ECONNRESET' ? resolve(got) : reject(e))); // a refused machine is reset
    sock.on('close', () => resolve(got));
    setTimeout(() => { sock.destroy(); resolve(got); }, 3000);
  });
}

test('events round-trip through the encoder and the chunk-split reader, data merged onto the header', () => {
  const out = [];
  const read = createEventReader((e) => out.push(e));
  const bytes = Buffer.concat([encodeEvent('audio-chunk', { rate: 16000, width: 2, channels: 1 }, Buffer.from([1, 2, 3, 4])), encodeEvent('audio-stop', {})]);
  for (let i = 0; i < bytes.length; i += 7) read(bytes.subarray(i, i + 7)); // split anywhere
  assert.deepStrictEqual(out.map((e) => e.type), ['audio-chunk', 'audio-stop']);
  assert.deepStrictEqual(out[0].data, { rate: 16000, width: 2, channels: 1 });
  assert.deepStrictEqual([...out[0].payload], [1, 2, 3, 4]);
  // separate data block (data_length) is merged on top of header data
  const head = Buffer.from(`${JSON.stringify({ type: 'synthesize', data: { text: 'a' }, data_length: 12 })}\n`);
  const out2 = [];
  createEventReader((e) => out2.push(e))(Buffer.concat([head, Buffer.from('{"text":"b"}')]));
  assert.strictEqual(out2[0].data.text, 'b');
});

test('describe lists Groq Whisper speech-to-text and the Kokoro voices', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const got = await talk(s.port, [{ type: 'describe' }], (e) => e.type === 'info');
  const info = got.find((e) => e.type === 'info').data;
  assert.strictEqual(info.asr[0].models[0].languages[0], 'en');
  assert.ok(info.tts[0].voices.some((v) => v.name === 'bm_george'));
  assert.strictEqual(info.tts[0].installed, true);
});

test('speech-to-text: audio chunks become a 16 kHz WAV for the speech service and a transcript comes back', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const fmt = { rate: 16000, width: 2, channels: 1 };
  const pcm = Buffer.alloc(3200, 1);
  const got = await talk(s.port, [
    { type: 'transcribe', data: { language: 'en' } }, { type: 'audio-start', data: fmt },
    { type: 'audio-chunk', data: fmt, payload: pcm }, { type: 'audio-chunk', data: fmt, payload: pcm }, { type: 'audio-stop', data: {} },
  ], (e) => e.type === 'transcript');
  assert.strictEqual(got.find((e) => e.type === 'transcript').data.text, 'what is cortex doing');
  const wav = parseWav(s.seen.wav);
  assert.strictEqual(wav.rate, 16000);
  assert.strictEqual(wav.samples.length, 3200);
});

test('text-to-speech: Kokoro audio comes back as PCM chunks with the JARVIS effect, in the asked-for voice', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const got = await talk(s.port, [{ type: 'synthesize', data: { text: 'Good morning, Sir.', voice: { name: 'bm_lewis' } } }], (e) => e.type === 'audio-stop');
  assert.deepStrictEqual(s.seen.spoke, [['Good morning, Sir.', 'bm_lewis']]);
  const start = got.find((e) => e.type === 'audio-start');
  assert.deepStrictEqual(start.data, { rate: RATE, width: 2, channels: 1 });
  const pcm = Buffer.concat(got.filter((e) => e.type === 'audio-chunk').map((e) => e.payload));
  assert.strictEqual(pcm.length, tone.length * 2);
  assert.notDeepStrictEqual([...pcm.subarray(0, 40)], [...Buffer.from(tone.buffer).subarray(0, 40)], 'the effect changed the audio');
});

test('without the effect the audio is passed through untouched; a speech failure is an error event', async (t) => {
  const s = await mk({ fx: () => false, transcribe: async () => ({ error: 'speech service HTTP 401' }) });
  t.after(() => s.srv.stop());
  const got = await talk(s.port, [{ type: 'synthesize', data: { text: 'hi' } }], (e) => e.type === 'audio-stop');
  const pcm = Buffer.concat(got.filter((e) => e.type === 'audio-chunk').map((e) => e.payload));
  assert.deepStrictEqual([...pcm], [...Buffer.from(tone.buffer)]);
  const fmt = { rate: 16000, width: 2, channels: 1 };
  const e = await talk(s.port, [{ type: 'transcribe' }, { type: 'audio-start', data: fmt }, { type: 'audio-chunk', data: fmt, payload: Buffer.alloc(64) }, { type: 'audio-stop' }], (x) => x.type === 'error');
  assert.match(e.find((x) => x.type === 'error').data.text, /401/);
});

test('a machine that is not Home Assistant is disconnected at once', async (t) => {
  const s = await mk({ allow: async () => false });
  t.after(() => s.srv.stop());
  const got = await talk(s.port, [{ type: 'describe' }], () => false);
  assert.deepStrictEqual(got, []);
});

test('setEnabled remembers the choice, reports the address Home Assistant should use, and a busy port', async (t) => {
  let v = null;
  const store = { get: () => v, set: (x) => { v = x; } };
  const s = createWyomingServer({ port: 0, host: '127.0.0.1', store, allow: async () => true, transcribe: async () => ({}), speak: async () => ({}) });
  t.after(() => s.stop());
  const on = await s.setEnabled(true);
  assert.deepStrictEqual([on.enabled, on.running, v.enabled], [true, true, true]);
  assert.strictEqual(on.host, '127.0.0.1');
  assert.ok(on.port > 0);
  const off = await s.setEnabled(false);
  assert.deepStrictEqual([off.enabled, off.running], [false, false]);
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  t.after(() => blocker.close());
  const clash = createWyomingServer({ port: blocker.address().port, host: '127.0.0.1', store: { get: () => null, set() {} }, allow: async () => true, transcribe: async () => ({}), speak: async () => ({}) });
  assert.match((await clash.setEnabled(true)).error, /in use/);
});

test('long text is spoken in sentence groups under the Kokoro limit, as one audio stream', async (t) => {
  const { splitText } = require('../wyoming-server');
  const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} of the morning briefing.`).join(' ');
  const parts = splitText(long);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 400));
  assert.strictEqual(parts.join(' '), long);
  assert.ok(splitText('x'.repeat(50) + ' ' + 'y'.repeat(900)).every((p) => p.length <= 400), 'an over-long sentence is cut');
  const s = await mk();
  t.after(() => s.srv.stop());
  const got = await talk(s.port, [{ type: 'synthesize', data: { text: long } }], (e) => e.type === 'audio-stop');
  assert.strictEqual(s.seen.spoke.length, parts.length);
  assert.strictEqual(got.filter((e) => e.type === 'audio-start').length, 1);
  assert.strictEqual(Buffer.concat(got.filter((e) => e.type === 'audio-chunk').map((e) => e.payload)).length, tone.length * 2 * parts.length);
});

test('an error after start is reported and the server shows stopped', async (t) => {
  const logged = [];
  const s = await mk({ log: (m) => logged.push(m) });
  t.after(() => s.srv.stop());
  const raw = s.srv._server();
  t.after(() => raw.close());
  raw.emit('error', new Error('boom'));
  const i = s.srv.info();
  assert.strictEqual(i.running, false);
  assert.match(i.error, /boom/);
  assert.match(logged.join('\n'), /boom/);
});

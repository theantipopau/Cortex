'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createVoice, GROQ_STT } = require('../voice');

test('speech goes to the local server when set, else Groq with the key only in the header', async () => {
  let cfg = {};
  const calls = [];
  const fetch = async (url, o) => { calls.push({ url, auth: o.headers.Authorization || null, model: o.body.get('model') }); return { ok: true, json: async () => ({ text: ' hello cortex ' }) }; };
  const v = createVoice({ store: { get: () => cfg, set: (x) => { cfg = x; } }, getGroqKey: () => 'gsk_secret', fetch });
  assert.deepStrictEqual(await v.transcribe(Buffer.from('x'.repeat(10))), { text: 'hello cortex', engine: 'groq' });
  assert.deepStrictEqual(calls[0], { url: GROQ_STT, auth: 'Bearer gsk_secret', model: 'whisper-large-v3-turbo' });
  v.set({ sttUrl: 'http://127.0.0.1:8001/' });
  await v.transcribe(Buffer.from('x'));
  assert.deepStrictEqual(calls[1], { url: 'http://127.0.0.1:8001/v1/audio/transcriptions', auth: null, model: 'whisper-1' });
  assert.throws(() => v.set({ sttUrl: 'ftp://x' }), /http/);
  const none = createVoice({ store: { get: () => ({}), set() {} }, getGroqKey: () => null, fetch });
  assert.match((await none.transcribe(Buffer.from('x'))).error, /No speech service/);
  assert.strictEqual((await v.transcribe(Buffer.alloc(0))).error, 'no audio');
});

test('a phone recording is named by its type, so the speech service decodes iPhone mp4 and ogg', async () => {
  const names = [];
  const fetch = async (_u, o) => { names.push(o.body.get('file').name); return { ok: true, json: async () => ({ text: 'hi' }) }; };
  const v = createVoice({ store: { get: () => ({}), set() {} }, getGroqKey: () => 'k', fetch });
  for (const m of ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav']) await v.transcribe(Buffer.from('x'), m);
  assert.deepStrictEqual(names, ['speech.webm', 'speech.m4a', 'speech.ogg', 'speech.wav']);
});

test('a sound pack plays a clip per event and never reads outside its folder', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { loadPack } = require('../voice');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  fs.mkdirSync(path.join(dir, 'sounds'));
  fs.writeFileSync(path.join(dir, 'sounds', 'done.mp3'), 'ID3');
  fs.writeFileSync(path.join(dir, 'openpeon.json'), JSON.stringify({ display_name: 'Butler', categories: {
    'task.complete': { sounds: [{ file: 'sounds/done.mp3' }, { file: '../outside.mp3' }, { file: 'sounds/missing.mp3' }] },
    'task.error': { sounds: [{ file: 'sounds/done.txt' }] } } }));
  const p = loadPack(dir);
  assert.strictEqual(p.name, 'Butler');
  assert.deepStrictEqual(Object.keys(p.categories), ['task.complete']);
  assert.strictEqual(p.categories['task.complete'].length, 1);
  let cfg = {};
  const v = createVoice({ store: { get: () => cfg, set: (x) => { cfg = x; } } });
  assert.strictEqual(v.setPack(dir).packName, 'Butler');
  assert.match(v.clip('task.complete'), /^data:audio\/mpeg;base64,/);
  assert.strictEqual(v.clip('task.error'), null);
  assert.strictEqual(v.clip('../../x'), null);
  assert.match(v.setPack(os.tmpdir()).error || '', /openpeon\.json/);
  assert.strictEqual(v.setPack('').packName, null);
});

'use strict';
// Runs under Electron as plain Node (ELECTRON_RUN_AS_NODE=1), so speech synthesis never blocks the app.
// Reads one JSON request per line on stdin: { id, text, voice } and writes { id, wav } (base64) or { id, error }.
// kokoro-js and its model live in KOKORO_DIR (installed on request from Settings, never shipped).
const path = require('node:path');
const readline = require('node:readline');

const dir = process.env.KOKORO_DIR;
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let ttsP = null;
const fs = require('node:fs');
// The model folder in use, named in models.current. A corrupt download cannot always be deleted while this
// process still holds it open (Windows), so recovery switches to a fresh folder and removes old ones later.
const pointer = () => path.join(dir, 'models.current');
const modelsDir = () => { try { return path.join(dir, fs.readFileSync(pointer(), 'utf8').trim() || 'models'); } catch { return path.join(dir, 'models'); } };
for (const n of (() => { try { return fs.readdirSync(dir); } catch { return []; } })()) {
  if (/^models(-\d+)?$/.test(n) && path.join(dir, n) !== modelsDir()) { try { fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } catch { /* still locked: next start */ } }
}

async function load() {
  // Both packages ship CommonJS builds; require keeps kokoro-js and this file on one transformers instance,
  // so the cache folder set here is the one the model download uses.
  const kokoroPath = require.resolve('kokoro-js', { paths: [dir] });
  const transformers = require(require.resolve('@huggingface/transformers', { paths: [path.dirname(kokoroPath), dir] }));
  // The model downloads once from Hugging Face into the app's folder, then works offline.
  transformers.env.cacheDir = modelsDir();
  transformers.env.allowLocalModels = true;
  const { KokoroTTS } = require(kokoroPath);
  return KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'cpu' });
}

const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
send({ ready: true });
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  try {
    if (!ttsP) ttsP = load();
    let tts;
    try { tts = await ttsP; } catch (e) {
      // A download cut short (app closed, network drop) leaves a truncated model that then counts as cached:
      // delete the cached model and fetch it again, once.
      if (!/Protobuf parsing failed|invalid model|unexpected end/i.test(String(e && e.message))) throw e;
      fs.writeFileSync(pointer(), `models-${Date.now()}`);
      ttsP = load();
      tts = await ttsP;
    }
    const audio = await tts.generate(String(req.text || '').slice(0, 1200), { voice: req.voice || 'bm_george', speed: Number.isFinite(req.speed) ? Math.min(1.3, Math.max(0.7, req.speed)) : 0.94 });
    const wav = Buffer.from(audio.toWav());
    send({ id: req.id, wav: wav.toString('base64') });
  } catch (e) {
    if (ttsP && /resolve|Cannot find/.test(String(e && e.message))) ttsP = null;
    send({ id: req.id, error: String((e && e.message) || e).slice(0, 300) });
  }
});

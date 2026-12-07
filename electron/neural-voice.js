'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

// Optional offline neural voice (Kokoro-82M, British male voices). Nothing is downloaded until the user
// presses Install in Settings: kokoro-js comes from npm into <userData>/neural-voice, and its model
// (about 90 MB) from Hugging Face on first use. Synthesis runs in a separate process.
const PKG = 'kokoro-js@1.2.1';
const VOICES = ['bm_george', 'bm_lewis', 'bm_daniel', 'bm_fable'];
const FIRST_MS = 15 * 60000; // the first request may download the 90 MB model: never cut it short
const TIMEOUT_MS = 90000;

function createNeuralVoice({ dir, execFile, spawn, resolve = (c) => c, execPath = process.execPath, platform = process.platform, fs = nodeFs, workerScript = path.join(__dirname, 'kokoro-worker.js') }) {
  let child = null; let seq = 0; let installing = false; let lastError = null; let warm = false;
  const waiting = new Map(); // id -> { resolve, timer }
  const installed = () => fs.existsSync(path.join(dir, 'node_modules', 'kokoro-js', 'package.json'));
  function stopChild(reason) {
    if (child) { try { child.kill(); } catch { /* gone */ } }
    child = null;
    for (const [id, w] of waiting) { clearTimeout(w.timer); w.resolve({ error: reason }); waiting.delete(id); }
  }
  function ensureChild() {
    if (child) return child;
    child = spawn(execPath, [workerScript], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KOKORO_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let o; try { o = JSON.parse(line); } catch { continue; }
        const w = o.id != null ? waiting.get(o.id) : null;
        if (!w) continue;
        clearTimeout(w.timer); waiting.delete(o.id);
        if (o.error) lastError = o.error; else warm = true;
        w.resolve(o.wav ? { url: `data:audio/wav;base64,${o.wav}` } : { error: o.error || 'no audio' });
      }
    });
    child.stderr.on('data', () => { /* onnxruntime warnings */ });
    child.on('exit', () => { child = null; stopChild('the voice engine stopped'); });
    return child;
  }
  return {
    status: () => ({ installed: installed(), installing, voices: VOICES, lastError }),
    /** npm install into the app's own folder; needs Node.js (npm) on PATH. */
    install() {
      if (installing) return Promise.resolve({ error: 'already installing' });
      installing = true; lastError = null;
      fs.mkdirSync(dir, { recursive: true });
      return new Promise((done) => {
        // npm is npm.cmd on Windows, which only runs through a shell, and the shell joins arguments
        // unquoted: the data folder ("...\Cortex Overlay\neural-voice") has a space, so quote it.
        const win = platform === 'win32';
        execFile(resolve('npm'), ['install', PKG, '--prefix', win ? `"${dir}"` : dir, '--no-audit', '--no-fund', '--omit=dev'], { timeout: 20 * 60000, windowsHide: true, shell: win },
          (err, _out, stderr) => {
            installing = false;
            if (err && !installed()) { lastError = /ENOENT|not recognized/i.test(String(err.message)) ? 'npm was not found: install Node.js first' : String(stderr || err.message).trim().split('\n').pop().slice(0, 200); done({ error: lastError }); return; }
            done({ installed: true });
          });
      });
    },
    /** Text -> WAV data URL in a Kokoro British voice, or { error }. */
    speak(text, voice = 'bm_george') {
      if (!installed()) return Promise.resolve({ error: 'neural voice not installed' });
      const t = String(text || '').trim();
      if (!t) return Promise.resolve({ error: 'nothing to say' });
      const id = ++seq;
      return new Promise((done) => {
        let c;
        try { c = ensureChild(); } catch (e) { done({ error: e.message }); return; }
        const timer = setTimeout(() => { waiting.delete(id); done({ error: warm ? 'the voice engine took too long' : 'still loading the voice model; try again shortly' }); }, warm ? TIMEOUT_MS : FIRST_MS);
        waiting.set(id, { resolve: done, timer });
        c.stdin.write(`${JSON.stringify({ id, text: t.slice(0, 1200), voice: VOICES.includes(voice) ? voice : 'bm_george' })}\n`);
      });
    },
    stop: () => stopChild('stopped'),
  };
}

module.exports = { createNeuralVoice, VOICES, PKG };

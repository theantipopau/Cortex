'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Cortex-facing display names -> Freebuff CLI catalog ids (CLI 0.2.35 catalog).
// settings.json stores the id; the TUI displays the name.
const FREEBUFF_MODEL_IDS = Object.freeze({
  'MiMo v2.6 Flash Fast': 'mimo/mimo-v2.5',
  'MiMo 2.6 Pro': 'mimo/mimo-v2.6-pro',
  'GLM 5.3 Flash': 'z-ai/glm-5.3-flash',
  'DeepSeek V4.1 Flash': 'deepseek/deepseek-v4-flash',
  'DeepSeek V4.1 Flash Fast': 'deepseek/deepseek-v4-flash-fast',
  'GPT-6 Luna': 'openai/gpt-6-luna',
  'Solar Mini 4': 'upstage/solar-mini4',
  'Solar Pro 4': 'upstage/solar-pro4',
  'Muse Spark 1.3': 'meta/muse-spark-1.3-contributor',
  'Gemini 3.8 Flash': 'google/gemini-3.8-flash',
  // the CLI's own catalog labels; accepted so a name copied from its picker still works
  'DeepSeek V4.1 Flash 10/17': 'deepseek/deepseek-v4-flash',
  'DeepSeek V4.1 Flash Fast 10/17': 'deepseek/deepseek-v4-flash-fast',
});

function settingsPath(home = os.homedir()) {
  return path.join(home, '.config', 'manicode', 'settings.json');
}

function modelIdFor(name) {
  return FREEBUFF_MODEL_IDS[String(name == null ? '' : name).trim()] || null;
}

// { exists, json }; refuses to overwrite a file it cannot parse.
function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { exists: false, json: {} };
    throw e;
  }
  let json;
  try { json = JSON.parse(raw); } catch { throw new Error(`Freebuff settings is not valid JSON (${file}); not overwriting it`); }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(`Freebuff settings is not a JSON object (${file}); not overwriting it`);
  return { exists: true, json };
}

function writeJson(file, json) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2), { mode: 0o600 });
  // 3.1.7 (live review N3): on 6 Dec a job failed with EPERM here: a running Freebuff CLI or a scanner held
  // settings.json for a moment. Retry a held file a few times (about 1 s in all) before giving up.
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (attempt < 5 && e && LOCKED.has(e.code)) { Atomics.wait(PAUSE, 0, 0, 50 * (attempt + 1)); continue; }
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
      throw e;
    }
  }
}
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const PAUSE = new Int32Array(new SharedArrayBuffer(4));

// The CLI reads settings.json only while it starts, but parallel Freebuff jobs share
// one file: swap under a queue so each CLI sees its own model.
let queue = Promise.resolve();
function withModelLock(fn) {
  const run = queue.then(fn, fn);
  queue = run.then(() => {}, () => {});
  return run;
}

// Run fn while the CLI's settings select `model`, then put the previous choice back.
// Only the freebuffModel key is touched, so settings the CLI writes meanwhile survive.
async function withFreebuffModel(model, fn, { file = settingsPath(), home } = {}) {
  const id = modelIdFor(model);
  if (model && !id) throw new Error(`unknown Freebuff model: ${model}`);
  if (!id) return fn();
  const target = home ? settingsPath(home) : file;
  return withModelLock(async () => {
    const before = readJson(target);
    const previous = before.json.freebuffModel;
    // CLI 0.2.38 picks a stored freebuffModelKey (a catalog row) over freebuffModel, so a job asking for
    // MiMo could start on the key's DeepSeek. Its own picker clears the key when it sets a model; do the
    // same for the job and put the key back after (30 Nov). Effort ("max") stays keyed by catalog row.
    const previousKey = before.json.freebuffModelKey;
    const swap = previous !== id || previousKey !== undefined;
    if (swap) { const next = { ...before.json, freebuffModel: id }; delete next.freebuffModelKey; writeJson(target, next); }
    try {
      return await fn();
    } finally {
      if (swap) {
        let current;
        try { current = readJson(target).json; } catch { current = { ...before.json }; }
        if (previous === undefined) delete current.freebuffModel; else current.freebuffModel = previous;
        if (previousKey !== undefined && current.freebuffModelKey === undefined) current.freebuffModelKey = previousKey;
        if (!before.exists && !Object.keys(current).length) { try { fs.rmSync(target, { force: true }); } catch { /* best effort */ } }
        else writeJson(target, current);
      }
    }
  });
}

// Hold a model for a long-lived pane (the Freebuff Cortex engine). Jobs use
// withFreebuffModel and restore to whatever is already in settings.json.
function holdFreebuffModel(model, { file = settingsPath() } = {}) {
  const id = modelIdFor(model);
  if (model && !id) throw new Error(`unknown Freebuff model: ${model}`);
  if (!id) return () => {};
  const before = readJson(file);
  const previous = before.json.freebuffModel;
  // As in withFreebuffModel: a stored catalog key would override the held model.
  const previousKey = before.json.freebuffModelKey;
  const swap = previous !== id || previousKey !== undefined;
  if (swap) { const next = { ...before.json, freebuffModel: id }; delete next.freebuffModelKey; writeJson(file, next); }
  let done = false;
  return () => {
    if (done || !swap) { done = true; return; }
    done = true;
    let current;
    try { current = readJson(file).json; } catch { current = { ...before.json }; }
    if (previous === undefined) delete current.freebuffModel; else current.freebuffModel = previous;
    if (previousKey !== undefined && current.freebuffModelKey === undefined) current.freebuffModelKey = previousKey;
    if (!before.exists && !Object.keys(current).length) { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } }
    else writeJson(file, current);
  };
}

module.exports = { FREEBUFF_MODEL_IDS, settingsPath, modelIdFor, withFreebuffModel, withModelLock, holdFreebuffModel };

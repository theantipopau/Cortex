'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readCortexContext, createCortexMeter } = require('../cortex-context');
const { createCortexChat } = require('../cortex-chat');

const j = (o) => `${JSON.stringify(o)}\n`;
const name = j({ type: 'agent-name', agentName: 'Cortex' });
const usage = (n, model) => j({ type: 'assistant', message: { id: `m${n}`, ...(model ? { model } : {}), usage: { input_tokens: n } } });
function project(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ses-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(dir, { recursive: true });
  const put = (file, text, age) => { const f = path.join(dir, file); fs.writeFileSync(f, text); const at = Date.now() / 1000 - age; fs.utimesSync(f, at, at); };
  return { home, put };
}

// 3.2.2: a real desktop session titled Cortex wrote its first entrypoint 748 KB into the file.
test('a desktop session named Cortex is ruled out even when its entrypoint is far into the file', async (t) => {
  const { home, put } = project(t);
  put('cortex.jsonl', name + j({ type: 'user', entrypoint: 'cli', message: { content: 'real' } }) + usage(500), 100);
  put('desk.jsonl', name + j({ type: 'attachment', pad: 'x'.repeat(800_000) }) + j({ type: 'user', entrypoint: 'claude-desktop', message: { content: 'no' } }) + usage(9), 0);
  assert.strictEqual(await readCortexContext('E:/Game', { home }), 500);
  assert.strictEqual((await createCortexMeter({ home }).read('E:/Game')).cacheRead, 0);
  assert.strictEqual(createCortexChat({ getProjectPath: () => 'E:/Game', home }).read().file, 'cortex.jsonl');
});

test('an idle Cortex session is found behind more than twelve newer worker files and stubs', async (t) => {
  const { home, put } = project(t);
  put('cortex.jsonl', name + j({ type: 'user', entrypoint: 'cli', message: { content: 'real' } }) + usage(500), 1000);
  for (let i = 0; i < 30; i++) put(`w${i}.jsonl`, i % 2 ? j({ type: 'mode' }) : j({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'TASK' } }), i);
  assert.strictEqual(await readCortexContext('E:/Game', { home }), 500);
  assert.strictEqual(createCortexChat({ getProjectPath: () => 'E:/Game', home }).read().file, 'cortex.jsonl');
});

test('the context is read past a 300 KB line at the end, and the meter reports the session model', async (t) => {
  const { home, put } = project(t);
  put('cortex.jsonl', name + j({ type: 'user', entrypoint: 'cli', message: { content: 'x' } }) + usage(700, 'claude-opus-5-6') + usage(3, '<synthetic>') .replace('"input_tokens":3', '"input_tokens":700') + j({ type: 'attachment', pad: 'x'.repeat(300_000) }), 0);
  assert.strictEqual(await readCortexContext('E:/Game', { home }), 700);
  assert.strictEqual((await createCortexMeter({ home }).read('E:/Game')).model, 'claude-opus-5-6');
});

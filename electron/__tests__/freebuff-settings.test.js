'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withFreebuffModel, modelIdFor, holdFreebuffModel } = require('../freebuff-settings');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-settings-')), 'settings.json');

test('modelIdFor maps Cortex display names to CLI catalog ids', () => {
  assert.strictEqual(modelIdFor('DeepSeek V4.1 Flash'), 'deepseek/deepseek-v4-flash');
  assert.strictEqual(modelIdFor('GLM 5.3 Flash'), 'z-ai/glm-5.3-flash');
  assert.strictEqual(modelIdFor('nope'), null);
});

test('withFreebuffModel swaps the model during fn and restores the file', async () => {
  const file = tmpFile();
  const original = { mode: 'DEFAULT', freebuffModel: 'z-ai/glm-5.3-flash', adsEnabled: true };
  fs.writeFileSync(file, JSON.stringify(original, null, 2));
  let seen;
  const r = await withFreebuffModel('DeepSeek V4.1 Flash', () => { seen = JSON.parse(fs.readFileSync(file, 'utf8')); return 'ok'; }, { file });
  assert.strictEqual(r, 'ok');
  assert.strictEqual(seen.freebuffModel, 'deepseek/deepseek-v4-flash');
  assert.strictEqual(seen.mode, 'DEFAULT');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
});

test('withFreebuffModel restores even when the CLI start fails', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ freebuffModel: 'mimo/mimo-v2.5', mode: 'DEFAULT' }));
  await assert.rejects(withFreebuffModel('GLM 5.3 Flash', async () => { throw new Error('start failed'); }, { file }), /start failed/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).freebuffModel, 'mimo/mimo-v2.5');
});

test('withFreebuffModel removes only its key when the file did not exist, keeping CLI-written settings', async () => {
  const file = tmpFile();
  await withFreebuffModel('GLM 5.3 Flash', () => {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...j, hasSubmittedFirstPrompt: true }));
  }, { file });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { hasSubmittedFirstPrompt: true });
});

test('an unknown model never starts the CLI', async () => {
  const file = tmpFile();
  let started = false;
  await assert.rejects(withFreebuffModel('Space Bunny Alpha', () => { started = true; }, { file }), /unknown Freebuff model/);
  assert.strictEqual(started, false);
});

test('parallel swaps do not interleave', async () => {
  const file = tmpFile();
  const order = [];
  const one = withFreebuffModel('DeepSeek V4.1 Flash', async () => { order.push('a-start'); await new Promise((r) => setTimeout(r, 25)); order.push('a-end'); }, { file });
  const two = withFreebuffModel('GLM 5.3 Flash', async () => { order.push('b-start'); order.push('b-end'); }, { file });
  await Promise.all([one, two]);
  assert.deepStrictEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});
test('holdFreebuffModel keeps a model for a pane and restores the previous value', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ freebuffModel: 'mimo/mimo-v2.5', mode: 'DEFAULT' }));
  const release = holdFreebuffModel('DeepSeek V4.1 Flash', { file });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).freebuffModel, 'deepseek/deepseek-v4-flash');
  release();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { freebuffModel: 'mimo/mimo-v2.5', mode: 'DEFAULT' });
});

// 30 Nov: a stored catalog key overrides freebuffModel in CLI 0.2.38, so a job's model swap clears it
// for the start and puts it back after; the per-key reasoning effort ("max") is left alone.
test('withFreebuffModel clears a stored catalog key during the job and restores it', async () => {
  const file = tmpFile();
  const base = { freebuffModel: 'deepseek/deepseek-v4-flash', freebuffModelKey: 'm-096e75164d', freebuffCatalogReasoningEfforts: { 'm-096e75164d': 'max' }, mode: 'FREE' };
  fs.writeFileSync(file, JSON.stringify(base));
  let during = null;
  await withFreebuffModel('MiMo 2.6 Pro', async () => { during = JSON.parse(fs.readFileSync(file, 'utf8')); }, { file });
  assert.strictEqual(during.freebuffModel, 'mimo/mimo-v2.6-pro');
  assert.strictEqual(during.freebuffModelKey, undefined);
  assert.deepStrictEqual(during.freebuffCatalogReasoningEfforts, { 'm-096e75164d': 'max' });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), base);
});

test('holdFreebuffModel clears and restores a stored catalog key', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ freebuffModel: 'deepseek/deepseek-v4-flash', freebuffModelKey: 'm-096e75164d' }));
  const release = holdFreebuffModel('GLM 5.3 Flash', { file });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { freebuffModel: 'z-ai/glm-5.3-flash' });
  release();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { freebuffModel: 'deepseek/deepseek-v4-flash', freebuffModelKey: 'm-096e75164d' });
});

// 3.1.7 (6 Dec live review N3): job 05:03 failed with EPERM renaming settings.json.<pid>.<ts>.tmp; a running
// Freebuff CLI or a scanner held the file for a moment. A short retry rides that out.
test('a settings write survives a briefly locked file (EPERM, EBUSY)', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ freebuffModel: 'z-ai/glm-5.3-flash' }));
  const real = fs.renameSync;
  let fails = 2;
  fs.renameSync = (a, b) => { if (fails-- > 0) { const e = new Error('EPERM: operation not permitted, rename'); e.code = fails ? 'EPERM' : 'EBUSY'; throw e; } return real(a, b); };
  try {
    await withFreebuffModel('DeepSeek V4.1 Flash', () => 'ok', { file });
  } finally { fs.renameSync = real; }
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).freebuffModel, 'z-ai/glm-5.3-flash');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp')), []);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic } = require('../home-assistant');
const { createAppUpdate, WATCH_MS } = require('../app-update');

test('atomic write: replaces the file and leaves no temp file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'k.json');
  fs.writeFileSync(file, 'old');
  writeFileAtomic(file, 'new');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'new');
  assert.deepStrictEqual(fs.readdirSync(dir), ['k.json']);
});

test('atomic write: a failed write keeps the old file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'k.json');
  fs.writeFileSync(file, 'old');
  const broken = { ...fs, renameSync() { throw new Error('disk'); }, writeFileSync: fs.writeFileSync, rmSync: fs.rmSync };
  assert.throws(() => writeFileAtomic(file, 'new', broken), /disk/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'old');
  assert.deepStrictEqual(fs.readdirSync(dir), ['k.json']);
});

test('update banner: state is re-sent when the session turns idle, once per change', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  let busy = true; const sent = []; const everies = [];
  const panes = [{ paneId: 'a', kind: 'advisor' }];
  const u = createAppUpdate({
    userData, getVersion: () => '1.0.0', emit: (s) => sent.push(s),
    session: { current: () => ({ panes }) }, ptyManager: { state: () => 'running', count: () => 1 }, isAdvisorBusy: () => busy,
    setTimer: () => null, clearTimer() {}, setEvery: (fn, ms) => { everies.push({ fn, ms }); return {}; }, clearEvery() {},
  });
  u.start();
  const watch = everies.find((e) => e.ms === WATCH_MS);
  watch.fn(); sent.length = 0;
  busy = false; watch.fn(); watch.fn();
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].idleSession, true);
});

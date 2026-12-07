'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createNeuralVoice } = require('../neural-voice');

test('nothing runs until installed; speech goes through one worker process line by line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-'));
  const spawned = []; const execs = [];
  const spawn = (cmd, args, o) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.kill = () => {}; c.stdin = { write: (line) => { const r = JSON.parse(line); setImmediate(() => c.stdout.emit('data', `${JSON.stringify({ id: r.id, wav: Buffer.from(r.voice).toString('base64') })}\n`)); } };
    spawned.push([cmd, args, o.env.ELECTRON_RUN_AS_NODE, o.env.KOKORO_DIR]); return c;
  };
  const execFile = (cmd, args, o, cb) => { execs.push(args.slice(0, 2)); fs.mkdirSync(path.join(dir, 'node_modules', 'kokoro-js'), { recursive: true }); fs.writeFileSync(path.join(dir, 'node_modules', 'kokoro-js', 'package.json'), '{}'); cb(null, '', ''); };
  const nv = createNeuralVoice({ dir, execFile, spawn, execPath: 'electron.exe' });
  assert.deepStrictEqual(await nv.speak('hello'), { error: 'neural voice not installed' });
  assert.strictEqual(spawned.length, 0);
  assert.deepStrictEqual(await nv.install(), { installed: true });
  assert.deepStrictEqual(execs, [['install', 'kokoro-js@1.2.1']]);
  const quoted = [];
  const spaced = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nv q-')), 'Cortex Overlay', 'neural-voice');
  createNeuralVoice({ dir: spaced, platform: 'win32', spawn, execFile: (c, a, o, cb) => { quoted.push([a[3], o.shell]); cb(null, '', ''); } }).install();
  assert.deepStrictEqual(quoted, [[`"${spaced}"`, true]], 'a folder with a space is quoted for the Windows shell');
  const a = await nv.speak('Good evening', 'bm_lewis');
  assert.strictEqual(a.url, `data:audio/wav;base64,${Buffer.from('bm_lewis').toString('base64')}`);
  const b = await nv.speak('Again', 'not-a-voice');
  assert.match(b.url, new RegExp(Buffer.from('bm_george').toString('base64')));
  assert.strictEqual(spawned.length, 1, 'one long-lived worker');
  assert.strictEqual(spawned[0][2], '1');
  assert.strictEqual(spawned[0][3], dir);
});

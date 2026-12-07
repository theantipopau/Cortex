'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPtyManager, nodePtySpawn } = require('../pty-manager');

function fakeSpawn() {
  const children = [];
  const spawnPty = (command, args, opts) => {
    const c = {
      command, args, opts, killed: 0, written: [], resized: null,
      dataCbs: [], exitCbs: [],
      onData(cb) { c.dataCbs.push(cb); },
      onExit(cb) { c.exitCbs.push(cb); },
      write(s) { c.written.push(s); },
      resize(a, b) { c.resized = [a, b]; },
      kill() { c.killed++; },
      emit(s) { c.dataCbs.forEach((cb) => cb(s)); },
      exit(code) { c.exitCbs.forEach((cb) => cb(code)); },
    };
    children.push(c);
    return c;
  };
  return { spawnPty, children };
}

const mk = (extra = {}) => {
  const f = fakeSpawn();
  const m = createPtyManager({ spawnPty: f.spawnPty, getAllowedCwd: () => 'C:\\p', ...extra });
  return { ...f, m };
};
const spec = { command: 'sh', args: [], cwd: 'C:\\p' };

test('open with a cwd other than the allowed one throws', () => {
  const { m } = mk();
  assert.throws(() => m.open('a', { ...spec, cwd: 'C:\\other' }), /cwd not allowed/);
});

test('data reaches onData listeners and read()', () => {
  const { m, children } = mk();
  const got = [];
  m.onData((id, c) => got.push([id, c]));
  m.open('a', spec);
  children[0].emit('hi');
  assert.deepStrictEqual(got, [['a', 'hi']]);
  assert.deepStrictEqual(m.read('a'), { text: 'hi', cursor: 2, truncated: false });
  assert.strictEqual(m.state('a'), 'running');
});

test('read(since) returns only newer text, monotonic cursor', () => {
  const { m, children } = mk();
  m.open('a', spec);
  children[0].emit('abc');
  const r1 = m.read('a');
  children[0].emit('def');
  const r2 = m.read('a', r1.cursor);
  assert.deepStrictEqual(r2, { text: 'def', cursor: 6, truncated: false });
});

test('buffer beyond maxBuffer drops oldest and reports truncated', () => {
  const { m, children } = mk({ maxBuffer: 5 });
  m.open('a', spec);
  children[0].emit('abc');
  children[0].emit('defgh');
  assert.deepStrictEqual(m.read('a', 0), { text: 'defgh', cursor: 8, truncated: true });
  assert.deepStrictEqual(m.read('a', 6), { text: 'gh', cursor: 8, truncated: false });
});

test('read on unknown pane', () => {
  const { m } = mk();
  assert.deepStrictEqual(m.read('x'), { text: '', cursor: 0, truncated: false });
  assert.strictEqual(m.state('x'), 'none');
});

test('child exit sets exited and emits onState', () => {
  const { m, children } = mk();
  const ev = [];
  m.onState((id, s, d) => ev.push([id, s, d]));
  m.open('a', spec);
  children[0].exit(3);
  assert.strictEqual(m.state('a'), 'exited');
  assert.strictEqual(ev[0][1], 'running');
  assert.strictEqual(ev[1][0], 'a');
  assert.strictEqual(ev[1][1], 'exited');
});

test('spawn throwing sets error, other panes unaffected', () => {
  let n = 0;
  const f = fakeSpawn();
  const m = createPtyManager({
    getAllowedCwd: () => 'C:\\p',
    spawnPty: (...a) => { if (n++ === 0) throw new Error('boom'); return f.spawnPty(...a); },
  });
  m.open('bad', spec);
  m.open('ok', spec);
  assert.strictEqual(m.state('bad'), 'error');
  assert.strictEqual(m.state('ok'), 'running');
});

test('write to unknown or exited pane is a no-op', () => {
  const { m, children } = mk();
  assert.doesNotThrow(() => m.write('nope', 'x'));
  m.open('a', spec);
  children[0].exit(0);
  assert.doesNotThrow(() => m.write('a', 'x'));
  assert.deepStrictEqual(children[0].written, []);
  assert.doesNotThrow(() => m.resize('nope', 1, 1));
});

test('write and resize reach running child', () => {
  const { m, children } = mk();
  m.open('a', spec);
  m.write('a', 'ls\r');
  m.resize('a', 100, 30);
  assert.deepStrictEqual(children[0].written, ['ls\r']);
  assert.deepStrictEqual(children[0].resized, [100, 30]);
});

test('resize records the pane size and notifies onResize once per change', () => {
  const { m, children } = mk();
  const ev = [];
  m.onResize((id, c, r) => ev.push([id, c, r]));
  m.open('a', { ...spec, cols: 84, rows: 72 });
  assert.deepStrictEqual(m.size('a'), { cols: 84, rows: 72 });
  m.resize('a', 100, 40);
  m.resize('a', 100, 40);
  assert.deepStrictEqual(ev, [['a', 100, 40]]);
  assert.deepStrictEqual(children[0].resized, [100, 40]);
  assert.deepStrictEqual(m.size('a'), { cols: 100, rows: 40 });
  assert.strictEqual(m.size('nope'), null);
});

test('open without a size records the node-pty defaults', () => {
  const { m } = mk();
  m.open('a', spec);
  assert.deepStrictEqual(m.size('a'), { cols: 80, rows: 24 });
});

test('closeAll kills every child', () => {
  const { m, children } = mk();
  m.open('a', spec);
  m.open('b', spec);
  m.closeAll();
  assert.deepStrictEqual(children.map((c) => c.killed), [1, 1]);
  assert.strictEqual(m.state('a'), 'none');
});

test('paths with spaces pass to spawn unchanged', () => {
  const f = fakeSpawn();
  const cwd = 'C:\\My Projects\\a b';
  const m = createPtyManager({ spawnPty: f.spawnPty, getAllowedCwd: () => cwd });
  m.open('a', { command: 'C:\\Program Files\\x\\y.exe', args: ['--f', 'a b'], cwd });
  assert.strictEqual(f.children[0].command, 'C:\\Program Files\\x\\y.exe');
  assert.deepStrictEqual(f.children[0].args, ['--f', 'a b']);
  assert.strictEqual(f.children[0].opts.cwd, cwd);
});

test('reopen closes old child first; old exit does not affect new', () => {
  const { m, children } = mk();
  m.open('a', spec);
  m.open('a', spec);
  assert.strictEqual(children[0].killed, 1);
  children[0].exit(0);
  children[0].emit('stale');
  assert.strictEqual(m.state('a'), 'running');
  assert.strictEqual(m.read('a').text, '');
});

test('listener errors do not break others or data flow; unsubscribe works', () => {
  const { m, children } = mk();
  const got = [];
  m.onData(() => { throw new Error('bad'); });
  const off = m.onData((id, c) => got.push(c));
  m.onState(() => { throw new Error('bad'); });
  m.open('a', spec);
  children[0].emit('x');
  assert.deepStrictEqual(got, ['x']);
  assert.strictEqual(m.read('a').text, 'x');
  off();
  children[0].emit('y');
  assert.deepStrictEqual(got, ['x']);
});

test('open is rejected when no project is loaded (allowed cwd unset) even with cwd omitted', () => {
  const { m } = mk({ getAllowedCwd: () => undefined });
  assert.throws(() => m.open('a', { command: 'sh', args: [] }), /cwd not allowed/);
});

test('read with NaN or negative cursor returns the whole buffer', () => {
  const { m, children } = mk();
  m.open('a', spec);
  children[0].emit('hello');
  assert.strictEqual(m.read('a', NaN).text, 'hello');
  assert.strictEqual(m.read('a', -5).text, 'hello');
});

test('a throw while wiring the child kills it and marks the pane error', () => {
  const f = fakeSpawn();
  const m = createPtyManager({
    spawnPty: (...a) => { const c = f.spawnPty(...a); c.onData = () => { throw new Error('boom'); }; return c; },
    getAllowedCwd: () => 'C:\\p',
  });
  m.open('a', spec);
  assert.strictEqual(m.state('a'), 'error');
  assert.strictEqual(f.children[0].killed, 1);
});

test('nodePtySpawn passes env as-is so scrubbed host vars stay absent', () => {
  const Module = require('node:module');
  const orig = Module._load;
  let got;
  Module._load = function (req, ...r) {
    if (req === 'node-pty') return { spawn: (_c, _a, o) => { got = o; return { onData() {}, onExit() {} }; } };
    return orig.call(this, req, ...r);
  };
  process.env.CLAUDECODE = '1';
  try {
    require('../pty-manager').nodePtySpawn('x', [], { cwd: '.', env: { A: '1' } });
  } finally { Module._load = orig; delete process.env.CLAUDECODE; }
  assert.deepStrictEqual(got.env, { A: '1' });
});

test('nodePtySpawn sends a .cmd fallback to cmd.exe as one escaped command line', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-pty-'));
  const cmd = path.join(dir, 'validate_all.cmd');
  fs.writeFileSync(cmd, '@echo off\r\n');
  let got;
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function (req, ...r) {
    if (req === 'node-pty') return { spawn: (file, args, o) => { got = { file, args, o }; return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; } };
    return orig.call(this, req, ...r);
  };
  try { nodePtySpawn(cmd, ['--check'], { cwd: dir, env: {} }); } finally { Module._load = orig; }
  assert.strictEqual(got.file, process.env.ComSpec || 'cmd.exe');
  assert.strictEqual(typeof got.args, 'string');
  assert.match(got.args, /^\/d \/s \/c ".*validate_all\.cmd" "--check"$/);
});

test('a restarted pane starts at the size the window last sent, even after a close', () => {
  const { m, children } = mk();
  m.open('cortex', spec);
  assert.strictEqual(children[0].opts.cols, 80);
  m.resize('cortex', 112, 40);
  m.open('cortex', spec);
  assert.deepStrictEqual([children[1].opts.cols, children[1].opts.rows], [112, 40]);
  m.close('cortex');
  m.open('cortex', spec);
  assert.deepStrictEqual([children[2].opts.cols, children[2].opts.rows], [112, 40]);
  m.open('other', spec);
  assert.strictEqual(children[3].opts.cols, 80);
});

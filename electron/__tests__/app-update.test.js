'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createAppUpdate, compareVersions, parseLatest } = require('../app-update');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-update-'));
const installer = (dir, version = '2.4.6') => {
  const file = `CortexOverlay-Setup-${version}.exe`;
  fs.writeFileSync(path.join(dir, file), `installer ${version}`);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex');
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, file, sha256, notes: 'Fixes and polish.', date: '2026-11-04' }));
  return { file, sha256 };
};

test('version compare handles numeric order and prereleases', () => {
  assert.strictEqual(compareVersions('2.4.10', '2.4.9'), 1);
  assert.strictEqual(compareVersions('2.4.5', '2.4.5'), 0);
  assert.strictEqual(compareVersions('2.4.6-beta.1', '2.4.6'), -1);
  assert.strictEqual(compareVersions('2.4.6', '2.4.6-beta.1'), 1);
});

test('latest.json rejects traversal and malformed hashes', () => {
  assert.throws(() => parseLatest({ version: '2.4.6', file: '../evil.exe', sha256: 'a'.repeat(64) }), /plain name/);
  assert.throws(() => parseLatest({ version: '2.4.6', file: 'x.exe', sha256: 'nope' }), /sha256/);
  assert.throws(() => parseLatest({ version: 'two', file: 'x.exe', sha256: 'a'.repeat(64) }), /version/);
});

test('no source disables checks and installs', async () => {
  const dir = tmp();
  const cli = createAppUpdate({ userData: dir, getVersion: () => '2.4.5' });
  const s = await cli.check();
  assert.strictEqual(s.disabled, true);
  assert.strictEqual(s.latest, null);
  assert.deepStrictEqual(await cli.install(), { ok: false, error: 'no update available' });
  assert.match(fs.readFileSync(path.join(dir, 'update.log'), 'utf8'), /no update source/);
});

test('a newer latest.json becomes available and install spawns the verified installer', async () => {
  const userData = tmp();
  const source = tmp();
  const meta = installer(source);
  let scheduled = null;
  const calls = [];
  let quit = 0;
  const cli = createAppUpdate({
    userData,
    getVersion: () => '2.4.5',
    spawn: (file, args) => { calls.push([file, args]); return { unref() {} }; },
    quit: () => { quit++; },
    setTimer: (fn) => { scheduled = fn; return { unref() {} }; },
    now: () => Date.UTC(2026, 10, 4, 12),
  });
  const s = await cli.setSource(source);
  assert.strictEqual(s.available, true);
  assert.strictEqual(s.latest.version, '2.4.6');
  const r = await cli.install();
  assert.deepStrictEqual(r, { ok: true, version: '2.4.6' });
  assert.strictEqual(calls[0][0], path.join(source, meta.file));
  assert.deepStrictEqual(calls[0][1].slice(0, 4), ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS']);
  assert.match(calls[0][1].join(' '), /update-install\.log/);
  assert.strictEqual(quit, 0, 'quit waits for the IPC reply');
  scheduled();
  assert.strictEqual(quit, 1);
  const log = fs.readFileSync(path.join(userData, 'update.log'), 'utf8');
  assert.match(log, /update available/);
  assert.match(log, /install started for 2.4.6/);
});

test('a hash mismatch refuses before spawning', async () => {
  const userData = tmp();
  const source = tmp();
  const meta = installer(source);
  fs.writeFileSync(path.join(source, meta.file), 'tampered');
  let spawned = 0;
  const cli = createAppUpdate({ userData, getVersion: () => '2.4.5', spawn: () => { spawned++; return { unref() {} }; } });
  await cli.setSource(source);
  const r = await cli.install();
  assert.match(r.error, /SHA-256/);
  assert.strictEqual(spawned, 0);
});

test('active work refuses the install and says why', async () => {
  const userData = tmp();
  const source = tmp();
  installer(source);
  for (const [label, opts] of [
    ['a job is queued or running', { runner: { list: () => [{ id: 'j', state: 'running' }] } }],
    ['an Autopilot run is active', { runs: { status: () => ({ goal: 'x' }) } }],
    ['a terminal pane is open', { ptyManager: { count: () => 1 } }],
  ]) {
    let spawned = 0;
    const cli = createAppUpdate({ userData, getVersion: () => '2.4.5', spawn: () => { spawned++; return { unref() {} }; }, ...opts });
    await cli.setSource(source);
    const r = await cli.install();
    assert.strictEqual(r.ok, false);
    assert.match(r.error, new RegExp(label));
    assert.strictEqual(spawned, 0);
  }
});

test('an idle advisor offers close-and-update and closes the session before quit', async () => {
  const userData = tmp();
  const source = tmp();
  installer(source, '2.7.0');
  let closed = 0;
  let spawned = 0;
  const cli = createAppUpdate({
    userData,
    getVersion: () => '2.6.2',
    session: { current: () => ({ panes: [{ paneId: 'cortex', kind: 'advisor' }] }) },
    ptyManager: { count: () => 1, state: () => 'running' },
    closeIdleSession: () => { closed++; },
    spawn: () => { spawned++; return { unref() {} }; },
    setTimer: () => ({ unref() {} }),
  });
  const s = await cli.setSource(source);
  assert.strictEqual(s.idleSession, true);
  assert.strictEqual(s.busy, null);
  assert.deepStrictEqual(await cli.install({ closeIdle: true }), { ok: true, version: '2.7.0' });
  assert.strictEqual(closed, 1, 'the idle session is closed');
  assert.strictEqual(spawned, 1);
});

test('a busy advisor or an open worker pane still refuses the install', async () => {
  const userData = tmp();
  const source = tmp();
  installer(source, '2.7.0');
  const cases = [
    ['Cortex is still working', {
      session: { current: () => ({ panes: [{ paneId: 'cortex', kind: 'advisor' }] }) },
      ptyManager: { count: () => 1, state: () => 'running' }, isAdvisorBusy: () => true,
    }],
    ['a terminal pane is open', {
      session: { current: () => ({ panes: [{ paneId: 'cortex', kind: 'advisor' }, { paneId: 'claude-haiku', kind: 'worker' }] }) },
      ptyManager: { count: () => 2, state: () => 'running' },
    }],
  ];
  for (const [label, opts] of cases) {
    let spawned = 0;
    const cli = createAppUpdate({ userData, getVersion: () => '2.6.2', spawn: () => { spawned++; return { unref() {} }; }, setTimer: () => ({ unref() {} }), ...opts });
    const s = await cli.setSource(source);
    assert.strictEqual(s.idleSession, false);
    const r = await cli.install({ closeIdle: true });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, new RegExp(label));
    assert.strictEqual(spawned, 0);
  }
});

test('a UTF-8 BOM in latest.json does not hide an update', async () => {
  const userData = tmp();
  const source = tmp();
  installer(source);
  const file = path.join(source, 'latest.json');
  fs.writeFileSync(file, '\uFEFF' + fs.readFileSync(file, 'utf8'));
  const cli = createAppUpdate({ userData, getVersion: () => '2.4.5' });
  const s = await cli.setSource(source);
  assert.strictEqual(s.available, true);
  assert.strictEqual(s.latest.version, '2.4.6');
});

test('the source setting persists for the next start', async () => {
  const userData = tmp();
  const source = tmp();
  installer(source);
  const first = createAppUpdate({ userData, getVersion: () => '2.4.5' });
  await first.setSource(source);
  const second = createAppUpdate({ userData, getVersion: () => '2.4.5' });
  const s = await second.check();
  assert.strictEqual(s.source, source);
  assert.strictEqual(s.available, true);
});

test('an https source downloads the installer, checks its hash and refuses plain http', async () => {
  const userData = tmp();
  const body = Buffer.from('installer 3.0.0');
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const latest = { version: '3.0.0', file: 'CortexOverlay-Setup-3.0.0.exe', sha256 };
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    if (url.endsWith('/latest.json')) return { ok: true, status: 200, text: async () => JSON.stringify(latest) };
    return { ok: true, status: 200, arrayBuffer: async () => body };
  };
  const spawned = [];
  const cli = createAppUpdate({ userData, getVersion: () => '2.9.2', fetch, spawn: (f) => { spawned.push(f); return { unref() {} }; }, setTimer: () => 0 });
  assert.match((await cli.setSource('http://example.com/rel')).error, /https/);
  const s = await cli.setSource('https://github.com/o/r/releases/latest/download/');
  assert.strictEqual(s.available, true);
  assert.strictEqual(urls[0], 'https://github.com/o/r/releases/latest/download/latest.json');
  const r = await cli.install();
  assert.deepStrictEqual(r, { ok: true, version: '3.0.0' });
  assert.strictEqual(spawned[0], path.join(userData, 'updates', latest.file));

  const bad = createAppUpdate({ userData: tmp(), getVersion: () => '2.9.2', setTimer: () => 0, spawn: () => { throw new Error('must not run'); },
    fetch: async (url) => (url.endsWith('/latest.json') ? { ok: true, status: 200, text: async () => JSON.stringify(latest) } : { ok: true, status: 200, arrayBuffer: async () => Buffer.from('tampered') }) });
  await bad.setSource('https://example.com/rel');
  assert.match((await bad.install()).error, /SHA-256/);
});

test('a fresh install checks the default source; a source cleared by the user stays off', () => {
  const dir = tmp();
  const mk = () => createAppUpdate({ userData: dir, getVersion: () => '2.4.5', defaultSource: 'https://example.com/rel' });
  assert.strictEqual(mk().state().source, 'https://example.com/rel');
  fs.writeFileSync(path.join(dir, 'update-source.json'), JSON.stringify({ folder: '' }));
  assert.strictEqual(mk().state().disabled, true);
});

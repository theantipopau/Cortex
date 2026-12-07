'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { tailscaleCheck } = require('../tailscale-check');

// 3.1.7: Settings > Phone says whether Tailscale is installed and serving the phone port (6 Dec: the phone
// server ran but this PC had no Tailscale, so the phone could not reach it and nothing said why).
const SERVING = JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'pc.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5390' } } } } });
const fakeExec = (byCmd) => (cmd, args, opts, cb) => {
  const r = byCmd[cmd];
  if (!r) { const e = new Error(`spawn ${cmd} ENOENT`); e.code = 'ENOENT'; return cb(e, '', ''); }
  return r.err ? cb(Object.assign(new Error(r.err), { code: 1 }), '', r.err) : cb(null, r.out, '');
};

test('serving the phone port gives its https address', async () => {
  const r = await tailscaleCheck({ port: 5390, execFile: fakeExec({ tailscale: { out: SERVING } }), exists: () => false });
  assert.deepStrictEqual(r, { installed: true, serving: true, url: 'https://pc.tail1234.ts.net' });
});

test('not on PATH: the Program Files copy is used', async () => {
  const exe = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  const r = await tailscaleCheck({ port: 5390, execFile: fakeExec({ [exe]: { out: SERVING } }), exists: (p) => p === exe, platform: 'win32' });
  assert.strictEqual(r.serving, true);
});

test('missing, stopped, or serving another port each say so', async () => {
  assert.deepStrictEqual(await tailscaleCheck({ port: 5390, execFile: fakeExec({}), exists: () => false }), { installed: false, serving: false, url: null });
  const stopped = await tailscaleCheck({ port: 5390, execFile: fakeExec({ tailscale: { err: 'failed to connect to local tailscaled' } }), exists: () => false });
  assert.deepStrictEqual(stopped, { installed: true, serving: false, url: null, error: 'Tailscale is installed but not running or not signed in' });
  const other = JSON.stringify({ Web: { 'pc.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } } } } });
  assert.deepStrictEqual(await tailscaleCheck({ port: 5390, execFile: fakeExec({ tailscale: { out: other } }), exists: () => false }), { installed: true, serving: false, url: null });
  assert.deepStrictEqual(await tailscaleCheck({ port: 5390, execFile: fakeExec({ tailscale: { out: '' } }), exists: () => false }), { installed: true, serving: false, url: null });
});

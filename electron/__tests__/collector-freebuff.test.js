'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freebuff, GENERIC_ERROR } = require('../collectors/freebuff.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'freebuff', 'state.json');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-test-'));
  fs.copyFileSync(FIXTURE, path.join(root, 'state.json'));
  fs.mkdirSync(path.join(root, 'projects', 'Alpha-11111111-aaaa'), { recursive: true });
  fs.mkdirSync(path.join(root, 'projects', 'Beta-22222222-bbbb'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state.json.auth-secrets.json'), 'SECRET-SENTINEL');
  fs.utimesSync(path.join(root, 'projects', 'Alpha-11111111-aaaa'), new Date(2026, 0, 2), new Date(2026, 0, 2));
  fs.utimesSync(path.join(root, 'projects', 'Beta-22222222-bbbb'), new Date(2026, 0, 3), new Date(2026, 0, 3));
  return root;
}

async function collect(root, ms = 60) {
  const snaps = [];
  const stop = await freebuff(root, { intervalMs: 20 }).start((s) => snaps.push(s));
  await wait(ms);
  stop();
  return snaps;
}

test('fixture parses: projects, threads, sort, no paths/secrets', async () => {
  const snaps = await collect(makeRoot());
  assert.equal(snaps[0].source, 'freebuff');
  assert.equal(snaps[0].health, 'ok');
  const p = snaps[0].data.projects;
  assert.deepEqual(p.map((x) => [x.name, x.threads]), [['Beta', 1], ['Alpha', 2]]);
  assert.match(p[0].lastActivity, /^2026-01-0\dT/);
  const s = JSON.stringify(snaps[0]);
  assert.ok(!s.includes("E:") && !s.includes("SECRET-SENTINEL") && !s.includes("No folder"));
});

test('never opens auth-secrets files', async () => {
  const root = makeRoot();
  const seen = [];
  const names = ['readFileSync', 'readFile', 'openSync', 'open', 'statSync', 'lstatSync', 'existsSync', 'readdirSync', 'createReadStream'];
  const orig = {};
  for (const n of names) {
    orig[n] = fs[n];
    fs[n] = function (...a) { seen.push(String(a[0])); return orig[n].apply(this, a); };
  }
  const origP = fs.promises.readFile;
  fs.promises.readFile = function (...a) { seen.push(String(a[0])); return origP.apply(this, a); };
  try { await collect(root); } finally {
    for (const n of names) fs[n] = orig[n];
    fs.promises.readFile = origP;
  }
  assert.ok(seen.some((p) => p.endsWith('state.json')));
  assert.deepEqual(seen.filter((p) => /auth-secrets|credentials|device-key/.test(p)), []);
});

test('unparsable first read, valid retry => ok', async () => {
  const root = makeRoot();
  const orig = fs.readFileSync;
  let n = 0;
  fs.readFileSync = function (f, ...r) {
    if (String(f).endsWith('state.json') && n++ === 0) return '{ torn';
    return orig.call(this, f, ...r);
  };
  let snaps;
  try { snaps = await collect(root); } finally { fs.readFileSync = orig; }
  assert.equal(snaps[0].health, 'ok');
  assert.equal(snaps[0].data.projects.length, 2);
});

test('unparsable twice => degraded, retains previous data', async () => {
  const root = makeRoot();
  const snaps = [];
  const stop = await freebuff(root, { intervalMs: 20 }).start((s) => snaps.push(s));
  assert.equal(snaps[0].health, 'ok');
  fs.writeFileSync(path.join(root, 'state.json'), '{ broken');
  await wait(80);
  stop();
  const d = snaps.find((s) => s.health === 'degraded');
  assert.ok(d);
  assert.equal(d.data.error, GENERIC_ERROR);
  assert.equal(d.data.projects.length, 2);
});

test('degraded on first poll has empty projects', async () => {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, 'state.json'), 'nope');
  const snaps = await collect(root);
  assert.equal(snaps[0].health, 'degraded');
  assert.deepEqual(snaps[0].data.projects, []);
});

test('missing root => no-data', async () => {
  const snaps = await collect(path.join(os.tmpdir(), 'fb-does-not-exist-xyz'));
  assert.equal(snaps[0].health, 'no-data');
  assert.deepEqual(snaps[0].data, { projects: [] });
});

test('stop() prevents further emits; throwing emit tolerated', async () => {
  const root = makeRoot();
  let count = 0;
  const stop = await freebuff(root, { intervalMs: 10 }).start(() => { count++; throw new Error('x'); });
  stop();
  const c = count;
  fs.writeFileSync(path.join(root, 'state.json'), '{}');
  await wait(60);
  assert.equal(count, c);
});

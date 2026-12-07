'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { claudeUsage, mapUsage, defaultReadToken } = require('../collectors/claude-usage.js');

const TOKEN = 'TOKEN-SENTINEL-123';
const raw = {
  windows: [
    { label: 'Weekly · all models', percent_used: 42.5, resets_at: '2026-11-05T00:00:00.000Z' },
    { label: '5-hour limit', percent_used: 10, resets_at: '2026-11-01T15:00:00Z' },
  ],
};
const manual = { windows: [{ label: 'Weekly · all models', percent_used: 30, resets_at: '2026-11-05T00:00:00.000Z' }] };

async function run(opts, { ticks = 0, intervalMs } = {}) {
  const snaps = [];
  const logs = [];
  const orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    orig[k] = console[k];
    console[k] = (...a) => logs.push(a.map(String).join(' '));
  }
  let stop;
  try {
    stop = await claudeUsage({ intervalMs, ...opts }).start((s) => snaps.push(s));
    if (ticks) await new Promise((r) => setTimeout(r, ticks));
  } finally {
    if (stop) stop();
    Object.assign(console, orig);
  }
  const blob = JSON.stringify(snaps) + logs.join('\n');
  assert.ok(!blob.includes(TOKEN), 'token leaked');
  return snaps;
}

test('id is claude-usage', () => {
  assert.equal(claudeUsage({}).id, 'claude-usage');
});

test('successful fetch maps windows, health ok', async () => {
  let seen;
  const [s] = await run({
    readToken: async () => TOKEN,
    fetchUsage: async (t) => ((seen = t), raw),
  });
  assert.equal(seen, TOKEN);
  assert.equal(s.source, 'claude-usage');
  assert.equal(s.health, 'ok');
  assert.deepEqual(s.data.windows, [
    { label: 'Weekly · all models', percentUsed: 42.5, resetsAt: '2026-11-05T00:00:00.000Z' },
    { label: '5-hour limit', percentUsed: 10, resetsAt: '2026-11-01T15:00:00.000Z' },
  ]);
});

test('null token, no manual -> no-data', async () => {
  const [s] = await run({ readToken: async () => null, fetchUsage: async () => assert.fail('no fetch') });
  assert.equal(s.health, 'no-data');
  assert.deepEqual(s.data.windows, []);
});

test('null token + manual -> degraded with manual values', async () => {
  const [s] = await run({ readToken: async () => null, fetchUsage: async () => raw, manual });
  assert.equal(s.health, 'degraded');
  assert.equal(s.data.windows[0].percentUsed, 30);
});

test('readToken rejection treated like null token', async () => {
  const [s] = await run({ readToken: async () => { throw new Error('boom ' + TOKEN); }, fetchUsage: async () => raw });
  assert.equal(s.health, 'no-data');
});

test('fetch throws -> degraded, generic error, no raw message', async () => {
  const [s] = await run({
    readToken: async () => TOKEN,
    fetchUsage: async () => { throw new Error('401 bearer ' + TOKEN); },
  });
  assert.equal(s.health, 'degraded');
  assert.deepEqual(s.data.windows, []);
  assert.equal(s.data.error, 'usage fetch failed');
});

test('fetch throws + manual -> degraded with manual windows', async () => {
  const [s] = await run({
    readToken: async () => TOKEN,
    fetchUsage: async () => { throw new Error(TOKEN); },
    manual,
  });
  assert.equal(s.health, 'degraded');
  assert.equal(s.data.windows.length, 1);
  assert.equal(s.data.error, 'usage fetch failed');
});

test('mapUsage clamps, handles junk, invalid dates -> null', () => {
  const w = mapUsage({
    windows: [
      { label: 'a', percent_used: 150, resets_at: 'not a date' },
      { label: 'b', percent_used: -5, resets_at: null },
      { label: 'c', percent_used: 'abc', resets_at: undefined },
      { label: 'd', percent_used: '55', resets_at: 0 },
    ],
  });
  assert.deepEqual(w.map((x) => x.percentUsed), [100, 0, 0, 55]);
  assert.deepEqual(w.map((x) => x.resetsAt), [null, null, null, null]);
  for (const bad of [null, undefined, 5, 'x', {}, { windows: 'no' }, { windows: [null, 3, {}] }]) {
    assert.doesNotThrow(() => mapUsage(bad));
    assert.ok(Array.isArray(mapUsage(bad)));
  }
});

test('polls on interval, stop clears it', async () => {
  let n = 0;
  const opts = { readToken: async () => TOKEN, fetchUsage: async () => (n++, raw) };
  const snaps = await run(opts, { ticks: 80, intervalMs: 20 });
  assert.ok(snaps.length >= 3, 'got ' + snaps.length);
  const after = n;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, after, 'kept polling after stop');
});

test('defaultReadToken resolves null', async () => {
  assert.equal(await defaultReadToken(), null);
});

test('no emit after stop while fetch in flight', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const snaps = [];
  let n = 0;
  const c = claudeUsage({
    readToken: async () => TOKEN,
    fetchUsage: async () => (n++ === 0 ? raw : (await gate, raw)),
    intervalMs: 10,
  });
  const stop = await c.start((s) => snaps.push(s));
  while (n < 2) await new Promise((r) => setTimeout(r, 5));
  const before = snaps.length;
  stop();
  release();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(snaps.length, before);
});

test('throwing emit does not cause unhandledRejection', async () => {
  let unhandled = 0;
  const h = () => unhandled++;
  process.on('unhandledRejection', h);
  try {
    let calls = 0;
    const stop = await claudeUsage({
      readToken: async () => null,
      fetchUsage: async () => raw,
      intervalMs: 10,
    }).start(() => { if (calls++ > 0) throw new Error('emit boom'); });
    await new Promise((r) => setTimeout(r, 60));
    stop();
    assert.ok(calls > 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', h);
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { createNetHealth, connectMs } = require('../net-health');

test('net health is ok, slow or down from the best connect time, and reports only changes', async () => {
  let times = [30, 50];
  const seen = [];
  const h = createNetHealth({ probe: async () => times.shift(), emit: (s) => seen.push(s.status) });
  assert.strictEqual((await h.check()).status, 'ok');
  assert.strictEqual(h.note(), null);
  times = [1900, null];
  assert.strictEqual((await h.check()).status, 'slow');
  assert.strictEqual(h.note(), 'network slow: internet round trip 1.9 s');
  times = [1500, 1400];
  await h.check();
  times = [null, null];
  assert.strictEqual((await h.check()).status, 'down');
  assert.match(h.note(), /network down/);
  assert.deepStrictEqual(seen, ['ok', 'slow', 'down'], 'slow -> slow is not a change');
});

test('connectMs times a real TCP connect and gives null when nothing listens', async () => {
  const srv = net.createServer((s) => s.destroy());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const ms = await connectMs('127.0.0.1', port);
  assert.ok(Number.isFinite(ms) && ms >= 0);
  await new Promise((r) => srv.close(r));
  assert.strictEqual(await connectMs('127.0.0.1', port, { timeoutMs: 1000 }), null);
});

test('with confirm 2 a single odd reading is not a change; two in a row are', async () => {
  let times = [];
  const seen = [];
  const h = createNetHealth({ probe: async () => times.shift(), emit: (s) => seen.push(s.status), confirm: 2 });
  times = [30, 50]; assert.strictEqual((await h.check()).status, 'ok', 'the first reading counts at once');
  times = [900, 800]; assert.strictEqual((await h.check()).status, 'ok', 'one slow sample is held');
  times = [30, 40]; await h.check();
  times = [900, 800]; await h.check();
  times = [700, 800]; assert.strictEqual((await h.check()).status, 'slow', 'two slow in a row');
  times = [null, null]; await h.check();
  times = [30, 30]; assert.strictEqual((await h.check()).status, 'slow', 'down then ok: neither repeated');
  times = [30, 30]; assert.strictEqual((await h.check()).status, 'ok');
  assert.deepStrictEqual(seen, ['ok', 'slow', 'ok']);
});

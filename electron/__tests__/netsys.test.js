'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createNetSys, parsePing, uplinkDown } = require('../netsys');

test('ping output parses, including <1ms and timeouts', () => {
  assert.strictEqual(parsePing('Reply from 192.168.50.1: bytes=32 time=2ms TTL=64'), 2);
  assert.strictEqual(parsePing('Reply from 192.168.50.2: bytes=32 time<1ms TTL=64'), 1);
  assert.strictEqual(parsePing('Request timed out.'), null);
});

test('the uplink alert fires when every gateway is slow or silent while the LAN is fast', () => {
  const h = (role, ms) => ({ name: role, role, ms, history: [ms] });
  assert.match(uplinkDown([h('gateway', 900), h('lan', 1)]), /gateway 900 ms while lan 1 ms/);
  assert.match(uplinkDown([h('gateway', null), h('lan', 2)]), /not answering/);
  assert.strictEqual(uplinkDown([h('gateway', 3), h('lan', 1)]), null);
  assert.strictEqual(uplinkDown([h('gateway', 900), h('lan', 40)]), null, 'whole network slow: not the uplink');
});

test('hosts are validated, pinged without a shell, and an alert is sent once per 30 minutes', async () => {
  let cfg = { hosts: [{ name: 'pfSense', host: '192.168.50.1', role: 'gateway' }, { name: 'NAS', host: '192.168.50.2', role: 'lan' }] };
  const calls = []; const notes = []; let t = 0;
  const execFile = (cmd, args, o, cb) => { calls.push([cmd, args[args.length - 1]]); cb(null, cmd === 'ping' ? (args.includes('192.168.50.1') ? 'Request timed out.' : 'time<1ms') : ''); };
  const ns = createNetSys({ execFile, store: { get: () => cfg, set: (v) => { cfg = v; } }, notify: (n) => notes.push(n), now: () => t, platform: 'win32' });
  const s = await ns.tick();
  assert.deepStrictEqual(s.hosts.map((x) => [x.name, x.ms]), [['pfSense', null], ['NAS', 1]]);
  assert.strictEqual(notes.length, 1);
  t += 60000; await ns.tick();
  assert.strictEqual(notes.length, 1, 'not again within 30 minutes');
  assert.throws(() => ns.setHosts([{ name: 'x', host: '-n 5 evil' }]), /not a host name/);
  assert.deepStrictEqual(ns.setHosts([{ name: 'Pi-hole', host: '192.168.50.9', role: 'lan' }]), [{ name: 'Pi-hole', host: '192.168.50.9', role: 'lan' }]);
  assert.ok(calls.every(([c]) => c === 'ping'), 'only pings: telemetry reads the GPU');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createHaActions, wsUrl } = require('../ha-actions');

function fakeWs() {
  const made = [];
  class WS {
    constructor(url) { this.url = url; this.sent = []; made.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.closed = true; if (this.onclose) this.onclose(); }
    recv(m) { this.onmessage({ data: JSON.stringify(m) }); }
  }
  return { WS, made };
}
const cfg = { url: 'https://ha.local:8123/', token: 'TOKEN-123456', notifyService: 'mobile_app_pixel' };
const tick = () => new Promise((r) => setImmediate(r));

test('wsUrl maps http to ws and https to wss', () => {
  assert.strictEqual(wsUrl('http://ha.local:8123'), 'ws://ha.local:8123/api/websocket');
  assert.strictEqual(wsUrl('https://ha.example.com/'), 'wss://ha.example.com/api/websocket');
});

test('auths, subscribes to notification actions, and answers only Cortex buttons', async () => {
  const { WS, made } = fakeWs();
  const answered = [];
  const a = createHaActions({ getConfig: () => cfg, onDecide: (id, opt) => { answered.push([id, opt]); }, WebSocketImpl: WS, setT: () => 0, clearT: () => {} });
  a.start();
  const s = made[0];
  assert.strictEqual(s.url, 'wss://ha.local:8123/api/websocket');
  s.recv({ type: 'auth_required' });
  assert.deepStrictEqual(s.sent[0], { type: 'auth', access_token: 'TOKEN-123456' });
  s.recv({ type: 'auth_ok' });
  assert.deepStrictEqual(s.sent[1], { id: 1, type: 'subscribe_events', event_type: 'mobile_app_notification_action' });
  s.recv({ type: 'result', id: 1, success: true });
  assert.strictEqual(a.status(), 'listening');
  s.recv({ type: 'event', event: { data: { action: 'CORTEX_D-37_2' } } });
  s.recv({ type: 'event', event: { data: { action: 'OPEN_GARAGE' } } });
  s.recv({ type: 'event', event: { data: { action: 'CORTEX_D-37_2; rm' } } });
  await tick();
  assert.deepStrictEqual(answered, [['D-37', '2']]);
});

test('no notify service means no connection; a bad token stops retrying', () => {
  const { WS, made } = fakeWs();
  const off = createHaActions({ getConfig: () => ({ ...cfg, notifyService: '' }), onDecide() {}, WebSocketImpl: WS, setT: () => 0, clearT: () => {} });
  off.start();
  assert.strictEqual(made.length, 0);
  const retries = [];
  const a = createHaActions({ getConfig: () => cfg, onDecide() {}, WebSocketImpl: WS, setT: (f, ms) => { retries.push(ms); return 1; }, clearT: () => {} });
  a.start();
  made[0].recv({ type: 'auth_invalid' });
  assert.strictEqual(a.status(), 'auth-failed');
  assert.deepStrictEqual(retries, []);
});

test('a dropped connection retries with backoff', () => {
  const { WS, made } = fakeWs();
  const retries = [];
  const a = createHaActions({ getConfig: () => cfg, onDecide() {}, WebSocketImpl: WS, setT: (f, ms) => { retries.push(ms); return { unref() {} }; }, clearT: () => {} });
  a.start();
  made[0].onclose();
  assert.deepStrictEqual(retries, [5000]);
  assert.strictEqual(a.status(), 'error');
});

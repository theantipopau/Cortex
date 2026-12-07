'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPhoneServer } = require('../phone-server');

function memStore(init = null) { let v = init; return { get: () => v, set: (x) => { v = x; } }; }

async function mk(extra = {}) {
  const calls = { heard: [], said: [] };
  const srv = createPhoneServer({
    port: 0,
    page: '<!doctype html><title>Cortex</title>',
    store: memStore(),
    assistant: { answer: async (device, q) => { calls.heard.push([device, q]); return `Reply to ${q}`; }, forget() {} },
    transcribe: async (buf, mime) => (buf.length ? { text: `heard ${buf.length} bytes ${mime}` } : { error: 'no audio' }),
    speak: async (text) => { calls.said.push(text); return { url: 'data:audio/wav;base64,AAAA' }; },
    ...extra,
  });
  const port = await srv.start();
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  return { srv, url, calls };
}

const json = (body, token) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

async function pair(t) {
  const { code } = t.srv.newCode();
  const r = await fetch(t.url('/api/pair'), json({ code, name: 'Pixel' }));
  return (await r.json()).token;
}

test('serves the page and binds to localhost only', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const r = await fetch(s.url('/'));
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.match(await r.text(), /Cortex/);
  assert.strictEqual(s.srv.info().host, '127.0.0.1');
});

test('pairing: a code works once, stores only a hash, and the token then authorises', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const { code } = s.srv.newCode();
  assert.match(code, /^\d{6}$/);
  const r = await fetch(s.url('/api/pair'), json({ code, name: 'Pixel 9' }));
  assert.strictEqual(r.status, 200);
  const { token } = await r.json();
  assert.ok(token.length >= 40);
  assert.strictEqual((await fetch(s.url('/api/pair'), json({ code, name: 'again' }))).status, 403, 'code is single use');
  const devices = s.srv.devices();
  assert.strictEqual(devices.length, 1);
  assert.strictEqual(devices[0].name, 'Pixel 9');
  assert.ok(!JSON.stringify(devices).includes(token), 'the token itself is never listed');
  const ping = await fetch(s.url('/api/ping'), { headers: { authorization: `Bearer ${token}` } });
  assert.strictEqual(ping.status, 200);
});

test('pairing: wrong codes are refused and five misses void the code; expired codes fail', async (t) => {
  let now = 1000;
  const s = await mk({ now: () => now });
  t.after(() => s.srv.stop());
  const { code } = s.srv.newCode();
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.strictEqual((await fetch(s.url('/api/pair'), json({ code: wrong }))).status, 403);
  assert.strictEqual((await fetch(s.url('/api/pair'), json({ code }))).status, 403, 'voided after five misses');
  const c2 = s.srv.newCode().code;
  now += 11 * 60000;
  assert.strictEqual((await fetch(s.url('/api/pair'), json({ code: c2 }))).status, 403, 'expired');
  assert.strictEqual((await fetch(s.url('/api/pair'), json({}))).status, 403, 'no code configured');
});

test('ask needs a paired device; revoking ends access', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  assert.strictEqual((await fetch(s.url('/api/ask'), json({ text: 'hi' }))).status, 401);
  assert.strictEqual((await fetch(s.url('/api/ask'), json({ text: 'hi' }, 'nope'))).status, 401);
  const token = await pair(s);
  assert.strictEqual((await fetch(s.url('/api/ask'), json({ text: 'hi' }, token))).status, 200);
  s.srv.revoke(s.srv.devices()[0].id);
  assert.strictEqual((await fetch(s.url('/api/ask'), json({ text: 'hi' }, token))).status, 401);
});

test('ask with text answers and speaks; with audio it transcribes first', async (t) => {
  const s = await mk();
  t.after(() => s.srv.stop());
  const token = await pair(s);
  const r = await (await fetch(s.url('/api/ask'), json({ text: 'What is Cortex doing?' }, token))).json();
  assert.deepStrictEqual(r, { heard: 'What is Cortex doing?', reply: 'Reply to What is Cortex doing?', audio: 'data:audio/wav;base64,AAAA' });
  const a = await fetch(s.url('/api/ask'), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/mp4' }, body: Buffer.alloc(10) });
  const ra = await a.json();
  assert.strictEqual(ra.heard, 'heard 10 bytes audio/mp4');
  assert.strictEqual(s.calls.heard[1][1], 'heard 10 bytes audio/mp4');
  assert.strictEqual(s.calls.heard[0][0], s.calls.heard[1][0], 'same device id both times');
});

test('ask reports a speech or model failure as JSON, and audio failure still returns the text', async (t) => {
  const s = await mk({
    transcribe: async () => ({ error: 'nothing heard' }),
    speak: async () => ({ error: 'neural voice not installed' }),
  });
  t.after(() => s.srv.stop());
  const token = await pair(s);
  const bad = await fetch(s.url('/api/ask'), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/webm' }, body: Buffer.alloc(4) });
  assert.strictEqual(bad.status, 422);
  assert.deepStrictEqual(await bad.json(), { error: 'nothing heard' });
  const r = await (await fetch(s.url('/api/ask'), json({ text: 'hi' }, token))).json();
  assert.strictEqual(r.reply, 'Reply to hi');
  assert.strictEqual(r.audio, null);
  assert.strictEqual(r.speakError, 'neural voice not installed');
});

test('oversized bodies and unknown routes are refused', async (t) => {
  const s = await mk({ maxAudio: 100 });
  t.after(() => s.srv.stop());
  const token = await pair(s);
  const big = await fetch(s.url('/api/ask'), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/webm' }, body: Buffer.alloc(500) });
  assert.strictEqual(big.status, 413);
  assert.strictEqual((await fetch(s.url('/nope'))).status, 404);
});

test('setEnabled starts and stops the server and remembers the choice; a busy port is reported', async (t) => {
  const store = memStore();
  const s = await mk({ store });
  await s.srv.stop();
  const on = await s.srv.setEnabled(true);
  t.after(() => s.srv.stop());
  assert.strictEqual(on.enabled, true);
  assert.strictEqual(on.running, true);
  assert.strictEqual(store.get().enabled, true);
  assert.strictEqual((await fetch(`http://127.0.0.1:${on.port}/`)).status, 200);
  const off = await s.srv.setEnabled(false);
  assert.deepStrictEqual([off.enabled, off.running], [false, false]);
  const blocker = require('node:http').createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  t.after(() => blocker.close());
  const clash = createPhoneServer({ port: blocker.address().port, page: '', store: memStore(), assistant: { answer: async () => '', forget() {} }, transcribe: async () => ({}), speak: async () => ({}) });
  const r = await clash.setEnabled(true);
  assert.strictEqual(r.running, false);
  assert.match(r.error, /in use/);
});

test('an error after start is reported and the server shows stopped', async (t) => {
  const logged = [];
  const s = await mk({ log: (m) => logged.push(m) });
  t.after(() => s.srv.stop());
  const raw = s.srv._server();
  t.after(() => raw.close());
  raw.emit('error', new Error('boom'));
  const i = s.srv.info();
  assert.strictEqual(i.running, false);
  assert.match(i.error, /boom/);
  assert.match(logged.join('\n'), /boom/);
});

function fakeCortex() {
  const calls = { ack: [], answer: [], sent: [] };
  const cortex = {
    attention: { list: () => [{ id: 'a1', title: 'Disk full', detail: 'C: 98%', severity: 'critical', state: 'open', fingerprint: 'x' }], acknowledge: (id) => { calls.ack.push(id); return true; } },
    decisions: { list: () => [{ id: 'D-12', question: 'Start run?', options: [{ id: 'go', label: 'Start run' }], recommended: 'go', blocking: true, extra: 'hidden' }], answer: (id, optionId) => { calls.answer.push([id, optionId]); return true; } },
    chat: { read: () => [{ role: 'user', text: 'hi' }], send: (text) => { calls.sent.push(text); } },
    jobs: { list: () => Array.from({ length: 40 }, (_, i) => ({ id: `j${i}`, worker: 'codex', state: i ? 'done' : 'running', task: 'x'.repeat(300), startedAt: i, output: 'secret output' })) },
  };
  return { cortex, calls };
}

test('data routes need a paired token', async (t) => {
  const { cortex } = fakeCortex();
  const s = await mk({ cortex });
  t.after(() => s.srv.stop());
  for (const [m, p] of [['GET', '/api/needs'], ['POST', '/api/ack'], ['POST', '/api/decide'], ['GET', '/api/chat'], ['POST', '/api/chat'], ['GET', '/api/jobs']]) {
    const r = await fetch(s.url(p), m === 'POST' ? json({}) : {});
    assert.strictEqual(r.status, 401, `${m} ${p}`);
  }
});

test('data routes return their shapes and act through the services', async (t) => {
  const { cortex, calls } = fakeCortex();
  const s = await mk({ cortex });
  t.after(() => s.srv.stop());
  const token = await pair(s);
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const needs = await (await fetch(s.url('/api/needs'), auth)).json();
  assert.deepStrictEqual(needs.attention, [{ id: 'a1', title: 'Disk full', detail: 'C: 98%', severity: 'critical', state: 'open' }]);
  assert.deepStrictEqual(needs.decisions, [{ id: 'D-12', question: 'Start run?', options: [{ id: 'go', label: 'Start run' }], recommended: 'go', blocking: true }]);
  assert.strictEqual(needs.running.length, 1);
  assert.strictEqual(needs.running[0].task.length, 120);
  assert.strictEqual((await fetch(s.url('/api/ack'), json({ id: 'a1' }, token))).status, 200);
  assert.deepStrictEqual(calls.ack, ['a1']);
  assert.strictEqual((await fetch(s.url('/api/decide'), json({ id: 'D-12', optionId: 'go', always: true }, token))).status, 400);
  assert.deepStrictEqual(calls.answer, []);
  assert.strictEqual((await fetch(s.url('/api/decide'), json({ id: 'D-12', optionId: 'go' }, token))).status, 200);
  assert.deepStrictEqual(calls.answer, [['D-12', 'go']]);
  assert.deepStrictEqual(await (await fetch(s.url('/api/chat'), auth)).json(), { messages: [{ role: 'user', text: 'hi' }] });
  assert.strictEqual((await fetch(s.url('/api/chat'), json({ text: 'Hold off on the commit' }, token))).status, 200);
  assert.deepStrictEqual(calls.sent, ['Hold off on the commit']);
  assert.strictEqual((await fetch(s.url('/api/chat'), json({ text: 'x'.repeat(4001) }, token))).status, 400);
  assert.strictEqual(calls.sent.length, 1);
  const jobs = (await (await fetch(s.url('/api/jobs'), auth)).json()).jobs;
  assert.strictEqual(jobs.length, 30);
  assert.ok(!JSON.stringify(jobs).includes('secret output'));
});

test('push routes need a token and pass the subscription to the push service; revoke unsubscribes', async (t) => {
  const subs = {};
  const push = { publicKey: () => 'PUBKEY', subscribe: (id, s) => { if (!s || !s.endpoint) return false; subs[id] = s; return true; }, unsubscribe: (id) => { delete subs[id]; }, devicesWithPush: () => Object.keys(subs) };
  const s = await mk({ push });
  t.after(() => s.srv.stop());
  assert.strictEqual((await fetch(s.url('/api/push/key'))).status, 401);
  assert.strictEqual((await fetch(s.url('/api/push/subscribe'), json({ subscription: {} }))).status, 401);
  const token = await pair(s);
  assert.deepStrictEqual(await (await fetch(s.url('/api/push/key'), { headers: { authorization: `Bearer ${token}` } })).json(), { key: 'PUBKEY' });
  assert.strictEqual((await fetch(s.url('/api/push/subscribe'), json({ subscription: {} }, token))).status, 400);
  assert.strictEqual((await fetch(s.url('/api/push/subscribe'), json({ subscription: { endpoint: 'https://x/y' } }, token))).status, 200);
  const id = s.srv.devices()[0].id;
  assert.deepStrictEqual(Object.keys(subs), [id]);
  assert.strictEqual(s.srv.devices()[0].push, true);
  assert.strictEqual((await fetch(s.url('/api/push/unsubscribe'), json({}, token))).status, 200);
  assert.deepStrictEqual(Object.keys(subs), []);
  await fetch(s.url('/api/push/subscribe'), json({ subscription: { endpoint: 'https://x/y' } }, token));
  s.srv.revoke(id);
  assert.deepStrictEqual(Object.keys(subs), []);
});

test('the installable shell is served without a token and holds no data', async (t) => {
  const fsx = require('node:fs'); const pathx = require('node:path'); const os = require('node:os');
  const fonts = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'phone-fonts-'));
  fsx.writeFileSync(pathx.join(fonts, 'inter-latin-400-normal-AbC123.woff2'), 'woff');
  t.after(() => fsx.rmSync(fonts, { recursive: true, force: true }));
  const s = await mk({ page: undefined, fontsDir: fonts });
  t.after(() => s.srv.stop());
  const types = {
    '/': /text\/html/, '/app.js': /javascript/, '/app.css': /text\/css/, '/sw.js': /javascript/,
    '/manifest.webmanifest': /application\/manifest\+json/, '/icons/apple-touch-icon.png': /image\/png/, '/icons/cortex-512.png': /image\/png/,
    '/fonts/inter-latin-400-normal.woff2': /font\/woff2/,
  };
  for (const [p, re] of Object.entries(types)) {
    const r = await fetch(s.url(p));
    assert.strictEqual(r.status, 200, p);
    assert.match(r.headers.get('content-type'), re, p);
    assert.strictEqual(r.headers.get('access-control-allow-origin'), null, p);
  }
  assert.strictEqual((await fetch(s.url('/fonts/evil.woff2'))).status, 404);
  assert.strictEqual((await fetch(s.url('/fonts/..%2Fphone-server.js'))).status, 404);
  assert.strictEqual((await fetch(s.url('/../phone-server.js'))).status, 404);
  const m = await (await fetch(s.url('/manifest.webmanifest'))).json();
  assert.strictEqual(m.name, 'Cortex');
  assert.strictEqual(m.short_name, 'Cortex');
  assert.strictEqual(m.display, 'standalone');
  assert.strictEqual(m.background_color, '#0c0d10');
  assert.strictEqual(m.theme_color, '#0c0d10');
  assert.deepStrictEqual(m.icons.map((i) => i.sizes).sort(), ['180x180', '512x512']);
  const page = await (await fetch(s.url('/'))).text();
  assert.match(page, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png">/);
  assert.match(page, /<link rel="manifest" href="\/manifest.webmanifest">/);
  const csp = (await fetch(s.url('/'))).headers.get('content-security-policy');
  for (const d of ["worker-src 'self'", "font-src 'self'", "manifest-src 'self'"]) assert.ok(csp.includes(d), d);
});

test('voice replies: a decision answer is read back and applies only on yes; free words message Cortex', async (t) => {
  const { cortex, calls } = fakeCortex();
  const s = await mk({ cortex });
  t.after(() => s.srv.stop());
  assert.strictEqual((await fetch(s.url('/api/voice'), json({ text: 'start run' }))).status, 401);
  const token = await pair(s);
  const v = async (body) => (await fetch(s.url('/api/voice'), json(body, token))).json();
  const c = await v({ text: 'start run', focus: { kind: 'decision', id: 'D-12' } });
  assert.strictEqual(c.kind, 'confirm');
  assert.strictEqual(c.say, 'Start run, shall I?');
  assert.deepStrictEqual(calls.answer, [], 'nothing applied before yes');
  const no = await v({ text: 'no', confirm: c.confirm });
  assert.strictEqual(no.kind, 'cancelled');
  assert.deepStrictEqual(calls.answer, []);
  const c2 = await v({ text: 'start run', focus: { kind: 'decision', id: 'D-12' } });
  assert.strictEqual((await v({ yes: true, confirm: c2.confirm })).kind, 'done');
  assert.deepStrictEqual(calls.answer, [['D-12', 'go']]);
  assert.strictEqual((await fetch(s.url('/api/voice'), json({ yes: true, confirm: c2.confirm }, token))).status, 409, 'a confirm token works once');
  assert.strictEqual((await v({ text: 'acknowledge', focus: { kind: 'attention', id: 'a1' } })).kind, 'ack');
  assert.deepStrictEqual(calls.ack, ['a1']);
  const m = await v({ text: 'start run' });
  assert.strictEqual(m.kind, 'message');
  assert.deepStrictEqual(calls.sent, ['start run'], 'misheard with no focus: sent to Cortex, not applied');
  const a = await fetch(s.url('/api/voice?kind=attention&id=a1'), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'audio/mp4' }, body: Buffer.alloc(10) });
  assert.strictEqual((await a.json()).heard, 'heard 10 bytes audio/mp4');
});

test('speak reads a short text in the JARVIS voice for a paired phone only', async (t) => {
  const { cortex } = fakeCortex();
  const s = await mk({ cortex });
  t.after(() => s.srv.stop());
  assert.strictEqual((await fetch(s.url('/api/speak'), json({ text: 'hi' }))).status, 401);
  const token = await pair(s);
  assert.deepStrictEqual(await (await fetch(s.url('/api/speak'), json({ text: 'Disk full' }, token))).json(), { audio: 'data:audio/wav;base64,AAAA' });
  assert.strictEqual(s.calls.said.at(-1), 'Disk full');
  assert.strictEqual((await fetch(s.url('/api/speak'), json({ text: 'x'.repeat(601) }, token))).status, 400);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startCortexMcp } = require('../cortex-mcp');
const { createCapture } = require('../capture');
const { createGeminiImage } = require('../gemini-image');
const { createRunTracker } = require('../run-tracker');
const { createHomeAssistant } = require('../home-assistant');

const KEY = 'AIza-SECRET-KEY-123';
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ctools-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

test('capture saves a PNG under .cortex/captures with a timestamped name', async (t) => {
  const proj = tmp(t);
  const src = (name) => ({ name, thumbnail: { toPNG: () => PNG } });
  const desktopCapturer = { getSources: async () => [src('Screen 1'), src('Blender - cube'), src('Notes')] };
  const cap = createCapture({ desktopCapturer, getProjectPath: () => proj, now: () => Date.UTC(2026, 10, 2, 10, 0, 0) });
  const a = await cap.capture({ target: 'screen' });
  assert.ok(a.path.startsWith(path.join(proj, '.cortex', 'captures')));
  assert.match(path.basename(a.path), /^2026-11-02T10-00-00-000Z\.png$/);
  assert.deepStrictEqual(fs.readFileSync(a.path), PNG);
  const w = await cap.capture({ target: 'window', windowTitle: 'BLENDER' });
  assert.match(path.basename(w.path), /-BLENDER\.png$/);
  await assert.rejects(cap.capture({ target: 'window', windowTitle: 'nothing' }), /no window/);
  await assert.rejects(cap.capture({ target: 'window' }), /windowTitle/);
  await assert.rejects(createCapture({ desktopCapturer, getProjectPath: () => null }).capture({ target: 'screen' }), /no project/);
});

function geminiHarness({ now = () => Date.UTC(2026, 10, 2, 12) } = {}) {
  const calls = [];
  const h = { calls, fail: false, clock: now };
  let stored = { url: 'gemini', token: KEY };
  const store = { get: () => stored, set: (v) => { stored = v; } };
  const fetch = async (url, o) => {
    calls.push([url, o]);
    if (url.endsWith('/models')) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'models/gemini-text' }, { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] }] }) };
    if (h.fail) return { ok: false, status: 429, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } }] } }] }) };
  };
  h.g = createGeminiImage({ store, fetch, now: () => h.clock(), cap: 20 });
  return h;
}

async function mcpSetup(t, extra = {}) {
  const d = tmp(t);
  const listeners = new Set();
  const jobs = new Map([
    ['a1', { id: 'a1', state: 'running', lastLine: '', output: 'x'.repeat(100) + 'TAIL' }],
    ['b2', { id: 'b2', state: 'running', lastLine: '', output: '' }],
    ['c3', { id: 'c3', state: 'done', lastLine: '', output: '' }],
  ]);
  const runner = {
    get: (id) => jobs.get(id) || null,
    onUpdate: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    change(id, state) { jobs.get(id).state = state; for (const l of [...listeners]) l(jobs.get(id)); },
  };
  const srv = await startCortexMcp({ runner, workers: [], configPath: path.join(d, 'c.json'), ...extra });
  t.after(() => srv.stop());
  const cfg = JSON.parse(fs.readFileSync(path.join(d, 'c.json'), 'utf8')).mcpServers.cortex;
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  t.after(() => client.close());
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    let data = null; try { data = JSON.parse(r.content[0].text); } catch { /* error text */ }
    return { ...r, data };
  };
  return { runner, call };
}

test('generate_image sends the key only as x-goog-api-key to generativelanguage.googleapis.com and never returns it', async (t) => {
  const proj = tmp(t);
  const h = geminiHarness();
  const { call } = await mcpSetup(t, { gemini: h.g, getProjectPath: () => proj });
  const r = await call('generate_image', { prompt: 'a cat', fileName: 'cat.png' });
  assert.ok(fs.existsSync(r.data.path));
  assert.ok(!r.content[0].text.includes(KEY));
  assert.strictEqual(h.calls.length, 2);
  for (const [url, o] of h.calls) {
    assert.strictEqual(new URL(url).host, 'generativelanguage.googleapis.com');
    assert.ok(!url.includes(KEY));
    assert.strictEqual(o.headers['x-goog-api-key'], KEY);
    assert.ok(!String(o.body || '').includes(KEY));
  }
  assert.ok(h.calls[1][0].includes('gemini-2.5-flash-image:generateContent'));
  assert.ok(!JSON.stringify(h.g.status()).includes(KEY));
  assert.deepStrictEqual(h.g.status(), { configured: true, used: 1, cap: 20 });
  // never overwrites
  const r2 = await call('generate_image', { prompt: 'a cat', fileName: 'cat.png' });
  assert.strictEqual(path.basename(r2.data.path), 'cat-2.png');
});

test('generate_image rejects fileName with path parts', async (t) => {
  const proj = tmp(t);
  const h = geminiHarness();
  for (const n of ['../x.png', 'a/b.png', 'a\\b.png', 'x.jpg', '..png']) await assert.rejects(h.g.generateToFile(proj, 'p', n), /fileName/);
  const { call } = await mcpSetup(t, { gemini: h.g, getProjectPath: () => proj });
  const r = await call('generate_image', { prompt: 'x', fileName: '../evil.png' });
  assert.strictEqual(r.isError, true);
  assert.strictEqual(h.calls.length, 0);
});

test('image cap: 21st image in a day errors; failures do not count; counter resets next day', async () => {
  const h = geminiHarness();
  h.fail = true;
  await assert.rejects(h.g.generate('x'), /quota/);
  assert.strictEqual(h.g.status().used, 0);
  h.fail = false;
  for (let i = 0; i < 20; i++) await h.g.generate('x');
  await assert.rejects(h.g.generate('x'), /cap/);
  const before = h.calls.length;
  await assert.rejects(h.g.generate('x'), /cap/);
  assert.strictEqual(h.calls.length, before); // no network once capped
  h.clock = () => Date.UTC(2026, 10, 4, 12);
  await h.g.generate('x');
  assert.strictEqual(h.g.status().used, 1);
});

test('gemini 429 shows Google\'s message and falls back to the next image model, flash first', async () => {
  const { createGeminiImage } = require('../gemini-image');
  const tried = [];
  const fetch = async (url) => {
    if (url.endsWith('/models')) return { ok: true, status: 200, json: async () => ({ models: [{ name: 'models/pro-image' }, { name: 'models/flash-image' }] }) };
    tried.push(url.split('/').pop());
    if (url.includes('flash-image')) return { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded, limit: 0' } }) };
    return { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded for pro' } }) };
  };
  const g = createGeminiImage({ store: { get: () => ({ token: 'k'.repeat(10) }), set() {} }, fetch });
  await assert.rejects(g.generate('x'), /HTTP 429\): Quota exceeded for pro/);
  assert.deepStrictEqual(tried, ['flash-image:generateContent', 'pro-image:generateContent']);
});

test('gemini without a key errors and makes no request', async () => {
  const calls = [];
  const g = createGeminiImage({ store: { get: () => null, set() {} }, fetch: async (...a) => { calls.push(a); } });
  await assert.rejects(g.generate('x'), /not set/);
  assert.strictEqual(calls.length, 0);
});

test('wait_jobs returns on the first change across several jobs and caps waitMs at 120000', async (t) => {
  const { runner, call } = await mcpSetup(t);
  const p = call('wait_jobs', { jobIds: ['a1', 'b2'], waitMs: 99999999 }); // clamped, resolves on change
  setTimeout(() => runner.change('b2', 'done'), 100);
  const r = await p;
  assert.deepStrictEqual(r.data.changed, ['b2']);
  assert.deepStrictEqual(r.data.jobs.map((j) => j.state), ['running', 'done']);
  const t0 = Date.now();
  const r2 = await call('wait_jobs', { jobIds: ['c3'], waitMs: 120000 }); // all final: immediate
  assert.ok(Date.now() - t0 < 2000);
  assert.deepStrictEqual(r2.data.changed, []);
  const r3 = await call('wait_jobs', { jobIds: ['a1'], waitMs: 150 });
  assert.deepStrictEqual(r3.data.changed, []);
  assert.strictEqual((await call('wait_jobs', { jobIds: ['nope'], waitMs: 0 })).isError, true);
});

test('job_output tails', async (t) => {
  const { call } = await mcpSetup(t);
  assert.strictEqual((await call('job_output', { jobId: 'a1', tailChars: 10 })).data.output, 'xxxxxxTAIL');
  assert.strictEqual((await call('job_output', { jobId: 'a1', tailChars: 20001 })).isError, true);
});

test('notify shows toast + Windows notification + HA notify when configured, and no HA call when not', async (t) => {
  const sent = []; const calls = [];
  let cfg = { url: 'http://ha.local:8123', token: 'TOK' };
  const ha = createHomeAssistant({ store: { get: () => cfg, set: (v) => { cfg = v; } }, emit() {}, schedule: () => () => {}, fetch: async (u, o) => { calls.push([u, o]); return { status: 200 }; } });
  const notify = async ({ kind, message }) => { sent.push({ kind, message }); await ha.notify('Cortex', message); };
  const { call } = await mcpSetup(t, { notify });
  await call('notify', { kind: 'done', message: 'all good' });
  assert.deepStrictEqual(sent, [{ kind: 'done', message: 'all good' }]);
  assert.strictEqual(calls.length, 0); // no notifyService
  ha.setNotifyService('mobile_app_pixel');
  await call('notify', { kind: 'paused', message: 'need you' });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0][0], 'http://ha.local:8123/api/services/notify/mobile_app_pixel');
  assert.strictEqual(calls[0][1].method, 'POST');
  assert.deepStrictEqual(JSON.parse(calls[0][1].body), { title: 'Cortex', message: 'need you' });
  assert.strictEqual(calls[0][1].headers.Authorization, 'Bearer TOK');
  assert.strictEqual((await call('notify', { kind: 'bogus', message: 'x' })).isError, true);
  assert.strictEqual((await call('notify', { kind: 'info', message: 'x'.repeat(301) })).isError, true);
});

test('ha notify service name validated ^[a-z0-9_]+$', () => {
  let cfg = { url: 'http://ha.local', token: 'T' };
  const ha = createHomeAssistant({ store: { get: () => cfg, set: (v) => { cfg = v; } }, emit() {}, schedule: () => () => {}, fetch: async () => ({ status: 200 }) });
  for (const bad of ['../x', 'a/b', 'A', 'a b', 'a.b', 'x?y=1']) assert.throws(() => ha.setNotifyService(bad), /Notify service/);
  assert.strictEqual(ha.setNotifyService('mobile_app_1'), 'mobile_app_1');
  assert.strictEqual(ha.notifyService(), 'mobile_app_1');
  assert.strictEqual(ha.setNotifyService(null), null);
  assert.strictEqual(ha.notifyService(), null);
});

test('run tracker deadline note appears after 2 hours', async (t) => {
  let clock = 1000;
  const runs = createRunTracker({ now: () => clock });
  assert.strictEqual(runs.status(), null);
  const { call } = await mcpSetup(t, { runs });
  const s = await call('start_run', { goal: 'ship it' });
  assert.ok(s.data.runId);
  assert.strictEqual(s.data.deadline, 1000 + 7200000);
  assert.deepStrictEqual(runs.status(), { goal: 'ship it', startedAt: 1000, deadline: 1000 + 7200000, remainingMs: 7200000 });
  assert.strictEqual((await call('job_output', { jobId: 'a1' })).content.length, 1);
  clock += 7200000;
  const late = await call('job_output', { jobId: 'a1' });
  assert.strictEqual(late.content[1].text, 'Autopilot time limit reached: wrap up, cancel or let running jobs finish, then end_run and notify done.');
  assert.strictEqual((await call('end_run', { summary: 'done' })).data.ended, true);
  assert.strictEqual(runs.status(), null);
});

test('start_run asks the user with a card and starts only on Start run', async (t) => {
  const { createDecisionStore } = require('../decisions');
  const proj = tmp(t);
  const runs = createRunTracker({ now: () => 1000 });
  let decisions;
  decisions = createDecisionStore({
    getProjectPath: () => proj,
    onAnswer: (d) => { if (d.app && d.app.handler === 'autopilot-start' && d.answer.optionId === '1' && !runs.status()) runs.start(d.app.goal); },
  });
  const { call } = await mcpSetup(t, { runs, decisions });
  const s = await call('start_run', { goal: 'ship it' });
  assert.strictEqual(s.data.started, false);
  assert.strictEqual(runs.status(), null);
  const card = decisions.list().open[0];
  assert.strictEqual(card.app.handler, 'autopilot-start');
  assert.strictEqual(card.tag, 'autopilot');
  // a second call does not stack another card
  assert.strictEqual((await call('start_run', { goal: 'ship it' })).data.asked, card.id);
  assert.strictEqual(decisions.list().open.length, 1);
  decisions.answer(card.id, { optionId: '1', always: true });
  assert.strictEqual(runs.status().goal, 'ship it');
  // with the standing rule, the next ask starts at once
  runs.end();
  const again = await call('start_run', { goal: 'next' });
  assert.strictEqual(again.data.started, true);
  assert.strictEqual(runs.status().goal, 'next');
});

test('delegate gives any worker a skill: list_skills names it, and its body goes into the task', async (t) => {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'skills', 'tidy-docs'), { recursive: true });
  fs.writeFileSync(path.join(home, 'skills', 'tidy-docs', 'SKILL.md'), '---\nname: tidy-docs\ndescription: Keep docs short\n---\nUse plain words.\n');
  const plug = path.join(home, 'plugins', 'cache', 'p', '1');
  fs.mkdirSync(path.join(plug, 'skills', 'review'), { recursive: true });
  fs.writeFileSync(path.join(plug, 'skills', 'review', 'SKILL.md'), '---\ndescription: Review well\n---\nCheck every branch.\n');
  fs.writeFileSync(path.join(home, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'pack@market': [{ installPath: plug }] } }));
  const started = [];
  const runner = { get: () => null, list: () => [], onUpdate: () => () => {}, start: (o) => { started.push(o); return { id: 'j1', state: 'queued' }; } };
  const { call } = await mcpSetup(t, { runner, claudeHome: home, workers: [{ id: 'groq', label: 'Groq' }] });
  assert.deepStrictEqual((await call('list_skills', {})).data, [{ name: 'pack:review', description: 'Review well' }, { name: 'tidy-docs', description: 'Keep docs short' }]);
  const r = await call('delegate', { worker: 'groq', task: 'Summarise README', mode: 'read', skill: 'tidy-docs' });
  assert.ok(!r.isError, r.content[0].text);
  assert.match(started[0].task, /<skill name="tidy-docs">\nUse plain words\.\n<\/skill>\n\nSummarise README$/);
  assert.doesNotMatch(started[0].task, /description:/);
  const bad = await call('delegate', { worker: 'groq', task: 'x', mode: 'read', skill: 'nope' });
  assert.match(bad.content[0].text, /unknown skill "nope"/);
});

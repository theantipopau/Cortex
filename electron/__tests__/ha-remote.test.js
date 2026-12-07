'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createHomeAssistant } = require('../home-assistant');
const { createHaRemote, createHaUsage, createHaJobEvents } = require('../ha-remote');

const TOKEN = 'SECRET-TOKEN-123';

// fake HA: one input_text value; records requests
function mkHa({ value = '', configured = true } = {}) {
  const st = { value, reqs: [], notes: [] };
  const ha = createHomeAssistant({
    store: { get: () => (configured ? { url: 'http://ha.local:8123', token: TOKEN, notifyService: 'phone' } : null), set() {} },
    emit() {}, schedule: () => () => {},
    fetch: async (u, o) => {
      st.reqs.push([u, o]);
      if (o.method === 'GET') return { status: 200, json: async () => ({ state: st.value }) };
      if (u.endsWith('/input_text/set_value')) { st.value = JSON.parse(o.body).value; return { status: 200 }; }
      if (u.includes('/notify/')) st.notes.push(JSON.parse(o.body).message);
      return { status: 200 };
    },
  });
  return { ha, st };
}

// fake runner: jobs finish when finish(id) is called
function mkRunner() {
  const ls = new Set(); const jobs = new Map(); const started = [];
  return {
    started,
    start(spec) { const job = { id: `j${started.length}`, state: 'running', ...spec }; jobs.set(job.id, job); started.push(job); return job; },
    get: (id) => jobs.get(id),
    onUpdate(cb) { ls.add(cb); return () => ls.delete(cb); },
    finish(id, extra = {}) { const j = jobs.get(id); Object.assign(j, { state: 'done', summary: 'all good' }, extra); [...ls].forEach((l) => l(j)); },
  };
}
const mkStore = (init) => { let v = init || null; return { get: () => v, set: (x) => { v = x; } }; };
const tick = () => new Promise((r) => setImmediate(r));
async function setup(opts = {}) {
  const { ha, st } = mkHa(opts);
  await ha.configure({ url: 'http://ha.local:8123', token: TOKEN }).catch(() => {});
  const runner = mkRunner();
  const scheduled = [];
  const remote = createHaRemote({ ha, runner, store: mkStore(), schedule: (fn) => { scheduled.push(fn); return () => scheduled.splice(0); } });
  return { ha, st, runner, remote, scheduled };
}

test('disabled by default: no scheduling and poll does nothing', async () => {
  const t = await setup({ value: 'hello' });
  t.remote.start();
  assert.strictEqual(t.scheduled.length, 0);
  const before = t.st.reqs.length;
  await t.remote.poll();
  assert.strictEqual(t.st.reqs.length, before);
  assert.strictEqual(t.runner.started.length, 0);
});

test('new value runs once, is cleared first, result notified', async () => {
  const t = await setup({ value: 'status please' });
  t.remote.setEnabled(true);
  assert.strictEqual(t.scheduled.length, 1);
  await t.remote.poll(); await tick();
  assert.strictEqual(t.runner.started.length, 1);
  assert.deepStrictEqual([t.runner.started[0].worker, t.runner.started[0].task], ['cortex-remote', 'status please']);
  assert.strictEqual(t.st.value, '');
  await t.remote.poll(); await tick(); // cleared => nothing new
  assert.strictEqual(t.runner.started.length, 1);
  t.runner.finish('j0'); await tick(); await tick();
  assert.deepStrictEqual(t.st.notes, ['all good']);
});

test('empty, unknown and unavailable values are ignored', async () => {
  const t = await setup();
  t.remote.setEnabled(true);
  for (const v of ['', 'unknown', 'unavailable']) { t.st.value = v; await t.remote.poll(); }
  assert.strictEqual(t.runner.started.length, 0);
});

test('bad entity id rejected, good one accepted', async () => {
  const t = await setup();
  for (const bad of ['sensor.x', 'input_text.', 'input_text.A', 'input_text.a/b', '', 5]) assert.throws(() => t.remote.setEntity(bad));
  assert.strictEqual(t.remote.setEntity('input_text.my_cmd').entity, 'input_text.my_cmd');
  assert.strictEqual(await t.ha.inputText('sensor.x'), null);
  assert.strictEqual(await t.ha.clearInputText('input_text.A'), false);
});

test('one at a time, queue max 3 then busy notice', async () => {
  const t = await setup();
  t.remote.setEnabled(true);
  for (let i = 0; i < 5; i++) { t.st.value = `cmd ${i}`; await t.remote.poll(); await tick(); }
  assert.strictEqual(t.runner.started.length, 1);
  assert.strictEqual(t.remote.queued(), 3);
  assert.ok(t.st.notes.some((m) => /busy/i.test(m)));
  t.runner.finish('j0'); await tick(); await tick();
  assert.strictEqual(t.runner.started.length, 2);
  assert.strictEqual(t.runner.started[1].task, 'cmd 1');
});

test('long command is cut to 255 chars', async () => {
  const t = await setup({ value: 'x'.repeat(400) });
  t.remote.setEnabled(true);
  await t.remote.poll(); await tick();
  assert.strictEqual(t.runner.started[0].task.length, 255);
});

test('usage: pushes only meters with data, numeric states, no token in body', async () => {
  const t = await setup();
  const u = createHaUsage({ ha: t.ha, getStatus: () => ({ state: 'idle', jobs: 0, run_goal: '' }), schedule: () => () => {} });
  u.feed({ source: 'claude-usage', data: { windows: [{ label: 'Claude · week', percentUsed: 42.26, resetsAt: '2026-11-05T00:00:00.000Z' }, { label: 'Claude · session (5-hour)', percentUsed: 7 }] } });
  u.feed({ source: 'freebuff-usage', data: { windows: [{ label: 'Freebuff · session hours', used: 2, limit: 5, unit: 'h' }] } });
  await u.push(true);
  const posts = t.st.reqs.filter(([url, o]) => o.method === 'POST' && url.includes('/api/states/')).map(([url, o]) => [url.split('/api/states/')[1], JSON.parse(o.body)]);
  const by = Object.fromEntries(posts);
  assert.deepStrictEqual(Object.keys(by).sort(), ['sensor.cortex_claude_5h', 'sensor.cortex_claude_weekly', 'sensor.cortex_freebuff_hours', 'sensor.cortex_status']);
  assert.strictEqual(by['sensor.cortex_claude_weekly'].state, '42.3');
  assert.strictEqual(by['sensor.cortex_claude_weekly'].attributes.unit_of_measurement, '%');
  assert.strictEqual(by['sensor.cortex_claude_weekly'].attributes.resets_at, '2026-11-05T00:00:00.000Z');
  assert.strictEqual(by['sensor.cortex_freebuff_hours'].state, '3');
  assert.strictEqual(by['sensor.cortex_freebuff_hours'].attributes.unit_of_measurement, 'h');
  assert.strictEqual(by['sensor.cortex_status'].state, 'idle');
  assert.ok(!JSON.stringify(posts).includes(TOKEN));
  const n = t.st.reqs.length;
  await u.push(false); // unchanged => nothing re-sent
  assert.strictEqual(t.st.reqs.length, n);
});

test('usage: nothing pushed when HA is not configured', async () => {
  const t = await setup({ configured: false });
  const u = createHaUsage({ ha: t.ha, getStatus: () => ({ state: 'idle', jobs: 0 }), schedule: () => () => {} });
  await u.push(true);
  assert.strictEqual(t.st.reqs.length, 0);
});

test('usage: Groq and Copilot sensors are pushed only when their windows exist', async () => {
  const t = await setup();
  const u = createHaUsage({ ha: t.ha, getStatus: () => ({ state: 'idle', jobs: 0, run_goal: '' }), schedule: () => () => {} });
  u.feed({ source: 'groq-usage', data: { windows: [{ label: 'Groq · tokens this minute', percentUsed: 88, resetsAt: '2026-11-02T12:00:08.000Z' }] } });
  u.feed({ source: 'copilot-usage', data: { windows: [{ label: 'Copilot · month', percentUsed: 40 }] } });
  await u.push(true);
  const posts = t.st.reqs.filter(([url, o]) => o.method === 'POST' && url.includes('/api/states/')).map(([url, o]) => [url.split('/api/states/')[1], JSON.parse(o.body)]);
  const by = Object.fromEntries(posts);
  assert.strictEqual(by['sensor.cortex_groq'].state, '88');
  assert.strictEqual(by['sensor.cortex_groq'].attributes.unit_of_measurement, '%');
  assert.strictEqual(by['sensor.cortex_copilot'].state, '40');
  assert.ok(!JSON.stringify(posts).includes(TOKEN));
});

test('job events fire once per finished job with no task or output in the payload', async () => {
  const calls = [];
  const listeners = new Set();
  const runner = { onUpdate(cb) { listeners.add(cb); return () => listeners.delete(cb); } };
  const events = createHaJobEvents({ ha: { call: async (method, rel, body) => { calls.push({ method, rel, body }); return { status: 200 }; } }, runner });
  events.start();
  const emit = (j) => { for (const cb of listeners) cb(j); };
  emit({ id: 'j1', worker: 'freebuff', state: 'running', mode: 'edit', startedAt: 100 });
  assert.strictEqual(calls.length, 0);
  emit({ id: 'j1', worker: 'freebuff', state: 'done', mode: 'edit', model: 'DeepSeek V4.1 Flash', startedAt: 100, endedAt: 300, task: 'SECRET task', scalar: 'SECRET output', changedFiles: ['a.js'] });
  await tick();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].method, 'POST');
  assert.strictEqual(calls[0].rel, 'events/cortex_job_finished');
  assert.strictEqual(calls[0].body.model, 'DeepSeek V4.1 Flash');
  assert.ok(!JSON.stringify(calls[0].body).includes('SECRET'));
  emit({ id: 'j1', worker: 'freebuff', state: 'done', mode: 'edit', startedAt: 100, endedAt: 300 });
  await tick();
  assert.strictEqual(calls.length, 1);
  events.stop();
});

test('probeWorkers checks copilot --version and Groq key presence without a network call', async () => {
  const { probeWorkers } = require('../job-adapters');
  const calls = [];
  const p = probeWorkers({
    execFile: (cmd, args, _opts, cb) => { calls.push([cmd, args]); cb(null, `${cmd} 1.0.0`); },
    resolve: (c) => c, hasGroqKey: () => true, launch: (cmd, args) => ({ command: cmd, args }),
  });
  await p.ready;
  assert.ok(calls.some(([cmd, args]) => cmd === 'copilot' && args[0] === '--version'));
  assert.strictEqual(p.isAvailable('groq'), true);
  assert.strictEqual(calls.some(([cmd]) => /groq/i.test(cmd)), false);
});

test('"decide D-29 1" answers a decision card and never starts a job', async () => {
  const { ha, st } = mkHa({ value: 'decide d-29 1' });
  await ha.configure({ url: 'http://ha.local:8123', token: TOKEN });
  const runner = mkRunner();
  const answered = [];
  const remote = createHaRemote({ ha, runner, store: mkStore({ enabled: true }), schedule: () => () => {},
    onDecide: async (id, opt) => { answered.push([id, opt]); if (id !== 'D-29') throw new Error('unknown decision'); return 'Commit locally'; } });
  await remote.poll(); await tick();
  assert.deepStrictEqual(answered, [['D-29', '1']]);
  assert.strictEqual(runner.started.length, 0);
  assert.deepStrictEqual(st.notes, ['D-29: Commit locally']);
  st.value = 'decide D-99 2';
  await remote.poll(); await tick();
  assert.strictEqual(runner.started.length, 0, 'an unknown id is ignored, not run as a command');
  assert.strictEqual(st.notes.length, 1);
});

test('notify sends HA notification data (tag, actions) when given', async () => {
  const { ha, st } = mkHa();
  await ha.configure({ url: 'http://ha.local:8123', token: TOKEN });
  await ha.notify('Cortex needs you (D-1)', 'Commit?', { tag: 'cortex-D-1', actions: [{ action: 'CORTEX_D-1_1', title: 'Yes' }] });
  const body = JSON.parse(st.reqs.find(([u]) => u.includes('/notify/'))[1].body);
  assert.deepStrictEqual(body.data.actions, [{ action: 'CORTEX_D-1_1', title: 'Yes' }]);
  assert.doesNotMatch(JSON.stringify(st.reqs.map(([u]) => u)), /SECRET/);
});

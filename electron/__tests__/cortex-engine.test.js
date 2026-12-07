'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { advisorSpec } = require('../workers');
const { createCortexEngine, WAKE_BUSY_MS, WAKE_BLOCKED_MS } = require('../cortex-engine');
const { registerIpc } = require('../ipc');
const recorded = require('./fixtures/cortex/freebuff-recorded-trace.json');
const silentWait = require('./fixtures/cortex/live-2026-11-04-silent-wait.json');
const live = require('./fixtures/cortex/live-2026-11-04-handshake.json');

const week = (p) => ({ source: 'claude-pane-usage', data: { windows: [{ label: 'Claude · session (5-hour)', percentUsed: 5 }, { label: 'Claude · week', percentUsed: p }] } });
const codex = (p) => ({ source: 'codex-usage', data: { windows: [{ label: 'Codex · month', percentUsed: p }] } });

function mk(saved = null, clock = { t: 1000 }) {
  const stored = { v: saved };
  const sent = []; const restarts = []; const notes = []; const writes = [];
  const e = createCortexEngine({
    store: { get: () => stored.v, set: (v) => { stored.v = v; } },
    restart: (x) => restarts.push(x), send: (c, p) => sent.push([c, p]), notify: (n) => notes.push(n), now: () => clock.t,
    setTimer: () => 0, clearTimer: () => {}, write: (t) => writes.push(t),
  });
  return { e, stored, sent, restarts, notes, writes, clock };
}

test('advisorSpec codex: mcp config in args, token only in env, no double-quoted prompt', () => {
  const a = advisorSpec({ engine: 'codex', mcp: { url: 'http://127.0.0.1:5/mcp', token: 'SECRET123' } });
  const args = a.launch.args.join(' ');
  assert.strictEqual(a.launch.command, 'codex');
  assert.ok(args.includes('mcp_servers.cortex.url="http://127.0.0.1:5/mcp"'));
  assert.ok(args.includes('bearer_token_env_var="CORTEX_MCP_TOKEN"'));
  assert.ok(args.includes('gpt-5.6-terra') && args.includes('workspace-write') && args.includes('on-request'));
  assert.ok(!args.includes('SECRET123'));
  assert.strictEqual(a.launch.env.CORTEX_MCP_TOKEN, 'SECRET123');
  const dev = a.launch.args.find((x) => x.startsWith('developer_instructions='));
  assert.ok(!JSON.parse(dev.slice('developer_instructions='.length)).includes('"'));
  assert.ok(advisorSpec({ engine: 'codex' }).launch.args.every((x) => !x.includes('mcp_servers')));
});

test('engine persisted and restored; unknown saved engine falls back to claude', () => {
  const t = mk();
  t.e.setEngine('claude-sonnet');
  assert.deepStrictEqual(t.stored.v, { engine: 'claude-sonnet', auto: false, wake: true, compact: true });
  assert.deepStrictEqual(t.restarts, ['claude-sonnet']);
  assert.throws(() => t.e.setEngine('gpt'));
  assert.strictEqual(mk(t.stored.v).e.info().engine, 'claude-sonnet');
  assert.strictEqual(mk({ engine: 'freebuff', auto: false }).e.info().engine, 'freebuff');
});

test('banner offers Sonnet at 85% of the week, Codex at 100% and on limit text', () => {
  const t = mk();
  t.e.onSnapshot(week(80));
  assert.strictEqual(t.e.info().suggest, null);
  t.e.onSnapshot(week(86));
  assert.strictEqual(t.e.info().suggest, 'claude-sonnet');
  assert.ok(t.sent.some(([c, p]) => c === 'cortex:engine' && p.suggest === 'claude-sonnet'));
  t.e.onSnapshot(codex(50));
  t.e.onSnapshot(week(100));
  assert.strictEqual(t.e.info().suggest, 'codex');
  t.e.dismiss();
  assert.strictEqual(t.e.info().suggest, null);
  t.e.setEngine('codex');
  assert.strictEqual(t.e.info().suggest, null);
  t.e.onSnapshot(week(10));
  assert.strictEqual(t.e.info().suggest, 'claude');
  t.e.setEngine('claude');
  assert.strictEqual(t.e.info().suggest, null);
  t.e.onPaneData('worker', 'You have hit your usage limit');
  assert.strictEqual(t.e.info().suggest, null);
  t.e.setEngine('claude-sonnet');
  t.e.onPaneData('cortex', 'Claude \x1b[1musage limit\x1b[0m reached');
  assert.strictEqual(t.e.info().suggest, 'codex');
});

test('auto switch only moves forward and needs the toggle plus a 60s idle pane', () => {
  const t = mk();
  t.e.onSnapshot(week(86));
  t.e.onSnapshot(codex(50));
  t.clock.t += 120000; t.e.onPaneData('cortex', 'x'); // toggle off: nothing even when output is old
  assert.strictEqual(t.restarts.length, 0);
  t.e.setAuto(true); // output just seen: not idle
  assert.strictEqual(t.restarts.length, 0);
  t.clock.t += 30000; t.e.onSnapshot(week(86));
  assert.strictEqual(t.restarts.length, 0);
  t.clock.t += 31000; t.e.onSnapshot(week(86));
  assert.deepStrictEqual(t.restarts, ['claude-sonnet']);
  assert.strictEqual(t.notes.length, 1);
  t.clock.t += 61000; t.e.onSnapshot(week(100));
  assert.deepStrictEqual(t.restarts, ['claude-sonnet', 'codex']);
  assert.strictEqual(t.notes.length, 2);
});

test('a finished job wakes Cortex with one line, but only when the pane has been quiet', () => {
  const t = mk();
  t.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  assert.strictEqual(t.writes.length, 0);
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.match(t.writes[0], /job ab12 \(freebuff\) done: built it/);
  assert.match(t.writes[0], /job_result/);
  t.e.setWake(false);
  assert.strictEqual(t.e.info().wake, false);
  t.e.onJob({ id: 'cd34', worker: 'codex', state: 'error', error: 'rate limited' });
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
});

// 26 Nov spec change: the gather window is 2 minutes (was 20 s).
test('while other jobs run, results under 2 min apart share one wake; a line from the user never waits', () => {
  const t = mk();
  const busy = [{ id: 'zz', state: 'running' }];
  t.e.onJobs(busy);
  t.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'one' });
  t.clock.t += 90000;
  t.e.onJobs(busy);
  assert.strictEqual(t.writes.length, 0, 'held: another job is still running');
  t.e.onJob({ id: 'cd34', worker: 'copilot', state: 'done', summary: 'two' });
  t.clock.t += 31000;
  t.e.onJobs(busy);
  assert.strictEqual(t.writes.length, 1);
  assert.match(t.writes[0], /job ab12 .*one \| job cd34 .*two/);

  const u = mk();
  u.e.onJobs(busy);
  u.e.queueLine('[decision] D-1 answered');
  u.clock.t += 11000;
  u.e.onJobs(busy);
  assert.strictEqual(u.writes.length, 1);
});

test('a recovered worker rides the same wake line as a finished job', () => {
  const t = mk();
  t.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  t.e.onWorkerAvailable('codex');
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.match(t.writes[0], /job ab12 \(freebuff\) done: built it/);
  assert.match(t.writes[0], /codex is available again/);
  assert.doesNotMatch(t.writes[0], /job codex/);
});

test('a worker coming back does not wake Cortex while jobs run; it rides the next result', () => {
  // 30 Nov: two wakes said only "zai is available again" while jobs were running, each re-reading about 140k tokens.
  const t = mk();
  const busy = [{ id: 'zz', state: 'running' }];
  t.e.onJobs(busy);
  t.e.onWorkerAvailable('zai');
  t.clock.t += 10 * 60 * 1000;
  t.e.onJobs(busy);
  assert.strictEqual(t.writes.length, 0, 'held while a job runs');
  t.e.onJob({ id: 'zz', worker: 'freebuff', state: 'done', summary: 'built it' });
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.match(t.writes[0], /job zz \(freebuff\) done: built it/);
  assert.match(t.writes[0], /zai is available again/);
});

test('an availability-only wake stays one short line', () => {
  const t = mk();
  t.e.onWorkerAvailable('codex');
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.match(t.writes[0], /codex is available again/);
  assert.doesNotMatch(t.writes[0], /job_result/);
});

test('a job wake types and submits separately; raw output never confirms it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stuck = `${recorded.promptAtRetry}\r\n${recorded.handshakeEcho}`;
  const tst = mk();
  tst.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  tst.clock.t += 11000;
  tst.e.onJobs([]);
  assert.strictEqual(tst.writes.length, 1);
  assert.match(tst.writes[0], /^\[cortex\].*job ab12/);
  assert.doesNotMatch(tst.writes[0], /\r/);

  t.mock.timers.tick(400);
  assert.deepStrictEqual(tst.writes.slice(1), ['\r']);
  tst.e.onPaneData('cortex', stuck);
  t.mock.timers.tick(5000);
  assert.deepStrictEqual(tst.writes.slice(2), [], 'raw output is not rendered evidence');
  assert.strictEqual(tst.e.info().wakeQueued, 1, 'an unconfirmed wake is never dropped');
  assert.strictEqual(tst.e.info().wakeState, 'submitting');
  tst.e.stop();
});

test('2.7.0 replay: a busy repaint 42ms after typing cannot cancel the pending Enter', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = require('./fixtures/cortex/wake-early-confirm-2026-11-06.json');
  const at = (iso) => Date.parse(iso);
  let clock = at('2026-11-06T07:50:05.000Z');
  const writes = []; const wake = [];
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: () => {}, send: () => {}, notify: () => {}, write: (v) => writes.push(v),
    onWake: (v) => wake.push(v), now: () => clock, setTimer: () => 0, clearTimer: () => {},
  });
  e.onScreenData('cortex', { idle: true, empty: true, busy: false, composer: '', composerStart: -1, lines: [], text: '' });
  e.onJob({ ...fixture.jobs[0], state: 'done' });
  assert.strictEqual(writes.length, 1, 'the wake text reaches the composer');

  // The real 2.7.0 trace: a busy repaint 42 ms after typing. The old code read
  // this as delivery and cancelled the submitter before Enter.
  t.mock.timers.tick(42);
  clock = at('2026-11-06T07:50:05.976Z');
  e.onScreenData('cortex', { busy: true, idle: false, empty: false, composer: fixture.events[3].composer, composerStart: 56, lines: [], text: '' });
  assert.ok(!wake.some((w) => w.state === 'delivered'), 'busy while typing is not delivery');
  assert.strictEqual(writes.length, 1, 'the pending Enter is not cancelled');

  t.mock.timers.tick(358); // 42 ms already elapsed, Enter is due at 400 ms
  assert.deepStrictEqual(writes.slice(1), ['\r'], 'the separate Enter still runs');
  assert.ok(!wake.some((w) => w.state === 'delivered'), 'Enter alone is not delivery');

  clock = at('2026-11-06T07:50:06.376Z');
  e.onScreenData('cortex', { busy: true, idle: false, empty: false, composer: '', composerStart: -1, lines: [], text: '' });
  assert.ok(wake.some((w) => w.state === 'delivered' && w.jobs.includes('72e57433')), 'the visibly started turn is delivery');
  assert.strictEqual(e.info().wakeState, 'idle');
  e.stop();
});

test('an unconfirmed unchanged draft stalls visibly and Re-send retries the same submitter', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = []; const wake = [];
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: () => {}, send: () => {}, notify: () => {}, write: (v) => writes.push(v),
    onWake: (v) => wake.push(v), now: () => 1000, setTimer: () => 0, clearTimer: () => {},
  });
  e.onScreenData('cortex', { idle: true, empty: true, busy: false, composer: '', composerStart: -1, lines: [], text: '' });
  e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes.slice(1), ['\r']);

  // Enter did nothing: the exact draft is still rendered, with no accepted turn.
  e.onScreenData('cortex', {
    idle: false, empty: false, busy: false, lines: [], text: '', composerStart: 56,
    composer: `${writes[0]}\n  Add to the current task (/ for commands)`,
  });
  t.mock.timers.tick(5000); // helper becomes uncertain
  t.mock.timers.tick(4600); // engine's 10s wake confirmation expires
  assert.strictEqual(e.info().wakeState, 'stalled');
  assert.strictEqual(e.info().wakeStalled, true);
  assert.strictEqual(writes.length, 2, 'nothing was retyped');

  e.resendWake();
  assert.deepStrictEqual(writes.slice(2), ['\r'], 'Re-send enters through the same submitter');
  assert.strictEqual(e.info().wakeStalled, false);
  e.onScreenData('cortex', { idle: false, empty: false, busy: true, composer: '', composerStart: -1, lines: [], text: '' });
  assert.ok(wake.some((w) => w.state === 'delivered' && w.jobs.includes('ab12')));
  e.stop();
});

test('the live silent shell wait never interrupts; the report is queued and delivered only at an idle composer', (timer) => {
  timer.mock.timers.enable({ apis: ['setTimeout'] });
  const notes = []; const writes = []; const wake = [];
  const t = mk();
  t.e.stop();
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: () => {}, send: () => {}, notify: (n) => notes.push(n), write: (v) => writes.push(v),
    onWake: (v) => wake.push(v), now: () => t.clock.t, setTimer: () => 0, clearTimer: () => {},
  });
  e.onJob({ id: 'c60ac5b5', worker: 'antigravity', state: 'error', error: 'antigravity returned an empty response' });
  e.onScreenData('cortex', silentWait.screen);
  t.clock.t += WAKE_BUSY_MS;
  e.onJobs([]);
  assert.deepStrictEqual(writes, [], 'silent output is not an idle input box');
  assert.deepStrictEqual(notes, []);
  assert.strictEqual(e.info().wakeQueued, 1);
  assert.strictEqual(e.info().wakeNeedsInterrupt, true, 'the 30 minute banner is offered, not taken');

  e.onScreenData('cortex', live.idleScreen);
  assert.strictEqual(writes.length, 1, 'the queued report is typed once the composer is idle');
  assert.match(writes[0], /^\[cortex\].*job c60ac5b5/);
  assert.ok(wake.some((w) => w.state === 'queued'));
  assert.ok(!wake.some((w) => w.state === 'delivered'), 'typed is not delivered');
  timer.mock.timers.tick(400);
  assert.deepStrictEqual(writes.slice(1), ['\r']);
  e.onScreenData('cortex', { ...live.idleScreen, idle: false, empty: false, busy: true, composer: '', composerStart: -1 });
  assert.ok(wake.some((w) => w.state === 'delivered' && w.jobs.includes('c60ac5b5') && w.queuedAt && w.at));
  e.stop();
});

test('a user-requested interrupt is the only interrupt and is logged', () => {
  const writes = []; const wake = [];
  const t = mk();
  t.e.stop();
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: () => {}, send: () => {}, notify: () => {}, write: (v) => writes.push(v),
    onWake: (v) => wake.push(v), now: () => t.clock.t, setTimer: () => 0, clearTimer: () => {},
  });
  e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  e.onScreenData('cortex', silentWait.screen);
  t.clock.t += WAKE_BUSY_MS;
  e.onJobs([]);
  assert.deepStrictEqual(writes, []);
  e.interruptWake();
  assert.deepStrictEqual(writes, ['\x03']);
  assert.ok(wake.some((w) => w.state === 'interrupted' && w.jobs.includes('ab12')));
  e.stop();
});

test('resting is true only while jobs run and the pane is quiet', () => {
  const t = mk();
  t.e.onJobs([{ state: 'running' }]);
  assert.strictEqual(t.e.info().resting, false);
  t.clock.t += 31000;
  t.e.onJobs([{ state: 'running' }]);
  assert.strictEqual(t.e.info().resting, true);
  assert.strictEqual(t.e.info().jobs, 1);
  t.e.onJobs([{ state: 'done' }]);
  assert.strictEqual(t.e.info().resting, false);
});

test('idle wake counters broadcast at most once per second while transitions stay immediate', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.timers.setTime(1000);
  let clock = 1000;
  const sent = [];
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'claude', auto: false, wake: true }), set: () => {} },
    restart: () => {}, notify: () => {}, write: () => {}, now: () => clock,
    send: (channel, payload) => { if (channel === 'cortex:engine') sent.push({ at: clock, ...payload }); },
    setTimer: () => 0, clearTimer: () => {},
  });
  e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  const busy = { idle: false, empty: false, busy: true, composer: '', text: 'working', lines: ['working'] };
  for (let i = 0; i < 10; i++) {
    clock += 270;
    t.mock.timers.tick(270);
    e.onScreenData('cortex', busy);
  }
  assert.ok(sent.length <= 4, `expected at most 4 idle frames, got ${sent.length}`);
  assert.ok(sent.slice(1).every((x, i) => x.at - sent[i].at >= 900), `time-only frames are about one second apart: ${JSON.stringify(sent)}`);

  const runningAt = clock;
  e.onJobs([{ state: 'running' }]);
  assert.strictEqual(sent.at(-1).at, runningAt, 'a job transition publishes immediately');
  assert.strictEqual(sent.at(-1).jobs, 1);
  e.stop();
});

test('Freebuff startup becomes ready on confirmation, then retries once and errors within 120s of submitted handshakes', () => {
  const timers = [];
  const t = mk({ engine: 'freebuff', auto: false }, { t: 1000 });
  // mk does not expose the startup timer; create a focused engine with a captured timeout.
  const notes = []; const restarts = [];
  const { createCortexEngine } = require('../cortex-engine');
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: (x) => restarts.push(x), send: () => {}, notify: (n) => notes.push(n), now: () => 1000,
    setTimer: () => 0, clearTimer: () => {}, write: () => {},
    setTimeout: (fn) => { timers.push(fn); return 1; }, clearTimeout: () => {},
  });
  e.beginStartup();
  assert.strictEqual(e.info().startup, 'starting');
  assert.strictEqual(timers.length, 0);
  e.handshakeSubmitted();
  assert.strictEqual(timers.length, 1);
  timers.shift()();
  assert.strictEqual(e.info().startup, 'retrying');
  assert.deepStrictEqual(restarts, ['freebuff']);
  assert.strictEqual(timers.length, 0);
  e.handshakeSubmitted();
  timers.shift()();
  assert.strictEqual(e.info().startup, 'error');
  assert.deepStrictEqual(restarts, ['freebuff']);

  const t2 = mk({ engine: 'freebuff', auto: false }, { t: 1000 });
  t2.e.beginStartup();
  t2.e.handshakeSubmitted();
  t2.e.onScreenData('cortex', { lines: ['Cortex ready'], text: '', idle: false });
  assert.strictEqual(t2.e.info().startup, 'ready');
});

test('ipc cortex:setEngine and cortex:setWake reject untrusted senders and bad values', async () => {
  const handlers = {};
  const t = mk();
  registerIpc({ ipcMain: { handle: (c, f) => { handlers[c] = f; } }, session: { current: () => null }, projects: {}, workers: [], ptyManager: { onData() {}, onState() {} }, send() {}, cortexEngine: t.e, isTrustedSender: (e) => e.trusted !== false });
  assert.strictEqual(await handlers['cortex:setEngine']({ trusted: false }, 'codex'), null);
  assert.strictEqual(t.e.info().engine, 'claude');
  assert.ok((await handlers['cortex:setEngine']({}, 'evil')).error);
  assert.ok((await handlers['cortex:setEngine']({}, 'gpt')).error);
  assert.strictEqual((await handlers['cortex:setEngine']({}, 'claude-sonnet')).engine, 'claude-sonnet');
  assert.strictEqual((await handlers['cortex:setWake']({}, false)).wake, false);
  assert.ok((await handlers['cortex:setWake']({}, 'yes')).error);
});

test('2.5.2 replay: two results queued through a busy turn produce one confirmed review turn', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = require('./fixtures/cortex/wake-loss-2026-11-04.json');
  const at = (iso) => Date.parse(iso);
  let clock = at('2026-11-04T08:46:00.000Z');
  const writes = []; const wake = [];
  const e = createCortexEngine({
    store: { get: () => ({ engine: 'freebuff', auto: false, wake: true }), set: () => {} },
    restart: () => {}, send: () => {}, notify: () => {}, write: (v) => writes.push(v),
    onWake: (v) => wake.push(v), now: () => clock, setTimer: () => 0, clearTimer: () => {},
  });
  const busy = { idle: false, empty: false, busy: true, composer: '', text: 'working...', lines: ['working...'] };
  const idle = { idle: true, empty: true, busy: false, composer: '', text: 'Enter a coding task', lines: [] };
  const c339 = fixture.jobs.find((j) => j.id === 'c339b6e7');
  const cop = fixture.jobs.find((j) => j.id === '4ceda048');

  e.onJob({ ...c339, state: 'done' });
  e.onScreenData('cortex', busy);
  clock = at('2026-11-04T08:46:37.970Z');
  e.onScreenData('cortex', busy); // the 2.5.2 code typed into this busy pane
  assert.deepStrictEqual(writes, [], 'a busy pane never receives a wake');
  assert.strictEqual(e.info().wakeQueued, 1);
  assert.strictEqual(e.info().wakeState, 'waiting');

  clock = at('2026-11-04T08:49:39.161Z');
  e.onJob({ ...cop, state: 'done' });
  e.onScreenData('cortex', busy);
  assert.deepStrictEqual(writes, []);
  assert.strictEqual(e.info().wakeQueued, 2);

  // 08:50:41: the box finally empties; both results travel in one message
  clock = at('2026-11-04T08:50:41.627Z');
  e.onScreenData('cortex', idle);
  assert.strictEqual(writes.length, 1);
  assert.match(writes[0], /c339b6e7/);
  assert.match(writes[0], /4ceda048/);
  assert.strictEqual((writes[0].match(/\[cortex\]/g) || []).length, 1, 'one batched wake message');
  assert.ok(!wake.some((w) => w.state === 'delivered'), 'typed text is not delivery');
  t.mock.timers.tick(400);
  assert.deepStrictEqual(writes.slice(1), ['\r']);

  // Enter swallowed: the composer still holds our text and no turn is busy
  clock = at('2026-11-04T08:50:42.027Z');
  e.onScreenData('cortex', { idle: false, empty: false, busy: false, composer: writes[0], text: writes[0], lines: [writes[0]] });
  t.mock.timers.tick(10000);
  assert.ok(!wake.some((w) => w.state === 'delivered'));
  assert.strictEqual(e.info().wakeQueued, 2);

  // the next idle box gets exactly one resubmit
  clock = at('2026-11-04T08:50:52.027Z');
  e.onScreenData('cortex', idle);
  assert.strictEqual(writes.filter((w) => w.startsWith('[cortex]')).length, 2, 'exactly one resubmit');
  t.mock.timers.tick(400);

  // the turn visibly starts: now, and only now, is the batch delivered
  clock = at('2026-11-04T08:50:53.027Z');
  e.onScreenData('cortex', busy);
  const delivered = wake.filter((w) => w.state === 'delivered');
  assert.strictEqual(delivered.length, 1);
  assert.deepStrictEqual(delivered[0].jobs.slice().sort(), ['4ceda048', 'c339b6e7']);
  assert.strictEqual(e.info().wakeQueued, 0);
  assert.strictEqual(e.info().wakeState, 'idle');
  e.stop();
});

test('a repeated finished-job update never duplicates the pending wake id', () => {
  const t = mk();
  const job = { id: '4c7a94ca', worker: 'freebuff', state: 'done', summary: 'read README.md' };
  t.e.onJob(job);
  t.e.onJob(job); // the runner emits the same finished job again on markRead
  assert.deepStrictEqual(t.e.info().wakePendingJobIds, ['4c7a94ca']);
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.strictEqual((t.writes[0].match(/4c7a94ca/g) || []).length, 1, 'one job id per wake line');
  t.e.stop();
});

test('reading a result removes it from the pending wake set immediately', () => {
  const t = mk();
  const job = { id: '4c7a94ca', worker: 'freebuff', state: 'done', summary: 'read README.md', result: 'ok' };
  t.e.onJob(job);
  assert.strictEqual(t.e.info().wakeQueued, 1);
  t.e.onJob({ ...job, resultReadAt: 2000 }); // markRead re-emits the same job
  const info = t.e.info();
  assert.deepStrictEqual(info.wakePendingJobIds, []);
  assert.strictEqual(info.wakeQueued, 0);
  assert.strictEqual(info.wakeState, 'idle');
  assert.deepStrictEqual(info.wakeReviewedJobIds, ['4c7a94ca']);
  assert.deepStrictEqual(info.wakeDeliveredJobIds, []);
  t.e.stop();
});

test('hydration never recreates a wake for a read or restored result', () => {
  const t = mk();
  t.e.hydrateJobs([
    { id: 'old1', worker: 'freebuff', state: 'done', resultReadAt: 1, result: 'ok' },
    { id: 'old2', worker: 'codex', state: 'done', result: 'never read' },
  ]);
  t.e.onJob({ id: 'old1', worker: 'freebuff', state: 'done', result: 'ok', resultReadAt: 1 });
  const info = t.e.info();
  assert.deepStrictEqual(info.wakePendingJobIds, []);
  assert.strictEqual(info.wakeQueued, 0);
  assert.deepStrictEqual(info.wakeReviewedJobIds, ['old1']);
  assert.ok(info.wakeDeliveredJobIds.includes('old2'), 'restored unread history is not re-announced');
  t.e.stop();
});

test('three finished jobs batch into one wake with exactly three unique ids', () => {
  const t = mk();
  for (const id of ['a1', 'b2', 'c3']) t.e.onJob({ id, worker: 'freebuff', state: 'done', summary: 'finished cleanly' });
  assert.deepStrictEqual(t.e.info().wakePendingJobIds, ['a1', 'b2', 'c3']);
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  for (const id of ['a1', 'b2', 'c3']) assert.strictEqual((t.writes[0].match(new RegExp(id, 'g')) || []).length, 1);
  assert.strictEqual(new Set(t.e.info().wakePendingJobIds).size, 3);
  t.e.stop();
});

test('4c7a94ca trace shape ends with wakeState idle and wakeQueued 0 after job_result', (timer) => {
  timer.mock.timers.enable({ apis: ['setTimeout'] });
  const t = mk();
  const idle = { idle: true, empty: true, busy: false, composer: 'Enter a coding task', lines: [], text: '' };
  const busy = { idle: false, empty: false, busy: true, composer: '', lines: ['working...'], text: 'working...' };
  const job = { id: '4c7a94ca', worker: 'freebuff', state: 'done', summary: 'read README.md', result: 'README text' };
  t.e.onScreenData('cortex', idle);
  t.e.onJob(job);
  assert.strictEqual(t.writes.length, 1, 'the wake is typed at the idle composer');
  t.e.onJob(job); // a duplicate emit while the wake is still queued
  assert.deepStrictEqual(t.e.info().wakePendingJobIds, ['4c7a94ca']);
  timer.mock.timers.tick(400);
  t.e.onScreenData('cortex', busy); // the turn visibly starts: delivered
  assert.deepStrictEqual(t.e.info().wakePendingJobIds, []);
  assert.deepStrictEqual(t.e.info().wakeDeliveredJobIds, ['4c7a94ca']);
  t.e.onJob({ ...job, resultReadAt: 123456789 }); // job_result read during the turn
  const info = t.e.info();
  assert.strictEqual(info.wakeState, 'idle');
  assert.strictEqual(info.wakeQueued, 0);
  assert.deepStrictEqual(info.wakePendingJobIds, []);
  assert.deepStrictEqual(info.wakeDeliveredJobIds, []);
  assert.deepStrictEqual(info.wakeReviewedJobIds, ['4c7a94ca']);
  t.e.stop();
});

test('the wake line says blocked when the worker reported blocked, not done', () => {
  const t = mk();
  t.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'could not run', report: { status: 'blocked' } });
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.match(t.writes[0], /job ab12 \(freebuff\) blocked: could not run/);
});

test('queueLine delivers a note through the wake path, and refuses when wake is off', () => {
  const t = mk();
  assert.strictEqual(t.e.queueLine('[autopilot] next step'), true);
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.match(t.writes[0], /\[cortex\] \[autopilot\] next step/);
  assert.ok(!/job_result/.test(t.writes[0]), 'a note is not a job result');
  const off = mk({ engine: 'claude', auto: true, wake: false });
  assert.strictEqual(off.e.queueLine('x'), false);
});

test('a chat message from the user is typed as the user wrote it, on one line, even with wake off', () => {
  const t = mk({ engine: 'claude', auto: true, wake: false });
  // 3.1.6: a user line now returns its id for the chat's delivery states (was true).
  assert.match(t.e.queueLine('fix the build\nthen run tests', { user: true }).id, /^line:/);
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.strictEqual(t.writes.length, 1);
  assert.strictEqual(t.writes[0], 'fix the build then run tests');
  assert.strictEqual(t.e.queueLine('[autopilot] x'), false, 'app notes still need wake');
});

test('a wake held back by text in an idle composer is reported once', () => {
  const t = mk({ engine: 'claude', auto: true, wake: true });
  t.e.onScreenData('cortex', { idle: false, busy: false, empty: false, composer: '> draft', text: '> draft', lines: [] });
  t.e.queueLine('[autopilot] next');
  assert.strictEqual(t.e.info().wakeBlocked, false);
  t.clock.t += WAKE_BLOCKED_MS;
  t.e.setContextTokens(5);
  t.e.setContextTokens(6);
  assert.strictEqual(t.e.info().wakeBlocked, true);
  assert.strictEqual(t.notes.filter((n) => /composer/.test(n.message)).length, 1);
  assert.strictEqual(t.writes.length, 0, 'nothing is typed over the draft');
});

function mkAuto({ available = () => true, restart = null } = {}) {
  const clock = { t: Date.UTC(2026, 10, 8, 23, 50) };
  const stored = { v: { engine: 'claude', auto: true, wake: true } };
  const restarts = []; const notes = [];
  const e = createCortexEngine({
    store: { get: () => stored.v, set: (v) => { stored.v = v; } },
    restart: restart || ((x) => restarts.push(x)), send: () => {}, notify: (n) => notes.push(n), now: () => clock.t,
    setTimer: () => 0, clearTimer: () => {}, isAvailable: available,
  });
  return { e, stored, restarts, notes, clock };
}
const at = (s, t) => ({ ...s, at: t });

test('a hard limit on Opus skips Sonnet, and never picks an engine that cannot start', () => {
  const t = mkAuto({ available: (e) => e !== 'codex' });
  t.e.onSnapshot(at(week(53), t.clock.t));
  t.e.onSnapshot(at(codex(10), t.clock.t));
  t.e.onSnapshot(at({ source: 'copilot-usage', data: { windows: [{ label: 'Copilot · month', percentUsed: 5 }] } }, t.clock.t));
  t.clock.t += 120000;
  t.e.onPaneData('cortex', "You've hit your session limit · limit reached");
  t.clock.t += 120000;
  t.e.tick?.();
  assert.strictEqual(t.e.info().suggest, 'copilot');
});

test('a stale reading never authorizes a switch (the 4-day-old Codex reading of 2026-11-08)', () => {
  const t = mkAuto();
  t.e.onSnapshot(at(week(53), t.clock.t));
  t.e.onSnapshot(at(codex(99), t.clock.t - 4 * 24 * 60 * 60 * 1000));
  t.e.onPaneData('cortex', 'usage limit reached');
  assert.notStrictEqual(t.e.info().suggest, 'codex');
});

test('a restart that throws goes back to the engine that ran and says why', () => {
  const restarts = [];
  const t = mkAuto({ restart: (x) => { restarts.push(x); if (x === 'codex') throw new Error('could not start Cortex'); } });
  assert.throws(() => t.e.setEngine('codex'), /could not start on .*staying on/);
  assert.strictEqual(t.e.info().engine, 'claude');
  assert.strictEqual(t.stored.v.engine, 'claude');
  assert.deepStrictEqual(restarts, ['codex', 'claude']);
});

test('the CLI update notice in the Cortex pane is reported once', () => {
  const t = mk();
  t.e.onPaneData('cortex', '\x1b[33mUpdate available! Run: winget upgrade Anthropic.ClaudeCode\x1b[0m  \n');
  assert.strictEqual(t.e.info().cliUpdate, 'winget upgrade Anthropic.ClaudeCode');
});

// 30 Nov spec change (3.1.5: now 125k): past 160k a running job no longer delays /compact. Cortex started jobs every few
// minutes on 30 Nov, so the wait never ended and the context reached 233k.
test('a large idle context is compacted once, waits for jobs only below 160k, and the toggle turns it off', () => {
  const t = mk({ engine: 'claude', auto: false, wake: true });
  t.clock.t += 120000;
  t.e.setContextTokens(95000); // 3.1.5 token trim: COMPACT_AT 135k -> 100k
  assert.deepStrictEqual(t.writes, [], 'under 100k nothing happens');
  t.e.onJobs([{ id: 'j1', worker: 'freebuff', state: 'running', startedAt: t.clock.t }]);
  t.e.setContextTokens(110000); // 3.1.5 token trim: COMPACT_FORCE_AT 160k -> 125k
  assert.deepStrictEqual(t.writes, [], 'a fresh running job still waits below 125k');
  t.e.setContextTokens(205000);
  assert.deepStrictEqual(t.writes, ['/compact'], 'past 125k it compacts while the job runs');
  t.e.onJobs([]);
  t.clock.t += 120000;
  t.e.setContextTokens(210000);
  assert.deepStrictEqual(t.writes, ['/compact'], 'not again within 15 minutes');
  t.e.setContextTokens(220000);
  assert.deepStrictEqual(t.writes, ['/compact'], 'not again within 15 minutes');
  const off = mk({ engine: 'claude', auto: false, wake: true, compact: false });
  off.clock.t += 120000;
  off.e.setContextTokens(250000);
  assert.deepStrictEqual(off.writes, []);
});

test('a /compact that changed nothing (Claude at its limit) is not resent until the reading changes', () => {
  const t = mk({ engine: 'claude', auto: false, wake: true });
  t.clock.t += 120000;
  t.e.setContextTokens(151000);
  assert.deepStrictEqual(t.writes, ['/compact']);
  for (let i = 0; i < 12; i++) { t.clock.t += 16 * 60000; t.e.setContextTokens(151000); }
  assert.deepStrictEqual(t.writes, ['/compact'], 'the same 151k reading never re-sends it');
  t.e.setContextTokens(158000);
  assert.deepStrictEqual(t.writes, ['/compact', '/compact'], 'a new reading after the gap does');
});

const copilotUse = (p) => ({ source: 'copilot-usage', data: { windows: [{ label: 'Copilot · month', percentUsed: p }] } });
const claudeUse = (session, wk) => ({ source: 'claude-pane-usage', data: { windows: [{ label: 'Claude · session (5-hour)', percentUsed: session }, { label: 'Claude · week', percentUsed: wk }] } });

test('a hard Opus limit moves Cortex to Copilot, and it comes back once the 5-hour window resets', () => {
  const t = mkAuto();
  t.e.onSnapshot(at(claudeUse(97, 53), t.clock.t));
  t.e.onSnapshot(at(copilotUse(10), t.clock.t));
  t.clock.t += 120000;
  t.e.onPaneData('cortex', "You've hit your session limit · limit reached");
  t.clock.t += 120000;
  t.e.onSnapshot(at(copilotUse(10), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'copilot');
  t.clock.t += 120000;
  t.e.onSnapshot(at(claudeUse(60, 55), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'copilot', 'not back while the window is still over half used');
  t.clock.t += 120000;
  t.e.onSnapshot(at(claudeUse(4, 55), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'claude');
  assert.strictEqual(t.e.info().lastSwitch.why, 'Claude window reset');
  assert.ok(t.notes.some((n) => /back on Opus 5.5/.test(n.message)));
});

test('Cortex on Copilot moves on to Freebuff at 85% of the month, never to Codex first', () => {
  const t = mkAuto();
  t.e.setEngine('copilot');
  t.e.onSnapshot(at({ source: 'freebuff-usage', data: { windows: [{ label: 'Freebuff', used: 20, limit: 265 }] } }, t.clock.t));
  t.e.onSnapshot(at(codex(5), t.clock.t));
  t.clock.t += 120000;
  t.e.onSnapshot(at(copilotUse(84), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'copilot');
  t.e.onSnapshot(at(copilotUse(86), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'freebuff');
  assert.strictEqual(t.e.info().lastSwitch.why, 'Copilot credits');
});

test('only Claude hard-limit text counts; the warning and the app\'s own lines do not', () => {
  const { limitHit } = require('../cortex-engine');
  for (const t of ["You've hit your session limit · resets 3pm", '5-hour limit reached ∙ resets 3pm', 'Claude usage limit reached. Your limit will reset at 5pm', "You've reached your usage limit", "line one\r\nYou've hit your limit"]) assert.ok(limitHit(t), t);
  for (const t of ['Approaching usage limit · resets at 3pm', '[autopilot] Time limit reached and the run has ended.', '> [cortex] job x done: weekly limit reached', 'the run time is up']) assert.ok(!limitHit(t), t);
});

test('a wake with results lists the free seats when a seats line is given', () => {
  const clock = { t: 1000 }; const writes = [];
  const e = createCortexEngine({ store: { get: () => null, set() {} }, restart() {}, send() {}, notify() {}, now: () => clock.t,
    setTimer: () => 0, clearTimer: () => {}, write: (x) => writes.push(x), seatsLine: () => 'Free seats: freebuff 2 of 3.' });
  e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  clock.t += 11000;
  e.onJobs([]);
  // 3.1.5 token trim: the suffix now says when job_result is worth calling
  assert.match(writes[0], /job_result only to review the work or when a job failed, then continue. Free seats: freebuff 2 of 3./);
});

test('a 5-hour limit hit is forgotten once the window resets; a hit at a low reading (weekly or Opus) stays', () => {
  const usage = (session, wk = 46) => ({ source: 'claude-pane-usage', data: { windows: [{ label: 'Claude · session (5-hour)', percentUsed: session }, { label: 'Claude · week', percentUsed: wk }] } });
  const copilot = { source: 'copilot-usage', data: { windows: [{ label: 'Copilot · month', percentUsed: 16 }] } };
  const mkOff = () => { const t = mkAuto(); t.stored.v = { engine: 'claude', auto: false, wake: true }; t.e.setAuto(false); return t; };
  const t = mkOff();
  t.e.onSnapshot(at(usage(100), t.clock.t)); t.e.onSnapshot(at(copilot, t.clock.t));
  t.e.onPaneData('cortex', "You've hit your session limit · limit reached");
  assert.strictEqual(t.e.info().suggest, 'copilot');
  t.clock.t += 4 * 3600000;
  t.e.onSnapshot(at(usage(14), t.clock.t)); t.e.onSnapshot(at(copilot, t.clock.t));
  assert.strictEqual(t.e.info().suggest, null, 'window reset: stay on Claude');
  const w = mkOff();
  w.e.onSnapshot(at(usage(20), w.clock.t)); w.e.onSnapshot(at(copilot, w.clock.t));
  w.e.onPaneData('cortex', 'Opus limit reached');
  w.e.onSnapshot(at(usage(22), w.clock.t)); w.e.onSnapshot(at(copilot, w.clock.t));
  assert.strictEqual(w.e.info().suggest, 'copilot', 'not a 5-hour hit: keeps suggesting');
});

test('a long job summary in the wake line is cut on a word and marked', () => {
  const t = mk();
  const long = `Run the packaging command from the repo root. ${'The task can take a long time to finish building. '.repeat(6)}`;
  t.e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: long });
  t.clock.t += 11000;
  t.e.onJobs([]);
  const m = /done: (.*?) \(cut\)\. Call job_result/.exec(t.writes[0]);
  assert.ok(m, t.writes[0]);
  assert.ok(m[1].length <= 180);
  assert.ok(long.startsWith(`${m[1]} `), 'ends on a whole word');
});

test('compaction is due at 150k, or after 30 wakes once the context passes 70k', () => {
  const { compactDue } = require('../cortex-engine');
  assert.strictEqual(compactDue(150000, 0), true);
  assert.strictEqual(compactDue(90000, 29), false); // 3.1.5 token trim: 120k is now over COMPACT_AT, use 90k
  assert.strictEqual(compactDue(90000, 30), true); // 3.1.5 token trim: 120k is now over COMPACT_AT, use 90k
  assert.strictEqual(compactDue(60000, 50), false, 'a small context is never compacted for wake count');
  assert.strictEqual(compactDue(null, 99), false);
});

test('compaction is due at 100k, forced at 125k, and after 30 wakes from 70k', () => {
  const { compactDue, COMPACT_FORCE_AT } = require('../cortex-engine');
  assert.strictEqual(compactDue(100000, 0), true);
  assert.strictEqual(compactDue(99999, 0), false);
  assert.strictEqual(compactDue(70000, 30), true);
  assert.strictEqual(compactDue(69999, 30), false);
  assert.strictEqual(COMPACT_FORCE_AT, 125000);
});

test('a large context compacts while only long jobs run (all started 10+ minutes ago)', () => {
  const t = mk({ engine: 'claude', auto: false, wake: true });
  t.clock.t += 120000;
  t.e.onJobs([{ id: 'j1', worker: 'freebuff', state: 'running', startedAt: t.clock.t }]);
  t.e.setContextTokens(110000); // 3.1.5 token trim: 160k is now past COMPACT_FORCE_AT (125k)
  assert.deepStrictEqual(t.writes, [], 'a job that just started blocks it');
  t.clock.t += 11 * 60 * 1000;
  t.e.onJobs([{ id: 'j1', worker: 'freebuff', state: 'running', startedAt: t.clock.t - 11 * 60 * 1000 }]);
  t.e.setContextTokens(111000); // 3.1.5 token trim: below COMPACT_FORCE_AT
  assert.deepStrictEqual(t.writes, ['/compact']);
});

test('the wake confirm window starts when the message is typed, not while summaries are made', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = { t: 1000 }; const writes = [];
  const e = createCortexEngine({
    store: { get: () => null, set: () => {} }, restart: () => {}, send: () => {}, notify: () => {}, now: () => clock.t,
    setTimer: () => 0, clearTimer: () => {}, write: (x) => writes.push(x),
    summarize: (j) => new Promise((r) => setTimeout(() => r(`summary of ${j.id}`), 6000)), // 27 Nov: seven summaries took 6 s
  });
  e.onJob({ id: 'ab12', worker: 'freebuff', state: 'done', summary: 'built it' });
  clock.t += 11000;
  e.onJobs([]);
  assert.strictEqual(writes.length, 0, 'still summarizing');
  t.mock.timers.tick(6000);
  await new Promise((r) => setImmediate(r));
  assert.match(writes[0] || '', /job ab12 .*summary of ab12/);
  t.mock.timers.tick(9000); // 15 s after submit, 9 s after typing
  assert.strictEqual(e.info().wakeState, 'submitting', 'the 10 s window counts from typing');
  t.mock.timers.tick(1500);
  assert.notStrictEqual(e.info().wakeState, 'submitting', 'unconfirmed once 10 s pass after typing');
  e.stop();
});

test('wake line names changed files, the first blocker and out-of-scope files', () => {
  const { wakeDetails } = require('../cortex-engine');
  assert.strictEqual(wakeDetails({}), '');
  const t = mk();
  t.e.onJob({
    id: 'ab12', worker: 'freebuff', state: 'done', summary: 'ported it',
    changedFiles: ['a.rs', 'b.rs', 'c.rs', 'd.rs', 'e.rs'],
    report: { status: 'partial', blockers: [`cargo test needs the GPU runner ${'x '.repeat(80)}`] },
    outOfScope: ['shared/x.json'],
  });
  t.clock.t += 11000;
  t.e.onJobs([]);
  const w = t.writes[0];
  assert.match(w, /job ab12 \(freebuff\) partial: ported it · files: a\.rs, b\.rs, c\.rs \(\+2\) · blockers: cargo test needs/);
  assert.match(w, / · OUT OF SCOPE: shared\/x\.json/);
  const blocker = w.match(/blockers: (.*?)(?: · |$)/)[1];
  assert.ok(blocker.length <= 101, blocker);
});

test('a failed job still shows its error state with details appended', () => {
  const t = mk();
  t.e.onJob({ id: 'cd34', worker: 'codex', state: 'error', error: 'rate limited', changedFiles: ['src/a.ts'] });
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.match(t.writes[0], /job cd34 \(codex\) error: rate limited · files: src\/a\.ts/);
});

// 3.1.6 token trim: a typed message went out bundled as "[cortex] … | fix the build", so it read as an app line.
test('a typed message goes alone, before queued job results', (timer) => {
  timer.mock.timers.enable({ apis: ['setTimeout'] });
  const t = mk();
  const idle = { idle: true, empty: true, busy: false, composer: 'Enter a coding task', lines: [], text: '' };
  const busy = { idle: false, empty: false, busy: true, composer: '', lines: ['working...'], text: 'working...' };
  t.e.onScreenData('cortex', busy);
  t.e.onJob({ id: 'ab12cd34', worker: 'freebuff', state: 'done', summary: 'ported the heap span' });
  t.e.queueLine('fix the build next', { user: true });
  assert.strictEqual(t.writes.length, 0, 'a busy pane gets nothing');
  t.e.onScreenData('cortex', idle);
  assert.strictEqual(t.writes[0], 'fix the build next');
  timer.mock.timers.tick(400);
  t.e.onScreenData('cortex', busy); // the user turn starts: only the user line is delivered
  assert.deepStrictEqual(t.e.info().wakePendingJobIds, ['ab12cd34']);
  t.e.onScreenData('cortex', idle);
  const next = t.writes.filter((w) => w !== 'fix the build next' && w.trim());
  assert.match(next[0], /^\[cortex\] job ab12cd34 \(freebuff\) done: ported the heap span/);
  assert.ok(!next[0].includes('fix the build next'));
  t.e.stop();
});

// 3.1.6 chat v2: a typed chat message is tracked queued -> typed, and can be cancelled only while queued.
test('a user line gets an id, reports queued then typed, and can be cancelled only while queued', () => {
  const t = mk({ engine: 'claude', auto: true, wake: false });
  const delivery = () => t.sent.filter(([c]) => c === 'chat:delivery').map(([, p]) => p);
  const a = t.e.queueLine('first', { user: true });
  const b = t.e.queueLine('second', { user: true });
  assert.notStrictEqual(a.id, b.id);
  assert.deepStrictEqual(delivery(), [{ id: a.id, state: 'queued' }, { id: b.id, state: 'queued' }]);
  assert.deepStrictEqual(t.e.cancelLine(b.id), { ok: true });
  assert.ok(t.e.cancelLine('line:nope').error, 'an unknown id is refused');
  t.clock.t += 11000;
  t.e.onJobs([]);
  assert.deepStrictEqual(t.writes, ['first'], 'the cancelled line is never typed');
  assert.deepStrictEqual(delivery().slice(2), [{ id: a.id, state: 'typed' }]);
  assert.ok(t.e.cancelLine(a.id).error, 'a typed line cannot be taken back');
});

// 3.1.7 (R2): the first call after /compact read 108k (tools and prompt), so a 100k threshold
// compacted every 15 minutes without end. The threshold sits above the measured floor.
test('compaction waits for floor + headroom when the floor is above COMPACT_AT (R2)', () => {
  const { compactDue, compactThreshold, COMPACT_AT } = require('../cortex-engine');
  assert.strictEqual(compactThreshold(null), COMPACT_AT);
  assert.strictEqual(compactThreshold(108000), 148000);
  assert.strictEqual(compactThreshold(50000), COMPACT_AT);
  assert.strictEqual(compactDue(127000, 0, 108000), false);
  assert.strictEqual(compactDue(150000, 0, 108000), true);
  assert.strictEqual(compactDue(127000, 0, null), true);
});

test('an idle engine with a 108k floor leaves 127k alone and compacts at 150k (R2)', () => {
  const t = mk({ engine: 'claude', auto: false, wake: true });
  t.clock.t += 120000;
  t.e.setContextFloor(108000);
  t.e.setContextTokens(127000);
  assert.deepStrictEqual(t.writes, [], 'under floor + 40k nothing happens');
  assert.strictEqual(t.e.info().compactAt, 148000, 'the chat meter shows the real point');
  t.e.setContextTokens(150000);
  assert.deepStrictEqual(t.writes, ['/compact']);
});

// 3.1.7 final review (I2): the 30-wake rule compacted at 70k even with a 108k floor, gaining nothing.
test('the wake-count rule also waits for the floor (final review I2)', () => {
  const { compactDue } = require('../cortex-engine');
  assert.strictEqual(compactDue(112000, 30, 108000), false);
  assert.strictEqual(compactDue(128000, 30, 108000), true);
  assert.strictEqual(compactDue(70000, 30, null), true);
});

test('Fable: runs on --model fable, steps down to Opus at half the week, and is never an automatic target', () => {
  const a = advisorSpec({ engine: 'claude-fable' });
  assert.deepStrictEqual(a.launch.args.slice(0, 2), ['--model', 'fable']);
  const t = mkAuto();
  t.e.setEngine('claude-fable');
  t.clock.t += 120000;
  t.e.onSnapshot(at(week(40), t.clock.t));
  assert.strictEqual(t.e.info().suggest, null);
  t.e.onSnapshot(at(week(51), t.clock.t));
  assert.deepStrictEqual(t.restarts, ['claude-fable', 'claude']);
  assert.match(t.notes[0].message, /Fable 5\.2 has used its share of the week: Cortex switched to Opus 5\.5/);
  t.clock.t += 120000;
  t.e.onSnapshot(at(week(5), t.clock.t));
  assert.deepStrictEqual(t.restarts, ['claude-fable', 'claude'], 'a new week does not bring Fable back by itself');
  // Picked on purpose past half the week: stays until the 85% rule, which goes straight to Sonnet.
  t.e.onSnapshot(at(week(60), t.clock.t));
  t.e.setEngine('claude-fable');
  t.clock.t += 120000;
  t.e.onSnapshot(at(week(61), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'claude-fable');
  t.e.onSnapshot(at(week(86), t.clock.t));
  assert.strictEqual(t.e.info().engine, 'claude-sonnet');
});

test('Fable: its own limit offers Opus; a full 5-hour window skips every Claude tier', () => {
  const t = mk({ engine: 'claude-fable' });
  t.e.onSnapshot(week(20));
  t.e.onSnapshot(codex(10));
  t.e.onPaneData('cortex', 'Fable limit reached');
  assert.deepStrictEqual([t.e.info().suggest, t.e.info().limitHit], ['claude', true]);
  const full = mk({ engine: 'claude-fable' });
  full.e.onSnapshot({ source: 'claude-pane-usage', data: { windows: [{ label: 'Claude · session (5-hour)', percentUsed: 100 }, { label: 'Claude · week', percentUsed: 20 }] } });
  full.e.onSnapshot(codex(10));
  full.e.onPaneData('cortex', "You've hit your session limit");
  assert.strictEqual(full.e.info().suggest, 'codex');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createAutopilot, planCounts, QUIET_MS, MAX_FRUITLESS } = require('../autopilot');
const { createRunTracker } = require('../run-tracker');

function mk({ plan = '- [ ] one\n- [x] two\n', wake = true } = {}) {
  const t = { clock: 1000, lines: [], notes: [], jobs: [], plan, busy: false, queued: 0, paused: false };
  t.runs = createRunTracker({ now: () => t.clock });
  t.ap = createAutopilot({
    runs: t.runs,
    engine: { queueLine: (l) => { if (!wake) return false; t.lines.push(l); return true; }, info: () => ({ busy: t.busy, wakeQueued: t.queued }) },
    runner: { list: () => t.jobs },
    readPlan: async () => t.plan,
    notify: async (n) => { t.notes.push(n); },
    isPaused: () => t.paused,
    clearPaused: () => { t.paused = false; },
    now: () => t.clock,
    setEvery: () => null,
    clearEvery: () => {},
  });
  // one idle stretch: the first tick starts the quiet clock, the second acts on it
  t.idle = async () => { await t.ap.tick(); t.clock += QUIET_MS; await t.ap.tick(); };
  return t;
}

test('planCounts reads open and checked steps', () => {
  assert.deepStrictEqual(planCounts('- [ ] a\n  * [x] b\n- [X] c\nnot a step'), { open: 1, closed: 2 });
  assert.deepStrictEqual(planCounts(null), { open: 0, closed: 0 });
});

test('Start sends the goal to Cortex, so a run is more than a timer', () => {
  const t = mk();
  t.runs.start('Fix the docs');
  t.ap.started('Fix the docs');
  assert.match(t.lines[0], /Goal: Fix the docs/);
  assert.match(t.lines[0], /write one/);
});

test('an unnamed run tells Cortex not to invent work', () => {
  const t = mk({ plan: null });
  t.runs.start('Autopilot run');
  t.ap.started('Autopilot run');
  assert.match(t.lines[0], /Do not invent work/);
});

test('an idle run with open steps is nudged only after the quiet period', async () => {
  const t = mk();
  t.runs.start('G');
  await t.ap.tick();
  t.clock += QUIET_MS - 1;
  await t.ap.tick();
  assert.strictEqual(t.lines.length, 0);
  t.clock += 1;
  await t.ap.tick();
  assert.strictEqual(t.lines.length, 1);
  assert.match(t.lines[0], /1 steps left/);
});

test('no nudge while Cortex is busy, a wake is queued or a job is running', async () => {
  const t = mk();
  t.runs.start('G');
  t.busy = true; await t.idle();
  t.busy = false; t.queued = 1; await t.idle();
  t.queued = 0; t.jobs = [{ id: 'a', state: 'running' }]; await t.idle();
  assert.strictEqual(t.lines.length, 0);
});

test('a checked-off plan asks for end_run', async () => {
  const t = mk({ plan: '- [x] one\n' });
  t.runs.start('G');
  await t.idle();
  assert.match(t.lines[0], /end_run/);
});

test('no progress stops the run after two nudges and tells Alex', async () => {
  const t = mk();
  t.runs.start('G');
  for (let i = 0; i < MAX_FRUITLESS; i++) await t.idle();
  assert.strictEqual(t.lines.length, MAX_FRUITLESS);
  assert.ok(t.runs.status());
  await t.idle();
  assert.strictEqual(t.lines.length, MAX_FRUITLESS);
  assert.strictEqual(t.runs.status(), null);
  assert.match(t.notes[0].message, /no progress/);
});

test('progress resets the count: a plan change or a finished job', async () => {
  const t = mk();
  t.runs.start('G');
  await t.idle(); await t.idle();
  t.plan = '- [ ] one\n- [x] two\n- [x] three\n';
  await t.idle();
  t.jobs = [{ id: 'a', state: 'done', endedAt: t.clock }];
  await t.idle();
  assert.strictEqual(t.lines.length, 4);
  assert.ok(t.runs.status());
});

test('the deadline ends the run, tells Cortex and never cancels a job', async () => {
  const t = mk();
  t.jobs = [{ id: 'a', state: 'running' }];
  t.runs.start('G');
  t.clock += 7200000;
  await t.ap.tick();
  assert.strictEqual(t.runs.status(), null);
  assert.match(t.lines[0], /run time is up/);
  assert.strictEqual(t.notes[0].kind, 'done');
  assert.strictEqual(t.jobs[0].state, 'running');
});

test('a pause holds nudges until Alex answers and a new turn starts', async () => {
  const t = mk();
  t.runs.start('G');
  t.paused = true;
  await t.idle();
  assert.strictEqual(t.lines.length, 0);
  t.busy = true;
  await t.ap.tick();
  assert.strictEqual(t.paused, false);
  t.busy = false;
  await t.idle();
  assert.strictEqual(t.lines.length, 1);
});

test('with wake off the run stops and says why', async () => {
  const t = mk({ wake: false });
  t.runs.start('G');
  await t.idle();
  assert.strictEqual(t.runs.status(), null);
  assert.match(t.notes[0].message, /wake is off/);
});

test('Stop tells Cortex and does not leave a nudge behind', async () => {
  const t = mk();
  t.runs.start('G');
  t.runs.end();
  t.ap.stopped();
  assert.match(t.lines[0], /stopped the run/);
  await t.idle();
  assert.strictEqual(t.lines.length, 1);
});

test('the start line waits while Cortex is busy, and does not land during a pause', async () => {
  const t = mk();
  t.busy = true;
  t.runs.start('G');
  t.ap.started('G');
  assert.strictEqual(t.lines.length, 0);
  t.busy = false;
  t.paused = true;
  await t.ap.tick();
  assert.strictEqual(t.lines.length, 0);
  t.paused = false;
  await t.ap.tick();
  assert.match(t.lines[0], /Goal: G/);
});

test('a run paused for 30 minutes ends and says why', async () => {
  const { PAUSE_LIMIT_MS } = require('../autopilot');
  const t = mk();
  t.runs.start('G');
  t.paused = true;
  await t.ap.tick();
  t.clock += PAUSE_LIMIT_MS - 1;
  await t.ap.tick();
  assert.ok(t.runs.status(), 'still running just under the limit');
  t.clock += 1;
  await t.ap.tick();
  assert.strictEqual(t.runs.status(), null);
  assert.match(t.notes[0].message, /paused for 30 minutes/);
});

test('the pause-limit line defers to the user answer instead of cancelling it', async () => {
  const t = mk();
  t.runs.start('G');
  t.paused = true;
  await t.ap.tick();
  t.clock += require('../autopilot').PAUSE_LIMIT_MS;
  await t.ap.tick();
  const line = t.lines[t.lines.length - 1];
  assert.match(line, /when the user answers, do what they chose/);
  assert.doesNotMatch(line, /Start nothing new/);
});

test('a run with no Cortex pane ends and says Cortex is not running', async () => {
  const t = mk();
  t.ap = createAutopilot({
    runs: t.runs,
    engine: { queueLine: (l) => { t.lines.push(l); return true; }, info: () => ({ busy: false, wakeQueued: 0 }) },
    runner: { list: () => [] }, readPlan: async () => t.plan, notify: async (n) => { t.notes.push(n); },
    cortexRunning: () => false, now: () => t.clock, setEvery: () => null, clearEvery: () => {},
  });
  t.runs.start('G');
  for (let i = 0; i < 6 && t.runs.status(); i++) { await t.ap.tick(); t.clock += QUIET_MS; }
  assert.strictEqual(t.runs.status(), null);
  assert.match(t.notes[t.notes.length - 1].message, /Cortex is not running/);
});

test('at 90% of the Claude 5-hour window the run is told once to wind down Claude work', async () => {
  const t = mk();
  t.ap = createAutopilot({
    runs: t.runs,
    engine: { queueLine: (l) => { t.lines.push(l); return true; }, info: () => ({ busy: true, wakeQueued: 0, engine: 'claude', sessionPct: 91 }) },
    runner: { list: () => [] }, readPlan: async () => t.plan, notify: async (n) => { t.notes.push(n); },
    now: () => t.clock, setEvery: () => null, clearEvery: () => {},
  });
  t.runs.start('G');
  await t.ap.tick(); await t.ap.tick();
  const warned = t.lines.filter((l) => /5-hour usage is at 91%/.test(l));
  assert.strictEqual(warned.length, 1);
});

test('steps addressed to the user are not nudged as work for Cortex', async () => {
  const { userSteps, nudgeLine } = require('../autopilot');
  const plan = '- [ ] Alex: VFX fix route\n- [ ] you: raise the LFS budget\n- [ ] Build the client\n- [x] Alex: done\n- [ ] Note: keep';
  assert.strictEqual(userSteps(plan, 'Alex'), 2);
  assert.strictEqual(userSteps(plan, ''), 1);
  assert.match(nudgeLine('G', { open: 4, closed: 1 }, 600000, 2, 'Alex'), /2 steps left for you .*\(2 more wait on Alex/);
  assert.match(nudgeLine('G', { open: 2, closed: 1 }, 600000, 2, 'Alex'), /All 2 open steps .* wait on Alex\. Make each one an ask_decision card/);
  assert.match(nudgeLine('G', { open: 3, closed: 0 }, 600000), /3 steps left in/);
});

test('a run holds without nudging while Cortex is at the Claude 5-hour limit, and resumes after', async () => {
  const t = mk();
  let pct = 100;
  t.ap = createAutopilot({
    runs: t.runs,
    engine: { queueLine: (l) => { t.lines.push(l); return true; }, info: () => ({ busy: false, wakeQueued: 0, engine: 'claude', sessionPct: pct }) },
    runner: { list: () => [] }, readPlan: async () => t.plan, notify: async (n) => { t.notes.push(n); },
    now: () => t.clock, setEvery: () => null, clearEvery: () => {},
  });
  t.runs.start('G');
  for (let i = 0; i < 6; i++) { await t.ap.tick(); t.clock += QUIET_MS; }
  assert.deepStrictEqual(t.lines.filter((l) => /steps left/.test(l)), [], 'no nudge at the limit');
  assert.ok(t.runs.status(), 'the run is held, not ended as no progress');
  pct = 12;
  await t.ap.tick(); t.clock += QUIET_MS; await t.ap.tick();
  assert.strictEqual(t.lines.filter((l) => /steps left/.test(l)).length, 1);
});

test('a run that stops for no progress tells the user as a paused notice, so it becomes a card', async () => {
  const t = mk();
  t.runs.start('G');
  for (let i = 0; i <= MAX_FRUITLESS; i++) await t.idle();
  assert.strictEqual(t.notes[0].kind, 'paused');
});

test('only the current plan counts: the first "# " section with steps, not older runs below it', () => {
  const { currentPlan } = require('../autopilot');
  const plan = '# Autopilot 24 Nov "maps"\n- [x] a\n- [ ] b\n- [ ] Alex: pick\n\n# Autopilot 19 Nov\n- [ ] old 1\n- [ ] old 2\n\n# Notes\ntext';
  assert.deepStrictEqual(planCounts(currentPlan(plan)), { open: 2, closed: 1 });
  assert.deepStrictEqual(planCounts(currentPlan('intro\n\n# Now\n- [x] done\n# Old\n- [ ] stale')), { open: 0, closed: 1 }, 'a preamble without steps is skipped');
  assert.deepStrictEqual(planCounts(currentPlan('- [ ] x\n- [x] y')), { open: 1, closed: 1 }, 'no headings: the whole file');
});

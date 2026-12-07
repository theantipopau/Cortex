'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tickPlanStep, createPlanTicker } = require('../plan-tick');

const NO_MATCH = { ticked: false, why: 'no single matching line' };

test('ticks the one matching open line and appends the job id', () => {
  const r = tickPlanStep('# Run\n- [ ] Port the heap-span speed-up.\n- [ ] Review', 'port the heap-span speed-up', 'ab12cd34');
  assert.equal(r.ticked, true);
  assert.equal(r.text, '# Run\n- [x] Port the heap-span speed-up. (ab12cd34)\n- [ ] Review');
});

test('matches a line that already carries a (…) note', () => {
  const r = tickPlanStep('# Run\n- [ ] Port X (job 77)\n', 'Port X', 'ab12');
  assert.equal(r.text, '# Run\n- [x] Port X (job 77)\n');
});

test('ticks nothing on two equal open lines', () => {
  const text = '# Run\n- [ ] Review\n- [ ] Review\n';
  assert.deepEqual(tickPlanStep(text, 'Review', 'ab12'), { text, ...NO_MATCH });
});

test('ticks nothing on no match', () => {
  const text = '# Run\n- [ ] Review\n';
  assert.deepEqual(tickPlanStep(text, 'Build it', 'ab12'), { text, ...NO_MATCH });
});

test('only searches the current plan', () => {
  const text = '# New run\n- [ ] Review\n# Old run\n- [ ] Port X\n';
  assert.deepEqual(tickPlanStep(text, 'Port X', 'ab12'), { text, ...NO_MATCH });
  const r = tickPlanStep(text, 'Review', 'ab12');
  assert.equal(r.text, '# New run\n- [x] Review (ab12)\n# Old run\n- [ ] Port X\n');
});

test('the ticker writes plan.md, prefers the newest done job, and is null without a planStep', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-plan-'));
  fs.mkdirSync(path.join(dir, '.cortex'));
  const file = path.join(dir, '.cortex', 'plan.md');
  fs.writeFileSync(file, '# Run\n- [ ] Port X\n');
  const tick = createPlanTicker({ getProjectPath: () => dir });
  assert.equal(tick({ jobs: [] }), null);
  const jobs = [
    { id: 'old1', state: 'done', startedAt: 1 },
    { id: 'new2', state: 'done', startedAt: 5 },
    { id: 'err3', state: 'error', startedAt: 9 },
  ];
  assert.deepEqual(tick({ planStep: 'Port X', jobs }), { planTicked: true });
  assert.equal(fs.readFileSync(file, 'utf8'), '# Run\n- [x] Port X (new2)\n');
  assert.deepEqual(tick({ planStep: 'Port X', jobs }), { planTicked: false, why: 'no single matching line' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a CRLF plan ticks and keeps its line endings', () => {
  const r = tickPlanStep('# Plan\r\n- [ ] Port X.\r\n- [ ] Two\r\n', 'port x', 'ab12');
  assert.equal(r.ticked, true);
  assert.equal(r.text, '# Plan\r\n- [x] Port X. (ab12)\r\n- [ ] Two\r\n');
});

test('a CRLF line that already ends with a group gets no second one', () => {
  const r = tickPlanStep('- [ ] Port X (job 9)\r\n', 'port x', 'ab12');
  assert.equal(r.text, '- [x] Port X (job 9)\r\n');
});

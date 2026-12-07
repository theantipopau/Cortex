'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDecisionStore } = require('../decisions');
const { createLimitCard } = require('../limit-card');

function mk(info) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-'));
  const t = { info, calls: [], pushed: [], answered: [] };
  t.engine = { info: () => t.info, setEngine: (e) => t.calls.push(['engine', e]), setAuto: (v) => t.calls.push(['auto', v]) };
  t.decisions = createDecisionStore({ getProjectPath: () => root, onAnswer: (d) => t.answered.push(t.card.handle(d)) });
  t.card = createLimitCard({ decisions: t.decisions, engine: t.engine, labelOf: () => 'Sonnet 5.5 (Copilot)', notify: async (n) => { t.pushed.push(n); } });
  return t;
}
const hit = { engine: 'claude', auto: false, suggest: 'copilot', sessionPct: 100 };

test('a Claude limit with auto-switch off raises one blocking card, and Switch restarts Cortex on the target', () => {
  const t = mk(hit);
  const d = t.card.check();
  assert.match(d.question, /Claude has hit its limit \(5-hour window at 100%\)\. Switch Cortex to Sonnet 5\.5 \(Copilot\)\?/);
  assert.strictEqual(d.blocking, true);
  assert.strictEqual(t.pushed[0].decision.id, d.id);
  assert.strictEqual(t.card.check(), null, 'asked once per limit');
  t.decisions.answer(d.id, { optionId: '1' });
  assert.deepStrictEqual(t.calls, [['engine', 'copilot']]);
  assert.deepStrictEqual(t.answered, [true], 'handled by the app, so no line goes to Cortex');
});

test('"Switch, and turn auto-switch on" does both; "Wait" does neither; a new limit asks again', () => {
  const t = mk(hit);
  t.decisions.answer(t.card.check().id, { optionId: '2' });
  assert.deepStrictEqual(t.calls, [['auto', true], ['engine', 'copilot']]);
  const w = mk(hit);
  w.decisions.answer(w.card.check().id, { optionId: '3' });
  assert.deepStrictEqual(w.calls, []);
  w.info = { ...hit, suggest: null, sessionPct: 10 };
  assert.strictEqual(w.card.check(), null);
  w.info = hit;
  assert.ok(w.card.check(), 'the window reset and filled again');
});

test('no card with auto-switch on, on the Sonnet soft-limit advice, or for a decision Cortex asked', () => {
  assert.strictEqual(mk({ ...hit, auto: true }).card.check(), null);
  assert.strictEqual(mk({ ...hit, suggest: 'claude-sonnet' }).card.check(), null);
  const t = mk(hit);
  const d = t.decisions.ask({ question: 'Commit?', options: [{ label: 'Yes' }, { label: 'No' }] });
  t.decisions.answer(d.id, { optionId: '1' });
  assert.deepStrictEqual(t.answered, [false]);
});

test('a Fable limit asks about Opus; the half-week advice does not', () => {
  const fable = { engine: 'claude-fable', auto: false, suggest: 'claude', sessionPct: 30 };
  assert.strictEqual(mk(fable).card.check(), null);
  assert.ok(mk({ ...fable, limitHit: true }).card.check());
});

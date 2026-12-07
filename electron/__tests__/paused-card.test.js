'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDecisionStore } = require('../decisions');
const { createPausedCards, DEDUPE_MS } = require('../paused-card');

const store = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-')); return createDecisionStore({ getProjectPath: () => root }); };

test('a paused notice with no open decision becomes one blocker card, deduped for 10 minutes', () => {
  const decisions = store();
  let t = 1000;
  const cards = createPausedCards({ decisions, now: () => t });
  const msg = 'All open steps need you: raising the LFS budget, or reopening the editor.';
  const d = cards.ensure(msg);
  assert.strictEqual(d.kind, 'blocker');
  assert.strictEqual(d.blocking, true);
  assert.deepStrictEqual(d.options.map((o) => o.label), ['Seen, continue']);
  decisions.answer(d.id, { optionId: '1' });
  assert.strictEqual(cards.ensure(msg), null, 'same text within 10 minutes');
  t += DEDUPE_MS + 1;
  assert.ok(cards.ensure(msg), 'same text after 10 minutes');
});

test('no fallback card while a decision is open, or without a project', () => {
  const decisions = store();
  decisions.ask({ question: 'Commit?', options: [{ label: 'Yes' }, { label: 'No' }] });
  assert.strictEqual(createPausedCards({ decisions }).ensure('Waiting on D-1'), null);
  assert.strictEqual(createPausedCards({ decisions: createDecisionStore() }).ensure('Waiting'), null);
});

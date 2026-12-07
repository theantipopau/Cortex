'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCopilotCredits, creditsFrom } = require('../copilot-credits');

const summary = { usageItems: [{ product: 'Actions', sku: 'actions_linux', grossQuantity: 77 }, { product: 'Copilot', sku: 'copilot_ai_unit', grossQuantity: 77.5118 }] };

test('reads Copilot AI credits from the GitHub billing summary', () => {
  assert.strictEqual(creditsFrom(summary), 77.5118);
  assert.strictEqual(creditsFrom({ usageItems: [] }), null);
});

test('emits a monthly reading, keeps it when gh later fails, and never reads a token', async () => {
  const sent = [];
  const calls = [];
  let fail = false;
  const run = async (args) => { calls.push(args.join(' ')); if (fail) throw new Error('offline'); return args[1] === 'user' ? { login: 'theantipopau' } : summary; };
  const c = createCopilotCredits({ emit: (ch, s) => sent.push(s), run, now: () => Date.UTC(2026, 10, 9) });
  const w = await c.runOnce();
  assert.deepStrictEqual(calls, ['api user', 'api users/theantipopau/settings/billing/usage/summary']);
  assert.strictEqual(w.used, 77.5);
  assert.strictEqual(w.limit, 1500);
  assert.strictEqual(w.resetsAt, '2026-12-01T00:00:00.000Z');
  assert.strictEqual(sent[0].source, 'copilot-usage');
  fail = true;
  assert.strictEqual(await c.runOnce(), null);
  assert.strictEqual(sent.length, 1, 'a failure after a good reading emits nothing');
});

test('reports why when there was never a reading', async () => {
  const sent = [];
  const c = createCopilotCredits({ emit: (ch, s) => sent.push(s), run: async () => { throw new Error('gh is not installed'); } });
  await c.runOnce();
  assert.deepStrictEqual([sent[0].health, sent[0].data.reason], ['no-data', 'gh is not installed']);
});

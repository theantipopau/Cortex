'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('every unavailable worker state records a reason', async () => {
  const { workerAvailability } = await import('../../shared/worker-state.mjs');
  const base = { id: 'codex', enabled: true, connected: true, adapted: true, now: 1000 };
  const cases = [
    ['probe failure', { ...base, connected: false }, /^probe failure: /],
    ['missing binary', { ...base, connected: false, probeReason: 'missing binary: codex' }, /missing binary: codex/],
    ['quota', { ...base, quota: { leftPct: 0 } }, /quota exhausted/],
    ['cooldown', { ...base, coolingUntil: 5000 }, /cooling down until/],
    ['auth', { ...base, authFailed: true }, /auth failed/],
  ];
  for (const [name, input, re] of cases) {
    const state = workerAvailability(input);
    assert.strictEqual(state.available, false, name);
    assert.match(state.reason, re, name);
  }
  assert.strictEqual(workerAvailability(base).reason, undefined);
  const ok = workerAvailability({ ...base, enabled: false });
  assert.match(ok.reason, /worker disabled/);
});

// 30 Nov: an auth failure can carry its own reason (an API key out of credit), shown instead of "replace key".
test('auth failures show their own reason when given', async () => {
  const { workerAvailability } = await import('../../shared/worker-state.mjs');
  const s = workerAvailability({ id: 'claude-haiku', authFailed: true, authReason: 'API key out of credit', now: 1000 });
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.reason, 'API key out of credit');
  assert.strictEqual(workerAvailability({ id: 'zai', authFailed: true, now: 1000 }).reason, 'auth failed: replace key');
});

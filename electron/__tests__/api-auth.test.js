'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AUTH_FAILED_REASON, authStatusOf, isAuthError, createAuthFailureStore } = require('../api-auth');

test('recognises only provider 401 and 403 failures', () => {
  assert.equal(isAuthError('zai HTTP 401'), true);
  assert.equal(isAuthError('alibaba HTTP 403'), true);
  assert.equal(isAuthError('groq rate limit (429): cooling down'), false);
  assert.equal(isAuthError('zai HTTP 500'), false);
  assert.equal(authStatusOf('zai HTTP 403'), 403);
});

test('stores the auth failure until a new key or successful probe clears it', () => {
  let at = 100;
  const auth = createAuthFailureStore({ now: () => at });
  auth.mark('zai', { status: 401, source: 'probe' });
  assert.deepEqual(auth.get('zai'), {
    id: 'zai', status: 401, source: 'probe', at: 100, reason: AUTH_FAILED_REASON, error: null,
  });
  assert.equal(auth.reason('zai'), 'auth failed: replace key');
  at = 200;
  auth.mark('zai', { source: 'job', error: 'zai HTTP 403' });
  assert.equal(auth.get('zai').status, 403);
  assert.equal(auth.clear('zai'), true);
  assert.equal(auth.has('zai'), false);
});

// 30 Nov: a saved key with no credit turns its CLI workers off with a reason that says what to do.
test('billing errors are recognised and keep their own reason', () => {
  const { isBillingError, isAuthError, BILLING_REASON, createAuthFailureStore } = require('../api-auth');
  assert.strictEqual(isBillingError('Credit balance is too low'), true);
  assert.strictEqual(isBillingError('insufficient_quota'), true);
  assert.strictEqual(isBillingError('zai rate limit (429): cooling down'), false);
  assert.strictEqual(isAuthError('Credit balance is too low'), false);
  const store = createAuthFailureStore();
  store.mark('claude-haiku', { status: 402, error: 'Credit balance is too low', reason: BILLING_REASON });
  assert.strictEqual(store.reason('claude-haiku'), BILLING_REASON);
  store.mark('zai', { error: 'zai HTTP 401' });
  assert.strictEqual(store.reason('zai'), 'auth failed: replace key');
});

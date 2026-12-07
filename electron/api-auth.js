'use strict';

const AUTH_FAILED_REASON = 'auth failed: replace key';
const AUTH_STATUS_RE = /\bHTTP (401|403)\b/i;
// A saved API key with no credit: Claude workers failed in 6 s with this on every start (29-30 Nov)
// while Cortex kept routing builds to them. The worker stays off until the key or its setting changes.
const BILLING_RE = /credit balance is too low|insufficient[_ ]quota|exceeded your current quota/i;
const BILLING_REASON = 'API key out of credit: top up, or untick "use the key for worker jobs" in Settings';

function isBillingError(message) {
  return BILLING_RE.test(String(message || ''));
}

/** Extract the provider status from an API worker error such as "zai HTTP 401". */
function authStatusOf(message) {
  const m = AUTH_STATUS_RE.exec(String(message || ''));
  return m ? Number(m[1]) : null;
}

function isAuthError(message) {
  return authStatusOf(message) !== null;
}

/**
 * The last probe or job is authoritative until the key is replaced or a probe
 * succeeds. Keeping this in one small store makes the MCP list, Settings cards,
 * Brain node and gauge agree instead of each interpreting snapshot flags.
 */
function createAuthFailureStore({ now = Date.now } = {}) {
  const failures = new Map();
  const get = (id) => failures.get(id) || null;
  return {
    mark(id, { status = null, source = 'job', at = now(), error = null, reason = AUTH_FAILED_REASON } = {}) {
      if (!id) return null;
      const record = { id, status: status || authStatusOf(error), source, at, reason, error };
      failures.set(id, record);
      return record;
    },
    clear(id) { return failures.delete(id); },
    get,
    has(id) { return failures.has(id); },
    reason(id) { return get(id)?.reason || null; },
  };
}

module.exports = { AUTH_FAILED_REASON, BILLING_REASON, authStatusOf, isAuthError, isBillingError, createAuthFailureStore };

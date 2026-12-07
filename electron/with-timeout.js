"use strict";

/**
 * Reject a request when it does not settle before `timeoutMs`. The abort
 * callback runs before rejection so a stuck fetch can be cancelled. The timer
 * is always cleared, whether the request settles or the deadline wins.
 */
function withTimeout(promise, { timeoutMs, message = "request timeout", onTimeout = null } = {}) {
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        if (onTimeout) onTimeout();
      } catch {
        /* abort is best effort */
      }
      reject(new Error(message));
    }, timeoutMs);
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

module.exports = { withTimeout };

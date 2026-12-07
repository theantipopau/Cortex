"use strict";

const { authStatusOf, isAuthError } = require("./api-auth");
const { withTimeout } = require("./with-timeout");

const API_KEY_PROBE_TIMEOUT_MS = 10_000;
const PROBE_MESSAGES = Object.freeze([Object.freeze({ role: "user", content: "Reply with OK." })]);

/**
 * Validate one saved API key with a minimal completion. The deadline aborts
 * the request as well as rejecting the probe, so a stalled provider cannot
 * hold that worker's serial queue open.
 */
async function probeApiKey({
  id,
  key,
  chat,
  auth = null,
  timeoutMs = API_KEY_PROBE_TIMEOUT_MS,
} = {}) {
  if (auth) auth.clear(id);
  if (!key) return { ok: false, skipped: "no key" };

  const ctl = new AbortController();
  try {
    await withTimeout(chat({ id, key, messages: PROBE_MESSAGES, signal: ctl.signal }), {
      timeoutMs,
      message: "api key probe timeout",
      onTimeout: () => ctl.abort(),
    });
    if (auth) auth.clear(id);
    return { ok: true };
  } catch (e) {
    const message = String(e?.message || e);
    if (auth && isAuthError(message)) {
      auth.mark(id, {
        status: authStatusOf(message),
        source: "probe",
        error: message,
      });
    }
    return { ok: false, error: message };
  }
}

module.exports = { probeApiKey, API_KEY_PROBE_TIMEOUT_MS };

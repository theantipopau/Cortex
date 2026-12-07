"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { probeApiKey, API_KEY_PROBE_TIMEOUT_MS } = require("../api-key-probe");
const { createAuthFailureStore } = require("../api-auth");
const { apiChat, createSerialQueue } = require("../api-workers");

test("a stalled key probe times out and releases the serial queue", async () => {
  assert.equal(API_KEY_PROBE_TIMEOUT_MS, 10_000);
  const queue = createSerialQueue();
  const auth = createAuthFailureStore();
  auth.mark("alibaba", { status: 401, source: "probe" });
  let calls = 0;
  let signal = null;

  const fetch = (_url, opts) => {
    calls += 1;
    if (calls === 1) {
      signal = opts.signal;
      return new Promise((_, reject) => {
        opts.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    return Promise.resolve(
      new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 })
    );
  };

  const chat = (args) => apiChat({ ...args, fetch, queue });
  const first = await probeApiKey({
    id: "alibaba",
    key: "key",
    chat,
    auth,
    timeoutMs: 20,
  });

  assert.equal(first.ok, false);
  assert.equal(first.error, "api key probe timeout");
  assert.equal(signal.aborted, true);
  assert.equal(auth.has("alibaba"), false);

  const second = await probeApiKey({
    id: "alibaba",
    key: "key",
    chat,
    auth,
    timeoutMs: 20,
  });
  assert.deepEqual(second, { ok: true });
  assert.equal(calls, 2, "the next probe waited behind the stalled request");
});

test("a 401 marks the worker, and a successful probe clears it", async () => {
  const auth = createAuthFailureStore();
  let fail = true;
  const chat = async () => {
    if (fail) throw new Error("alibaba HTTP 401");
    return { text: "OK" };
  };

  const first = await probeApiKey({
    id: "alibaba",
    key: "bad",
    chat,
    auth,
  });
  assert.equal(first.ok, false);
  assert.equal(auth.has("alibaba"), true);
  assert.equal(auth.get("alibaba").status, 401);

  fail = false;
  const second = await probeApiKey({
    id: "alibaba",
    key: "good",
    chat,
    auth,
  });
  assert.deepEqual(second, { ok: true });
  assert.equal(auth.has("alibaba"), false);
});

'use strict';
const { writeFileAtomic } = require('./home-assistant');
const fs = require('node:fs');
const path = require('node:path');
const { rateLimitInfo } = require('./rate-limit');
const {
  HEADERS, GROQ_MODELS, GROQ_DEFAULT_MODEL, groqChat, groqSnapshot, resetAt,
} = require('./groq');

// Every API worker speaks the OpenAI chat-completions shape. Only published or
// observed rate-limit headers are read; a missing header stays unknown.
const OPENAI_RATE_HEADERS = Object.freeze({
  requestsLimit: 'x-ratelimit-limit-requests',
  requestsLeft: 'x-ratelimit-remaining-requests',
  requestsReset: 'x-ratelimit-reset-requests',
  tokensLimit: 'x-ratelimit-limit-tokens',
  tokensLeft: 'x-ratelimit-remaining-tokens',
  tokensReset: 'x-ratelimit-reset-tokens',
});

const ALIBABA_WARNING = 'Enable Free Quota Only in the Model Studio console first.';

/**
 * One entry per provider. `secretName` is the environment variable checked
 * first; `keyFile` is the safeStorage-backed file under userData. `serial`
 * means the provider gets one request at a time because its limits are not
 * published. Groq stays parallel because its limits are published per model.
 */
const API_WORKERS = Object.freeze([
  Object.freeze({
    id: 'groq', label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    secretName: 'GROQ_API_KEY', keyFile: 'groq-key.json',
    models: GROQ_MODELS, defaultModel: GROQ_DEFAULT_MODEL,
    readOnly: true, rateHeaderMap: HEADERS, serial: false, enabledByDefault: true,
    keyUrl: 'https://console.groq.com/keys', keyPattern: /^gsk_[A-Za-z0-9]{20,}$/, trains: false,
    accent: '#f472b6', initials: 'Q', limits: 'Per-model limits a minute and a day',
  }),
  Object.freeze({
    id: 'zai', label: 'Z.AI',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    secretName: 'ZAI_API_KEY', keyFile: 'zai-key.json',
    models: Object.freeze(['glm-4.7-flash', 'glm-4.5-flash', 'glm-4.6v-flash']),
    defaultModel: 'glm-4.7-flash',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: true,
    keyUrl: 'https://z.ai/manage-apikey/apikey-list', keyPattern: /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/, trains: false,
    accent: '#f17e9d', initials: 'Z', limits: 'Free Flash models, one job at a time',
    // 7 Dec, job 6fc9dd23: 15 min of reasoning, then no answer. One more go with thinking off (docs.z.ai, Thinking Mode).
    noThinking: Object.freeze({ thinking: Object.freeze({ type: 'disabled' }) }),
  }),
  Object.freeze({
    id: 'alibaba', label: 'Alibaba Qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    secretName: 'DASHSCOPE_API_KEY', keyFile: 'alibaba-key.json',
    models: Object.freeze(['qwen3.8-flash', 'qwen3.8-max', 'qwen3.5-plus']),
    defaultModel: 'qwen3.8-flash',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: false,
    warning: ALIBABA_WARNING,
    keyUrl: 'https://modelstudio.console.alibabacloud.com/', keyPattern: null, trains: false,
    accent: '#ff6a00', initials: 'A', limits: 'Free quota per model, then paid unless Free Quota Only is on',
  }),
  // Models checked 5 Dec 2026: OpenRouter from its public GET /models (only ids ending :free);
  // Gemini and Mistral from their model docs (no key here to call /models). Re-check on each release.
  Object.freeze({
    id: 'gemini', label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    secretName: 'GEMINI_API_KEY', keyFile: 'gemini-worker-key.json',
    models: Object.freeze(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']),
    defaultModel: 'gemini-3.8-flash',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: false,
    keyUrl: 'https://aistudio.google.com/app/apikey', keyPattern: /^AIza[0-9A-Za-z_-]{30,}$/, trains: true,
    accent: '#6bc76b', initials: 'G', limits: 'Free Flash models with daily limits',
  }),
  Object.freeze({
    id: 'openrouter', label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    secretName: 'OPENROUTER_API_KEY', keyFile: 'openrouter-key.json',
    models: Object.freeze(['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-super-vl:free', 'baidu/ernie-5.5-flash-preview:free']),
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: false,
    keyUrl: 'https://openrouter.ai/settings/keys', keyPattern: /^sk-or-v1-[a-f0-9]{40,}$/, trains: false,
    accent: '#f87171', initials: 'OR', limits: 'About 50 requests a day on :free models',
  }),
  Object.freeze({
    id: 'mistral', label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    secretName: 'MISTRAL_API_KEY', keyFile: 'mistral-key.json',
    models: Object.freeze(['mistral-small-latest', 'mistral-medium-latest', 'codestral-latest']),
    defaultModel: 'mistral-small-latest',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: false,
    keyUrl: 'https://console.mistral.ai/api-keys', keyPattern: null, trains: true,
    accent: '#facc15', initials: 'M', limits: 'Free Experiment plan, low rate limits',
  }),
  // A local router Alex installs and runs himself (github.com/tashfeenahmed/freellmapi). Cortex never
  // installs or starts it. trains: true because we cannot see which provider answers.
  Object.freeze({
    id: 'freellmapi', label: 'FreeLLMAPI (local)',
    // The desktop app listens on 31415 (its desktop/README.md); Docker and source installs use 3001.
    baseUrl: 'http://127.0.0.1:31415/v1',
    fallbackBaseUrls: Object.freeze(['http://127.0.0.1:3001/v1', 'http://[::1]:3001/v1']),
    secretName: 'FREELLMAPI_API_KEY', keyFile: 'freellmapi-key.json',
    models: Object.freeze(['auto']), defaultModel: 'auto',
    readOnly: true, rateHeaderMap: OPENAI_RATE_HEADERS, serial: true, enabledByDefault: false,
    keyUrl: 'https://github.com/tashfeenahmed/freellmapi', keyPattern: /^freellmapi-[A-Za-z0-9_-]{16,}$/, trains: true,
    accent: '#a3e635', initials: 'FL', limits: 'Your own router: the limits of the providers you added to it',
  }),
]);

const basesOf = (w) => [w.baseUrl, ...(w.fallbackBaseUrls || [])];

// Only https, or http on this machine (FreeLLMAPI). Checked once at load so a bad entry never ships.
for (const w of API_WORKERS) {
  for (const base of basesOf(w)) {
    const u = new URL(base);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) {
      throw new Error(`${w.id}: base URL must be https or loopback http`);
    }
  }
}

/** The port FreeLLMAPI answers on, or null. Its public ping needs no key, so none is sent. */
async function freeLlmApiPort({ fetch: fetchImpl = globalThis.fetch, timeoutMs = 1000 } = {}) {
  for (const base of basesOf(BY_ID.get('freellmapi'))) {
    const url = new URL('/api/ping', base);
    try {
      const r = await fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      const j = r.ok ? await r.json() : null;
      if (j && j.status === 'ok' && j.timestamp) return Number(url.port);
    } catch { /* nothing, or another app, on this port */ }
  }
  return null;
}

/** Provider ids whose key format matches. Format only: no key is ever sent to find out. */
const recognizeKey = (key) => {
  const k = typeof key === 'string' ? key.trim() : '';
  return k ? API_WORKERS.filter((w) => w.keyPattern && w.keyPattern.test(k)).map((w) => w.id) : [];
};

const BY_ID = new Map(API_WORKERS.map((w) => [w.id, w]));
const API_WORKER_IDS = Object.freeze(API_WORKERS.map((w) => w.id));
const apiWorker = (id) => BY_ID.get(id) || null;
const isApiWorker = (id) => BY_ID.has(id);

function header(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const found = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return found ? headers[found] : null;
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const r1 = (n) => Math.round(Number(n) * 10) / 10;

function parseRateHeaders(headers, map, at = Date.now()) {
  const out = {};
  for (const [key, headerName] of Object.entries(map || {})) {
    const raw = header(headers, headerName);
    if (raw === null || raw === undefined || raw === '') continue;
    if (key.endsWith('Reset')) out[key] = resetAt(raw, at);
    else {
      const v = num(raw);
      if (v !== null) out[key] = v;
    }
  }
  const retry = num(header(headers, 'retry-after'));
  if (retry !== null) out.retryAfterSec = retry;
  return Object.keys(out).length ? out : null;
}

/** Groq keeps its exact window labels; every other provider uses its own name. */
function rateSnapshot(entry, headers, at = Date.now()) {
  if (!entry) return null;
  if (entry.id === 'groq') return groqSnapshot(headers, at);
  const h = parseRateHeaders(headers, entry.rateHeaderMap, at);
  if (!h) return null;
  const windows = [];
  if (h.requestsLimit !== undefined && h.requestsLeft !== undefined) {
    const limit = h.requestsLimit;
    const left = Math.min(limit, h.requestsLeft);
    windows.push({
      label: `${entry.label} · requests today`, unit: 'req',
      used: r1(limit - left), limit: r1(limit),
      percentUsed: limit > 0 ? r1(((limit - left) / limit) * 100) : null,
      resetsAt: h.requestsReset || null,
    });
  }
  if (h.tokensLimit !== undefined && h.tokensLeft !== undefined) {
    const limit = h.tokensLimit;
    const left = Math.min(limit, h.tokensLeft);
    windows.push({
      label: `${entry.label} · tokens this minute`, unit: 'tok',
      used: r1(limit - left), limit: r1(limit),
      percentUsed: limit > 0 ? r1(((limit - left) / limit) * 100) : null,
      resetsAt: h.tokensReset || null,
    });
  }
  if (!windows.length) return null;
  return { source: `${entry.id}-usage`, health: 'ok', at, data: { windows, capturedAt: new Date(at).toISOString() } };
}

/** An OpenAI-style SSE body folded into the non-streamed shape: { id, model, choices[0].message.content, usage }. */
async function readStream(r, { stallMs = STREAM_STALL_MS, label = 'stream' } = {}) {
  // 3.1.7 (R6): finish_reason, the reasoning length and an in-band error explain an empty answer.
  // Reasoning text itself is never kept, only its length.
  const out = { id: null, model: null, usage: null, text: '', finishReason: null, reasoningChars: 0, streamError: null };
  const take = (line) => {
    const m = /^data:\s*(.*)$/.exec(line.trim());
    if (!m || !m[1] || m[1] === '[DONE]') return;
    let c; try { c = JSON.parse(m[1]); } catch { return; }
    if (c.error && typeof c.error === 'object' && !out.streamError) out.streamError = String(c.error.message || 'unknown').slice(0, 4000); // cut after redaction, in the caller
    if (typeof c.id === 'string' && !out.id) out.id = c.id;
    if (typeof c.model === 'string') out.model = c.model;
    if (c.usage && typeof c.usage === 'object') out.usage = c.usage;
    const ch = c.choices && c.choices[0];
    if (ch && typeof ch.finish_reason === 'string') out.finishReason = ch.finish_reason;
    const d = ch && (ch.delta || ch.message);
    if (d && typeof d.content === 'string') out.text += d.content;
    if (d && typeof d.reasoning_content === 'string') out.reasoningChars += d.reasoning_content.length;
  };
  const decoder = new TextDecoder();
  let buf = '';
  if (r.body && typeof r.body.getReader === 'function') {
    const reader = r.body.getReader();
    for (;;) {
      // 6 Dec, job 46c2f996: Z.AI held the stream open 13 min with nothing, then ended empty,
      // blocking the serial queue. No bytes at all for the stall window is a dead stream.
      let timer;
      const stalled = new Promise((_, reject) => { timer = setTimeout(() => {
        const e = new Error(`${label} stream stalled: no data for ${Math.round(stallMs / 60000)} min (${out.reasoningChars} reasoning chars so far)`);
        e.retryable = true;
        reject(e);
      }, stallMs); });
      let step;
      try { step = await Promise.race([reader.read(), stalled]); } catch (e) { reader.cancel().catch(() => {}); throw e; } finally { clearTimeout(timer); }
      const { done, value } = step;
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      lines.forEach(take);
    }
    buf += decoder.decode();
  } else buf = await r.text();
  buf.split('\n').forEach(take);
  return { id: out.id, model: out.model, usage: out.usage, choices: [{ message: { content: out.text }, finish_reason: out.finishReason }], reasoningChars: out.reasoningChars, streamError: out.streamError };
}

/** One promise chain per worker id. A failed request does not break the chain. */
function createSerialQueue() {
  const tails = new Map();
  return {
    run(id, task) {
      const previous = tails.get(id) || Promise.resolve();
      const result = previous.then(task, task);
      const tail = result.then(() => {}, () => {});
      tails.set(id, tail);
      tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
      return result;
    },
  };
}

const DEFAULT_QUEUE = createSerialQueue();
const OVERLOAD_WAITS_MS = Object.freeze([20000, 60000]);
const STREAM_STALL_MS = 4 * 60000;
const defaultSleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/**
 * One chat completion. Groq delegates to the existing implementation so its
 * request, errors and snapshots stay byte-for-byte compatible.
 */
async function apiChat({
  id, key, model, messages, signal, fetch: fetchImpl = globalThis.fetch, at = Date.now(), queue = DEFAULT_QUEUE,
  overloadWaits = OVERLOAD_WAITS_MS, sleep = defaultSleep, onRetry = null, stallMs = STREAM_STALL_MS,
}) {
  const entry = apiWorker(id);
  if (!entry) throw new Error(`unknown API worker: ${id}`);
  if (entry.id === 'groq') {
    return groqChat({ key, model: model || entry.defaultModel, messages, signal, fetch: fetchImpl, at });
  }
  if (!key) throw new Error(`${entry.secretName} is not configured`);
  const chosen = model || entry.defaultModel;
  if (!entry.models.includes(chosen)) throw new Error(`unknown ${entry.label} model: ${chosen}`);
  const send = async (extra = {}) => {
    if (signal && signal.aborted) throw new Error('aborted');
    let r;
    const post = (base) => fetchImpl(`${base}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        // Streamed: headers arrive at once, so a long think is not cut at Node's 5-minute headers timeout
        // (1 Dec, job cd910ab5: Z.AI "no reply within 5 min"). Only the answer text is kept, not reasoning.
        body: JSON.stringify({ model: chosen, messages, n: 1, stream: true, ...extra }),
        signal,
      });
    const refused = (e) => e && e.cause && e.cause.code === 'ECONNREFUSED' && !(signal && signal.aborted);
    try {
      const bases = basesOf(entry);
      for (let i = 0; !r; i++) {
        try { r = await post(bases[i]); } catch (e) { if (i === bases.length - 1 || !refused(e)) throw e; }
      }
    } catch (e) {
      // Node's fetch says only "fetch failed"; the cause names it (30 Nov: Z.AI sent nothing for 5 min).
      const cause = e && e.cause;
      if (!cause || (signal && signal.aborted)) throw e;
      const code = typeof cause.code === 'string' ? cause.code : '';
      // Cortex never starts FreeLLMAPI; nothing listening is a plain worker error, not a cooldown.
      if (entry.id === 'freellmapi' && code === 'ECONNREFUSED') throw new Error('FreeLLMAPI is not running (tried ports 31415 and 3001): start the FreeLLMAPI app');
      const what = code === 'UND_ERR_HEADERS_TIMEOUT' ? 'no reply within 5 min' : String(cause.message || 'network error').slice(0, 160);
      throw new Error(`${entry.id} request failed: ${what}${code ? ` (${code})` : ''}`);
    }
    const snapshot = rateSnapshot(entry, r.headers, at);
    if (r.status === 429) {
      const info = await rateLimitInfo(r, at);
      // Name what the provider said: Z.AI's 429s on 30 Nov were "service temporarily overloaded" (code 1305), not our limit.
      let said = '';
      let overloaded = false;
      try { const err = JSON.parse(info.body || '').error || {}; overloaded = String(err.code) === '1305' || /overloaded/i.test(String(err.message || '')); if (typeof err.message === 'string' && err.message.trim()) said = `; provider says: "${err.message.split(key).join('[key]').trim().slice(0, 160)}"${err.code ? ` (code ${String(err.code).slice(0, 12)})` : ''}`; } catch { /* no JSON body */ }
      const e = new Error(`${entry.id} rate limit (429): cooling down${said}`);
      if (snapshot) e.snapshot = snapshot;
      e.rateLimit = info;
      if (overloaded) e.overloaded = true;
      throw e;
    }
    if (!r.ok) {
      // The provider's own reason (OpenAI shape, or Gemini's [{ error }]) helps Settings say why a key failed.
      let said = '';
      try { const j = await r.json(); const err = (Array.isArray(j) ? j[0] : j).error; said = String((err && err.message) || (typeof err === 'string' ? err : '')).split(key).join('[key]').replace(/\s+/g, ' ').trim().slice(0, 200); } catch { /* no JSON body */ }
      const e = new Error(`${entry.id} HTTP ${r.status}${said ? `: ${said}` : ''}`);
      if (snapshot) e.snapshot = snapshot;
      // 6 Dec: Z.AI 500s said "try again later"; a 5xx is the provider's fault, worth one more go.
      if (r.status >= 500) { e.retryable = true; e.status = r.status; }
      throw e;
    }
    const streamed = /event-stream/i.test(String(header(r.headers, 'content-type') || ''));
    const j = streamed ? await readStream(r, { stallMs, label: entry.id }) : await r.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (typeof text !== 'string' || !text.trim()) {
      const finish = (j && j.choices && j.choices[0] && j.choices[0].finish_reason) || null;
      if (j && j.streamError) throw new Error(`${entry.id} stream error: ${j.streamError.split(key).join('[key]').slice(0, 200)}`);
      if (finish === 'length') throw Object.assign(new Error(`${entry.id} used its whole output on reasoning (finish_reason length, ${(j && j.reasoningChars) || 0} reasoning chars)`), { reasonedOut: true });
      throw new Error(`${entry.id} returned an empty response (finish_reason ${finish || 'none'})`);
    }
    const u = (j && j.usage) || {};
    return {
      text,
      snapshot,
      id: typeof j.id === 'string' ? j.id : null,
      model: typeof j.model === 'string' ? j.model : chosen,
      usage: {
        ...(Number.isFinite(u.prompt_tokens) ? { inputTokens: u.prompt_tokens } : {}),
        ...(Number.isFinite(u.completion_tokens) ? { outputTokens: u.completion_tokens } : {}),
        ...(Number.isFinite(u.total_tokens) ? { totalTokens: u.total_tokens } : {}),
      },
    };
  };
  // 1 Dec: Z.AI failed 3 of 5 jobs with "temporarily overloaded" (code 1305). That is the provider
  // being busy, not our quota: wait and try again before the job fails into a cooldown.
  const sendWithRetry = async () => {
    let extra;
    for (let i = 0; ; i++) {
      try { return await send(extra); } catch (e) {
        if (e && e.reasonedOut && entry.noThinking && !extra && !(signal && signal.aborted)) {
          extra = entry.noThinking;
          if (onRetry) onRetry(`${entry.label} spent its whole output on reasoning; trying once more with thinking off`);
          i--; // not an overload: keep those waits
          continue;
        }
        if (!e || !(e.overloaded || e.retryable) || i >= overloadWaits.length || (signal && signal.aborted)) throw e;
        if (onRetry) onRetry(`${entry.label} ${e.overloaded ? 'is overloaded' : /stalled/.test(e.message) ? 'stream stalled' : `had a server error (HTTP ${e.status})`}; trying again in ${Math.round(overloadWaits[i] / 1000)}s`);
        await sleep(overloadWaits[i], signal);
      }
    }
  };
  return entry.serial ? queue.run(entry.id, sendWithRetry) : sendWithRetry();
}

/** Env key or Electron safeStorage-backed keychain file. The key is never returned in status. */
/** The configured worker list plus any registry provider it does not name yet (off until a key is added). */
const withApiWorkers = (workers) => [...workers, ...API_WORKERS.filter((e) => !workers.some((w) => w.id === e.id)).map((e) => ({
  id: e.id, label: e.label, launch: { command: e.id, args: [] }, model: e.defaultModel, completion: 'idle', strengths: ['Free read-only'], enabled: false,
}))];

/** fallback: another key this provider can use when none of its own is stored (Gemini reuses the image key). */
function createApiKeyStore({ entry, file, safeStorage, env = process.env, fs: fileSystem = fs, fallback = null } = {}) {
  if (!entry) throw new Error('missing API worker entry');
  const envKey = () => {
    const value = entry.secretName ? env[entry.secretName] : null;
    return typeof value === 'string' && value ? value : null;
  };
  const readStored = () => {
    try {
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
      const j = JSON.parse(fileSystem.readFileSync(file, 'utf8'));
      if (!j || typeof j.enc !== 'string') return null;
      return safeStorage.decryptString(Buffer.from(j.enc, 'base64'));
    } catch { return null; }
  };
  const borrowed = () => { try { const k = fallback ? fallback() : null; return typeof k === 'string' && k ? k : null; } catch { return null; } };
  return {
    get: () => envKey() || readStored() || borrowed(),
    source: () => (envKey() ? 'env' : readStored() ? 'keychain' : borrowed() ? 'image key' : null),
    status() {
      const key = this.get();
      return { configured: !!key, source: this.source(), last4: key ? key.slice(-4) : null };
    },
    set(value) {
      if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error(`${entry.label} API key must be 1-512 characters`);
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) throw new Error(`Secure storage (OS encryption) is unavailable; the ${entry.label} key was not saved.`);
      fileSystem.mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, JSON.stringify({ enc: safeStorage.encryptString(value.trim()).toString('base64') }), fileSystem);
      return this.status();
    },
    clear() {
      try { fileSystem.rmSync(file, { force: true }); } catch { /* best effort */ }
      return this.status();
    },
  };
}

module.exports = {
  API_WORKERS, API_WORKER_IDS, ALIBABA_WARNING, recognizeKey, freeLlmApiPort, withApiWorkers, OPENAI_RATE_HEADERS,
  apiWorker, isApiWorker, apiChat, rateSnapshot, parseRateHeaders, createSerialQueue, createApiKeyStore,
};

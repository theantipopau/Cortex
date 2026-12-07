'use strict';
const { writeFileAtomic } = require('./home-assistant');
const fs = require('node:fs');
const path = require('node:path');
const { isAuthError } = require('./api-auth');
const { rateLimitInfo } = require('./rate-limit');
const { withTimeout } = require('./with-timeout');

// Verified against https://console.groq.com/docs/rate-limits on 2026-11-02:
// request headers are RPD, token headers are TPM, and 429 sets retry-after.
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS = Object.freeze(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
const GROQ_FAST_MODEL = 'openai/gpt-oss-20b';
const MAX_SUMMARY = 1200;

const HEADERS = Object.freeze({
  requestsLimit: 'x-ratelimit-limit-requests',
  requestsLeft: 'x-ratelimit-remaining-requests',
  requestsReset: 'x-ratelimit-reset-requests',
  tokensLimit: 'x-ratelimit-limit-tokens',
  tokensLeft: 'x-ratelimit-remaining-tokens',
  tokensReset: 'x-ratelimit-reset-tokens',
});

const r1 = (n) => Math.round(Number(n) * 10) / 10;

function header(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const found = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return found ? headers[found] : null;
}

// Groq's reset values are Go-style durations: 7.66s, 2m59.56s, 1h2m3s.
function resetAt(value, at = Date.now()) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(at + value * 1000).toISOString();
  const s = String(value).trim();
  if (!s) return null;
  const m = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s);
  if (!m || !(m[1] || m[2] || m[3] || m[4])) return null;
  const seconds = Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
  return new Date(at + seconds * 1000).toISOString();
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function parseGroqHeaders(headers, at = Date.now()) {
  const out = {};
  for (const [key, headerName] of Object.entries(HEADERS)) {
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

// Two windows, because requests use RPD and tokens use TPM. The UI picks the
// one closest to its limit; neither value is inferred when a header is missing.
function groqSnapshot(headers, at = Date.now()) {
  const h = parseGroqHeaders(headers, at);
  if (!h) return null;
  const windows = [];
  if (h.requestsLimit !== undefined && h.requestsLeft !== undefined) {
    const limit = h.requestsLimit;
    const left = Math.min(limit, h.requestsLeft);
    windows.push({
      label: 'Groq · requests today', unit: 'req',
      used: r1(limit - left), limit: r1(limit),
      percentUsed: limit > 0 ? r1(((limit - left) / limit) * 100) : null,
      ...(h.requestsReset ? { resetsAt: h.requestsReset } : { resetsAt: null }),
    });
  }
  if (h.tokensLimit !== undefined && h.tokensLeft !== undefined) {
    const limit = h.tokensLimit;
    const left = Math.min(limit, h.tokensLeft);
    windows.push({
      label: 'Groq · tokens this minute', unit: 'tok',
      used: r1(limit - left), limit: r1(limit),
      percentUsed: limit > 0 ? r1(((limit - left) / limit) * 100) : null,
      ...(h.tokensReset ? { resetsAt: h.tokensReset } : { resetsAt: null }),
    });
  }
  if (!windows.length) return null;
  return { source: 'groq-usage', health: 'ok', at, data: { windows, capturedAt: new Date(at).toISOString() } };
}

async function groqChat({ key, model = GROQ_DEFAULT_MODEL, messages, signal, fetch = globalThis.fetch, at = Date.now() }) {
  if (!key) throw new Error('GROQ_API_KEY is not configured');
  if (!GROQ_MODELS.includes(model)) throw new Error(`unknown Groq model: ${model}`);
  const body = { model, messages, n: 1 };
  const r = await fetch(GROQ_URL, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const snapshot = groqSnapshot(r.headers, at);
  if (r.status === 429) {
    const e = new Error('groq rate limit (429): cooling down');
    if (snapshot) e.snapshot = snapshot;
    e.rateLimit = await rateLimitInfo(r, at);
    throw e;
  }
  if (!r.ok) {
    // 3.1.7 (R5): name the provider's reason (a 413 says which limit); an HTML body gives the bare status.
    let said = '';
    try { const err = JSON.parse(await r.text()).error; said = String((err && err.message) || '').split(key).join('[key]').replace(/\s+/g, ' ').trim().slice(0, 200); } catch { /* not JSON */ }
    const e = new Error(`groq HTTP ${r.status}${said ? `: ${said}` : ''}`);
    if (snapshot) e.snapshot = snapshot;
    throw e;
  }
  const j = await r.json();
  const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('groq returned an empty response');
  const u = (j && j.usage) || {};
  return {
    text,
    snapshot,
    usage: {
      ...(Number.isFinite(u.prompt_tokens) ? { inputTokens: u.prompt_tokens } : {}),
      ...(Number.isFinite(u.completion_tokens) ? { outputTokens: u.completion_tokens } : {}),
      ...(Number.isFinite(u.total_tokens) ? { totalTokens: u.total_tokens } : {}),
    },
  };
}

const GROQ_PROBE_MODEL = GROQ_FAST_MODEL;
const GROQ_PROBE_FIRST_MS = 5000;
const GROQ_PROBE_EVERY_MS = 30 * 60 * 1000;
const GROQ_PROBE_TIMEOUT_MS = 10000;

/** One-token request whose only useful output is the rate-limit headers. */
async function probeGroqUsage({ key, signal, fetch = globalThis.fetch, at = Date.now() }) {
  if (!key) throw new Error('GROQ_API_KEY is not configured');
  const r = await fetch(GROQ_URL, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: GROQ_PROBE_MODEL,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      temperature: 0,
    }),
    signal,
  });
  if (r.status === 401 || r.status === 403) throw new Error(`groq HTTP ${r.status}`);
  const snapshot = groqSnapshot(r.headers, at);
  if (snapshot) return snapshot;
  throw new Error(`groq usage probe failed (HTTP ${r.status})`);
}

/**
 * Tiny startup + 30-minute Groq request. It reuses the job runner's cooldown and
 * the normal snapshot emitter, and never runs without a configured key.
 */
function createGroqUsageProbe({
  getKey, getSettings = () => ({}), coolingUntil = () => 0, emit, auth = null,
  fetch = globalThis.fetch, now = Date.now, timeoutMs = GROQ_PROBE_TIMEOUT_MS,
  timers = { setTimeout, clearTimeout }, firstMs = GROQ_PROBE_FIRST_MS, everyMs = GROQ_PROBE_EVERY_MS,
} = {}) {
  const { setTimeout: later, clearTimeout: cancel } = timers;
  let timer = null; let stopped = false; let running = false;
  const enabled = () => !!getKey() && (getSettings() || {}).usageProbe !== false;
  async function runOnce() {
    if (stopped || running || !enabled()) return false;
    if ((coolingUntil() || 0) > now()) return false;
    running = true;
    try {
      const ctl = new AbortController();
      const snapshot = await withTimeout(probeGroqUsage({ key: getKey(), signal: ctl.signal, fetch, at: now() }), {
        timeoutMs, message: 'groq usage probe timeout', onTimeout: () => ctl.abort(),
      });
      if (auth) auth.clear('groq');
      if (!stopped && snapshot) emit(snapshot);
      return !!snapshot;
    } catch (e) {
      if (auth && isAuthError(e?.message)) auth.mark('groq', { source: 'probe', error: e.message });
      return false;
    } finally { running = false; }
  }
  return {
    runOnce,
    start() {
      const tick = (ms) => { timer = later(() => { void runOnce(); tick(everyMs); }, ms); };
      tick(firstMs);
    },
    stop() { stopped = true; cancel(timer); },
  };
}

/** Env key or Electron safeStorage-backed keychain file. The key is never returned in status. */
function createGroqKeyStore({ file, safeStorage, env = process.env, fs: fileSystem = fs } = {}) {
  const envKey = () => (typeof env.GROQ_API_KEY === 'string' && env.GROQ_API_KEY ? env.GROQ_API_KEY : null);
  const readStored = () => {
    try {
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
      const j = JSON.parse(fileSystem.readFileSync(file, 'utf8'));
      if (!j || typeof j.enc !== 'string') return null;
      return safeStorage.decryptString(Buffer.from(j.enc, 'base64'));
    } catch { return null; }
  };
  return {
    get: () => envKey() || readStored(),
    source: () => (envKey() ? 'env' : readStored() ? 'keychain' : null),
    status() {
      const key = this.get();
      return { configured: !!key, source: this.source(), last4: key ? key.slice(-4) : null };
    },
    set(value) {
      if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error('Groq API key must be 1-512 characters');
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) throw new Error('Secure storage (OS encryption) is unavailable; the Groq key was not saved.');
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

/** Shortens a job report with gpt-oss-20b. Any failure, timeout, missing key or
 *  disabled toggle returns the original text. */
// local: { available(): bool, chat(messages, { signal }): Promise<string> } (llama-server on this PC) is tried first: free and private.
function createGroqSummarizer({ getKey, getSettings = () => ({}), fetch = globalThis.fetch, timeoutMs = 2500, localTimeoutMs = 10000, at = Date.now, local = null } = {}) {
  const settings = () => {
    const s = getSettings() || {};
    return { enabled: s.enabled !== false };
  };
  const localUp = () => { try { return !!(local && local.available()); } catch { return false; } };
  const enabled = () => { const s = settings(); return s.enabled && (!!getKey() || localUp()); };
  const PROMPT = `Shorten the following job report to ${MAX_SUMMARY} characters or fewer. Keep facts, file names, errors and next actions. Return only the shortened report.`;
  return {
    enabled,
    async summarize(text) {
      const original = String(text == null ? '' : text);
      if (!original.trim()) return original;
      // Nothing to shorten: 30 Nov, the model was handed "copilot returned an empty response" and
      // replied "please paste the report", which then replaced the real error.
      if (original.length <= MAX_SUMMARY) return original;
      const s = settings();
      if (!s.enabled) return original;
      if (localUp()) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), localTimeoutMs);
        try {
          const text = String(await local.chat([{ role: 'system', content: PROMPT }, { role: 'user', content: original.slice(0, 12000) }], { signal: ctl.signal }) || '').trim();
          if (text) return text.slice(0, MAX_SUMMARY);
        } catch { /* fall through to Groq */ } finally { clearTimeout(timer); }
      }
      const key = getKey();
      if (!key) return original;
      const ctl = new AbortController();
      let timer = null;
      try {
        const run = groqChat({
          key, model: GROQ_FAST_MODEL, signal: ctl.signal, fetch, at: at(),
          messages: [
            { role: 'system', content: PROMPT },
            { role: 'user', content: original },
          ],
        });
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('groq summary timeout')); }, timeoutMs); });
        try {
          const r = await Promise.race([run, timeout]);
          return String(r.text || '').trim().slice(0, MAX_SUMMARY) || original;
        } finally { if (timer) clearTimeout(timer); }
      } catch { return original; }
    },
    async forJob(job, projectPath) {
      if (!job) return '';
      const text = job.summary || job.error || job.lastLine || '';
      return this.summarize(text, { projectPath, task: job.task });
    },
  };
}

module.exports = {
  GROQ_URL, GROQ_MODELS, GROQ_DEFAULT_MODEL, GROQ_FAST_MODEL, MAX_SUMMARY,
  HEADERS, GROQ_PROBE_MODEL, GROQ_PROBE_TIMEOUT_MS, parseGroqHeaders, groqSnapshot, groqChat, probeGroqUsage, createGroqUsageProbe,
  createGroqKeyStore, createGroqSummarizer, resetAt,
};

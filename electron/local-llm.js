'use strict';
const nodeFs = require('node:fs');
const { fileStore, probe, isHttpUrl, normalize, hostOf, defaultSchedule } = require('./home-assistant');

const DEFAULT_URL = 'http://127.0.0.1:8080';

function isLocalHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '[::1]') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function validateLlmUrl(v) {
  if (!isHttpUrl(v)) throw new Error('URL must start with http:// or https://');
  if (!isLocalHost(new URL(v).hostname)) throw new Error('Host must be localhost or a private LAN address');
  return normalize(v);
}

const validOrNull = (v) => { try { return validateLlmUrl(v); } catch { return null; } };

/** Plain JSON store in userData; the base URL is not a secret. */
function createJsonStore({ file, fs = nodeFs }) { return fileStore({ file, fs }); }

/** store: { get(): {url}|null, set(v|null) }. Probes llama-server's GET /health. */
function createLocalLlm({
  store, fetch = globalThis.fetch, intervalMs = 30000, emit, schedule = defaultSchedule,
  setTimeoutFn, clearTimeoutFn, now = Date.now,
}) {
  let current = 'off';
  let host = null;
  let cancel = null;
  let gen = 0; // bumped by configure/clear so an older in-flight probe cannot overwrite a newer result
  const configured = () => { const c = store.get(); return c && validOrNull(c.url); };
  const info = () => ({ status: current, host, url: configured() || null });

  async function check() {
    const g = gen;
    const url = configured();
    const base = url || DEFAULT_URL;
    const nextHost = hostOf(base);
    const code = await probe(fetch, `${base}/health`, {}, { setTimeoutFn, clearTimeoutFn });
    if (g !== gen) return { status: current, host };
    host = nextHost;
    if (code === 200) current = 'connected';
    else if (code === 503) current = 'loading';
    else current = url ? 'unreachable' : 'off';
    try { emit('snapshot', {
      source: 'local-llm', health: current === 'connected' ? 'ok' : current === 'off' ? 'no-data' : 'degraded',
      at: now(), data: { status: current, host },
    }); } catch { /* emit must not break probing */ }
    return { status: current, host };
  }

  return {
    status: () => current,
    info,
    check,
    async configure({ url } = {}) {
      store.set({ url: validateLlmUrl(url) });
      gen++;
      return check();
    },
    async clear() { store.set(null); gen++; return check(); },
    async start() { await check(); cancel = schedule(() => { check().catch(() => {}); }, intervalMs); },
    stop() { if (cancel) cancel(); cancel = null; },
  };
}

/**
 * One chat call to llama-server (OpenAI-compatible). A router (several models) refuses a request
 * without a model name, so the loaded one is picked. Qwen3 thinking is turned off and <think> stripped.
 */
async function localChat({ base, fetch = globalThis.fetch, messages, maxTokens = 1500, signal }) {
  let model;
  try {
    const m = await fetch(`${base}/v1/models`, { redirect: 'error', signal });
    const list = (m.ok && (await m.json()).data) || [];
    const pick = list.find((x) => x && x.status && x.status.value === 'loaded') || list[0];
    if (pick && typeof pick.id === 'string') model = pick.id;
  } catch (e) { if (signal && signal.aborted) throw e; /* single-model server: no name needed */ }
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', redirect: 'error', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(model ? { model } : {}), messages, n: 1, max_tokens: maxTokens, chat_template_kwargs: { enable_thinking: false } }),
  });
  if (!r.ok) {
    let detail = '';
    try { const j = await r.json(); detail = (j && j.error && j.error.message) || ''; } catch { /* no body */ }
    throw new Error(`local-llm HTTP ${r.status}${detail ? `: ${String(detail).slice(0, 200)}` : ''}`);
  }
  const j = await r.json();
  const raw = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  return { text: String(raw || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim(), usage: (j && j.usage) || {}, model: model || null };
}

module.exports = { createLocalLlm, validateLlmUrl, createJsonStore, localChat };

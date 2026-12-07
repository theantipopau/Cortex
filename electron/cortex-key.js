'use strict';

// Optional API keys for CLI agents, per provider. With no key saved, each CLI uses
// its own login (a subscription). With a key, the Cortex pane (when that engine is
// active) and, when ticked, that provider's worker jobs start with the key in their
// environment and bill the API account:
// - anthropic: ANTHROPIC_API_KEY, or ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN for a gateway
// - openai: CODEX_API_KEY (Codex CLI reads it; `codex login` is left untouched)
// The key is checked once before it is saved, lives only in safeStorage (store),
// and is never logged, emitted or returned: status shows the last 4.
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;
const TOKEN_RE = /^\S{20,400}$/;

const PROVIDERS = {
  anthropic: {
    label: 'Anthropic', keyRe: KEY_RE, keyHint: 'it starts with sk-ant-', base: 'https://api.anthropic.com', gateway: true,
    headers: (k, gw) => (gw ? { authorization: `Bearer ${k}`, 'anthropic-version': '2023-06-01' } : { 'x-api-key': k, 'anthropic-version': '2023-06-01' }),
    env: (k, gw) => (gw ? { ANTHROPIC_BASE_URL: gw, ANTHROPIC_AUTH_TOKEN: k } : { ANTHROPIC_API_KEY: k }),
  },
  openai: {
    label: 'OpenAI', keyRe: /^sk-[A-Za-z0-9_-]{20,}$/, keyHint: 'it starts with sk-', base: 'https://api.openai.com', gateway: false,
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    env: (k) => ({ CODEX_API_KEY: k }),
  },
};

function normalizeBase(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let url;
  try { url = new URL(s); } catch { return null; }
  // https only, except a gateway on this machine
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return s;
}

function createCortexKey({ store, settings, fetch = globalThis.fetch, timeoutMs = 15000, provider = 'anthropic' }) {
  const P = PROVIDERS[provider];
  if (!P) throw new Error(`unknown provider ${provider}`);
  const key = () => { try { const v = store.get(); return v && v.token ? v.token : null; } catch { return null; } };
  const opts = () => { try { return { workers: false, baseUrl: '', ...(settings ? settings.get() || {} : {}) }; } catch { return { workers: false, baseUrl: '' }; } };
  const status = () => { const k = key(); const o = opts(); return { configured: !!k, last4: k ? k.slice(-4) : null, workers: !!o.workers, baseUrl: (P.gateway && o.baseUrl) || null }; };

  async function verify(k, gw) {
    const who = gw ? 'The gateway' : P.label;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let r;
    try {
      r = await fetch(`${gw || P.base}/v1/models?limit=1`, { headers: P.headers(k, gw), signal: ctl.signal });
    } catch { throw new Error(`Could not reach ${gw ? 'the gateway' : P.label} to check the key (offline or timed out); it was not saved.`); } finally { clearTimeout(timer); }
    if (r.status === 401 || r.status === 403) throw new Error(`${who} rejected this key (HTTP ${r.status}); it was not saved.`);
    // A gateway may not list models; reaching it without an auth error is enough.
    if (!r.ok && !(gw && r.status === 404)) throw new Error(`${who} answered HTTP ${r.status}; the key was not saved. Try again shortly.`);
  }

  /** Env for a CLI process. who: 'cortex' or 'worker'. Empty means the CLI's own login. */
  function env(who) {
    const k = key();
    if (!k) return {};
    const o = opts();
    if (who === 'worker' && !o.workers) return {};
    return P.env(k, P.gateway ? o.baseUrl : '');
  }

  return {
    status,
    env,
    /** The key, or null. Prefer env(). */
    get: key,
    async configure(input, { baseUrl } = {}) {
      const k = String(input || '').trim();
      const gw = P.gateway ? normalizeBase(baseUrl) : '';
      if (gw === null) return { error: 'The gateway URL must be https (or http on localhost), with no user, query or fragment.' };
      if (!(gw ? TOKEN_RE : P.keyRe).test(k)) return { error: gw ? 'The gateway token looks wrong (20 or more characters, no spaces).' : `That does not look like an ${P.label} API key (${P.keyHint}).` };
      try { await verify(k, gw); } catch (e) { return { error: e.message }; }
      try { store.set({ url: '', token: k }); } catch (e) { return { error: e.message }; }
      if (settings) settings.set({ ...opts(), baseUrl: gw });
      return status();
    },
    setWorkers(on) { if (settings) settings.set({ ...opts(), workers: on === true }); return status(); },
    clear() { store.set(null); if (settings) settings.set({ ...opts(), baseUrl: '' }); return status(); },
  };
}

module.exports = { createCortexKey, KEY_RE, normalizeBase, PROVIDERS };

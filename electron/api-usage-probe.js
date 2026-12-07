'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');
const { apiChat } = require('./api-workers');
const { withTimeout } = require('./with-timeout');

const DAY_MS = 24 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 15000;
const ZAI_MODELS = Object.freeze(['glm-4.7-flash', 'glm-4.5-flash', 'glm-4.6v-flash']);

/**
 * Z.AI's quota headers are only visible on a real completion. Probe each model
 * once, sequentially, and keep the confirmed model ids plus every header the
 * provider actually returned. A key with no headers is still a healthy key;
 * it is recorded as "key ok, no quota data" instead of being retried in a loop.
 */
function createApiUsageProbe({
  file, getKey, emit, now = Date.now, fs = fsDefault, chat = apiChat, models = ZAI_MODELS, auth = null,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  let running = null;
  let lastAt = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    lastAt = Number.isFinite(saved?.at) ? saved.at : 0;
    if (saved?.keyOk === false) {
      auth?.mark('zai', { status: null, source: 'probe', at: lastAt, error: saved.error || null });
    }
  } catch { /* first probe */ }

  const persist = (record) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    } catch { /* cache only */ }
  };

  const runOnce = ({ force = false } = {}) => {
    const key = typeof getKey === 'function' ? getKey() : null;
    if (!key) return Promise.resolve({ skipped: 'no key' });
    if (!force && lastAt && now() - lastAt < DAY_MS) return Promise.resolve({ skipped: 'checked today' });
    // A forced probe after a key change must run after any in-flight probe, or
    // that older request could re-mark the worker as failed after we cleared it.
    if (running) return force ? running.then(() => runOnce({ force }), () => runOnce({ force })) : running;
    running = (async () => {
      const confirmed = [];
      const headers = [];
      let lastSnapshot = null;
      for (const model of models) {
        try {
          const ctl = new AbortController();
          const r = await withTimeout(chat({
            id: 'zai', key, model, signal: ctl.signal,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
          }), { timeoutMs, message: 'zai usage probe timeout', onTimeout: () => ctl.abort() });
          confirmed.push({ model, id: r.id ?? null });
          if (r.snapshot) { lastSnapshot = r.snapshot; headers.push({ model, snapshot: r.snapshot.data || null }); }
        } catch (e) {
          if (e?.snapshot) { lastSnapshot = e.snapshot; headers.push({ model, snapshot: e.snapshot.data || null }); }
          confirmed.push({ model, id: null, error: String(e?.message || e).slice(0, 200) });
        }
      }
      const at = now();
      // A 401/403 is not "no headers": the key itself was rejected. Never label
      // an unauthorised key as healthy just because the provider sent no quota data.
      const authError = confirmed.find((x) => / HTTP (401|403)$/.test(String(x.error || '')));
      const keyOk = !authError;
      if (authError) auth?.mark('zai', { source: 'probe', at, error: authError.error });
      else if (confirmed.some((x) => !x.error)) auth?.clear('zai');
      const record = { at, confirmed, headers, keyOk, noQuotaData: keyOk && !lastSnapshot, ...(authError ? { error: authError.error } : {}) };
      persist(record);
      lastAt = at;
      if (lastSnapshot) {
        emit({ ...lastSnapshot, at, data: { ...(lastSnapshot.data || {}), confirmedModels: confirmed } });
      } else {
        emit({
          source: 'zai-usage', health: keyOk ? 'ok' : 'error', at,
          data: { windows: [], keyOk, noQuotaData: keyOk, confirmedModels: confirmed, ...(authError ? { error: authError.error } : {}) },
        });
      }
      return record;
    })().finally(() => { running = null; });
    return running;
  };

  return { runOnce, get lastAt() { return lastAt; } };
}

module.exports = { createApiUsageProbe, ZAI_MODELS, DAY_MS };

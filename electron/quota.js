'use strict';
const { API_WORKER_IDS } = require('./api-workers');

// Last usage reading per worker, derived from the snapshots the collectors already produce.
// Advisory only: a reading can be old, and `expired` marks a window whose resetsAt has passed.

const SOURCES = {
  claude: ['claude-pane-usage', 'claude-usage'],
  antigravity: ['antigravity-usage', 'antigravity'],
  codex: ['codex-usage'],
  freebuff: ['freebuff-balance', 'freebuff-usage'],
};
const r1 = (n) => Math.round(Number(n) * 10) / 10;
const clampPct = (n) => Math.min(100, Math.max(0, r1(n)));
const windowsOf = (s) => (s && s.data && Array.isArray(s.data.windows) ? s.data.windows : []);

function quotaFromSnapshots(snapshots, { now = Date.now } = {}) {
  const latest = new Map();
  for (const s of snapshots || []) if (s && typeof s.source === 'string') latest.set(s.source, s);

  // freshest matching window across the accepted sources
  const pick = (sources, test) => {
    let best = null;
    for (const src of sources) {
      const s = latest.get(src);
      if (!s) continue;
      const w = windowsOf(s).find((x) => x && typeof x.label === 'string' && test(x));
      const at = Number.isFinite(s.at) ? s.at : 0;
      if (w && (!best || at > best.at)) best = { w, at: at || null };
    }
    return best;
  };
  const meta = (hit) => ({
    ...(hit.at ? { at: new Date(hit.at).toISOString() } : {}),
    ...(hit.w.resetsAt ? { resetsAt: hit.w.resetsAt } : {}),
  });
  const expired = (hit) => !!(hit.w.resetsAt && Date.parse(hit.w.resetsAt) <= now());
  const pct = (hit) => {
    const usedPct = clampPct(hit.w.percentUsed);
    return {
      unit: '%', usedPct, leftPct: r1(100 - usedPct), ...meta(hit),
      ...(expired(hit) ? { expired: true } : {}),
      ...(usedPct >= 95 && !expired(hit) ? { low: true } : {}),
    };
  };
  // secondary windows carry only the reading, not the top-level bookkeeping
  const pctOnly = (w) => {
    const usedPct = clampPct(w.percentUsed);
    return { usedPct, leftPct: r1(100 - usedPct), ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}), ...(usedPct >= 95 ? { low: true } : {}) };
  };

  const out = {};
  const week = pick(SOURCES.claude, (w) => /week/i.test(w.label) && Number.isFinite(w.percentUsed));
  if (week) {
    const q = { ...pct(week), shared: true };
    const session = pick(SOURCES.claude, (w) => /session|5-hour/i.test(w.label) && Number.isFinite(w.percentUsed));
    if (session) q.session = pctOnly(session.w);
    out.claude = q;
    out['claude-sonnet'] = { ...q }; // one shared weekly quota, separate objects
    out['claude-haiku'] = { ...q };
  }
  const cx = pick(SOURCES.codex, (w) => Number.isFinite(w.percentUsed));
  if (cx) out.codex = { ...pct(cx), window: cx.w.label };
  const ag = pick(SOURCES.antigravity, (w) => /gemini/i.test(w.label) && Number.isFinite(w.percentUsed));
  if (ag) {
    const q = pct(ag);
    const gpt = pick(SOURCES.antigravity, (w) => /claude|gpt/i.test(w.label) && Number.isFinite(w.percentUsed));
    if (gpt) q.claudeGpt = pctOnly(gpt.w);
    out.antigravity = q;
  }
  const fbValid = (w) => Number.isFinite(w.limit) && Number.isFinite(w.used) && w.limit >= 0;
  const fb = pick(['freebuff-balance'], fbValid) || pick(['freebuff-usage'], fbValid);
  if (fb) {
    const unit = String(fb.w.unit || 'h').trim();
    const limit = Math.max(0, r1(fb.w.limit));
    const used = Math.min(limit, Math.max(0, r1(fb.w.used)));
    const left = r1(limit - used);
    out.freebuff = {
      unit,
      ...(unit === 'h'
        ? { leftHours: left, limitHours: limit, usedHours: used }
        : { leftFreebucks: left, limitFreebucks: limit, usedFreebucks: used }),
      ...(limit > 0 ? { percentLeft: r1((left / limit) * 100) } : {}),
      ...meta(fb),
      ...(left <= (unit === 'h' ? 1 : 20) ? { low: true } : {}),
    };
  }
  // Groq headers describe RPD requests and TPM tokens; expose the window closest
  // to its limit. No value is estimated when a header was missing.
  const groqWins = windowsOf(latest.get('groq-usage')).filter((w) => w && typeof w.label === 'string' && Number.isFinite(w.percentUsed));
  const groq = groqWins.reduce((best, w) => (!best || w.percentUsed > best.percentUsed ? w : best), null);
  if (groq) out.groq = { ...pct({ w: groq, at: latest.get('groq-usage').at }), window: groq.label };
  // Z.AI, Alibaba and the other API workers publish no limits we can rely on: only observed headers count.
  for (const id of API_WORKER_IDS.filter((x) => x !== 'groq')) {
    const source = `${id}-usage`;
    const wins = windowsOf(latest.get(source)).filter((w) => w && typeof w.label === 'string' && Number.isFinite(w.percentUsed));
    const win = wins.reduce((best, w) => (!best || w.percentUsed > best.percentUsed ? w : best), null);
    if (win) out[id] = { ...pct({ w: win, at: latest.get(source).at }), window: win.label };
  }
  // Copilot exposes no monthly balance in CLI 1.0.105 JSON mode; say so rather than estimate.
  const cpWins = windowsOf(latest.get('copilot-usage')).filter((w) => w && typeof w.label === 'string' && Number.isFinite(w.percentUsed));
  if (cpWins.length) out.copilot = { ...pct({ w: cpWins[0], at: latest.get('copilot-usage').at }), window: cpWins[0].label };
  else out.copilot = { noUsageSource: true };
  return out;
}

module.exports = { quotaFromSnapshots };

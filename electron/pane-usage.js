'use strict';
const { parseAntigravityUsage, parseFreebuffUsage, parseClaudeUsage } = require('./usage-parse');

const SOURCES = {
  antigravity: { parse: parseAntigravityUsage, source: 'antigravity-usage' },
  freebuff: { parse: parseFreebuffUsage, source: 'freebuff-usage' },
  cortex: { parse: parseClaudeUsage, source: 'claude-pane-usage' },
  'claude-sonnet': { parse: parseClaudeUsage, source: 'claude-pane-usage' },
  'claude-haiku': { parse: parseClaudeUsage, source: 'claude-pane-usage' },
};

// Same values => same key; resetsAt only matters as null/non-null so ticking capture time doesn't re-emit.
const key = (ws) => JSON.stringify(ws.map((w) => ({ ...w, resetsAt: w.resetsAt !== null })));

function createPaneUsage({
  ptyManager, emit, now = Date.now, tailChars = 16384,
}) {
  const tails = new Map();
  const lastKey = new Map();
  const off = ptyManager.onData((paneId, chunk) => {
    const spec = SOURCES[paneId];
    if (!spec) return;
    const at = now();
    let tail = (tails.get(paneId) || '') + chunk;
    if (tail.length > tailChars) tail = tail.slice(tail.length - tailChars);
    tails.set(paneId, tail);
    const windows = spec.parse(tail, at);
    if (!windows) return; // keep last parsed
    const k = key(windows);
    if (k === lastKey.get(paneId)) return;
    lastKey.set(paneId, k);
    emit('snapshot', { source: spec.source, health: 'ok', at, data: { windows, capturedAt: new Date(at).toISOString() } });
  });
  return {
    stop() {
      if (typeof off === 'function') off();
    },
  };
}

module.exports = { createPaneUsage };

'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const NEWEST_FILES = 12;
const HEAD_BYTES = 16384;
const TAIL_BYTES = 262144;

async function readRange(file, start, length) {
  const h = await fs.open(file, 'r');
  try {
    const { bytesRead, buffer } = await h.read(Buffer.alloc(length), 0, length, start);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await h.close(); }
}

async function cortexSessionFile(projectRoot, home) {
  const dir = path.join(home, '.claude', 'projects', String(projectRoot).replace(/[^A-Za-z0-9]/g, '-'));
  let names;
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return null; }
  const files = await Promise.all(names.map(async (n) => {
    const file = path.join(dir, n);
    try { const s = await fs.stat(file); return { file, size: s.size, at: s.mtimeMs }; } catch { return null; }
  }));
  const newest = files.filter(Boolean).sort((a, b) => b.at - a.at).slice(0, NEWEST_FILES);
  for (const f of newest) {
    if (isCortexHead(await readRange(f.file, 0, HEAD_BYTES))) return f;
  }
  return null;
}

// The Cortex pane is the interactive CLI started with the name Cortex. A Claude Desktop (or worker) session
// in the same folder can carry the same title, so its entrypoint rules it out (3.2.1).
const isCortexHead = (head) => head.includes('"agentName":"Cortex"') && !/"entrypoint":"(?!cli")[a-z-]+"/.test(head);

const usageTotal = (line) => {
  const u = JSON.parse(line).message.usage;
  return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
};

/**
 * Tokens the newest Cortex turn carried, from Claude Code's own session log. Workers
 * share the folder, so the Cortex session is found by the name the pane is started with.
 */
async function readCortexContext(projectRoot, { home = os.homedir() } = {}) {
  const f = await cortexSessionFile(projectRoot, home);
  if (!f) return null;
  const lines = (await readRange(f.file, Math.max(0, f.size - TAIL_BYTES), Math.min(f.size, TAIL_BYTES))).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    try { return usageTotal(lines[i]); } catch { /* a line cut by the tail read, or another shape */ }
  }
  return null;
}

// Request-shape lines are ~200 KB each, so the last compaction can sit a few MB back.
const FLOOR_TAIL_BYTES = 4 * 1024 * 1024;

/**
 * 3.1.7 (R2): the context right after a compaction: the first call after the newest
 * compact_boundary. That is the fixed overhead (tools, prompt) plus the summary, the
 * lowest the reading can go. Null before any compaction or before the first call after it.
 */
async function readCortexFloor(projectRoot, { home = os.homedir() } = {}) {
  const f = await cortexSessionFile(projectRoot, home);
  if (!f) return null;
  const lines = (await readRange(f.file, Math.max(0, f.size - FLOOR_TAIL_BYTES), Math.min(f.size, FLOOR_TAIL_BYTES))).split('\n');
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes('"compact_boundary"')) { at = i; break; }
  if (at < 0) return null;
  for (let i = at + 1; i < lines.length; i++) {
    if (!lines[i].includes('"usage"')) continue;
    try { return usageTotal(lines[i]); } catch { /* another shape */ }
  }
  return null;
}

// 3.1.7 final review (I1): setContextTokens may compact, so the floor goes in first. Read in parallel, apply in order.
async function refreshCortexContext(projectRoot, engine, { readFloor = readCortexFloor, readContext = readCortexContext } = {}) {
  const [floor, tokens] = await Promise.all([readFloor(projectRoot).catch(() => null), readContext(projectRoot).catch(() => null)]);
  engine.setContextFloor(floor);
  engine.setContextTokens(tokens);
}

module.exports = { readCortexContext, readCortexFloor, refreshCortexContext };

/**
 * Running totals for the Cortex session: API calls and tokens re-read from
 * cache. Every call re-reads the whole context, so these show what a run cost.
 * Reads only the bytes added since the last call.
 */
// Cortex's own Claude subagents: Claude Code keeps one meta file per subagent
// next to the session log. Only the metadata is read, never the transcripts.
async function readSubagents(sessionFile, limit = 6) {
  const dir = path.join(sessionFile.replace(/\.jsonl$/, ''), 'subagents');
  let names;
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith('.meta.json')); } catch { return []; }
  const rows = await Promise.all(names.map(async (n) => {
    try {
      const f = path.join(dir, n);
      const [st, raw] = await Promise.all([fs.stat(f), fs.readFile(f, 'utf8')]);
      const m = JSON.parse(raw);
      return { id: n.replace(/\.meta\.json$/, '').slice(0, 40), type: String(m.agentType || 'agent').slice(0, 40), description: String(m.description || '').slice(0, 120), finished: m.finished === true, at: st.mtimeMs };
    } catch { return null; }
  }));
  return rows.filter(Boolean).sort((a, b) => b.at - a.at).slice(0, limit);
}

function createCortexMeter({ home = os.homedir() } = {}) {
  let file = null;
  let offset = 0;
  let carry = '';
  const seen = new Set();
  let calls = 0;
  let cacheRead = 0;
  async function findFile(projectRoot) {
    const dir = path.join(home, '.claude', 'projects', String(projectRoot).replace(/[^A-Za-z0-9]/g, '-'));
    let names;
    try { names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return null; }
    const files = (await Promise.all(names.map(async (n) => {
      const f = path.join(dir, n);
      try { const s = await fs.stat(f); return { f, at: s.mtimeMs }; } catch { return null; }
    }))).filter(Boolean).sort((a, b) => b.at - a.at).slice(0, NEWEST_FILES);
    for (const x of files) if (isCortexHead(await readRange(x.f, 0, HEAD_BYTES))) return x.f;
    return null;
  }
  async function read(projectRoot) {
    const f = await findFile(projectRoot);
    if (!f) return null;
    if (f !== file) { file = f; offset = 0; carry = ''; seen.clear(); calls = 0; cacheRead = 0; }
    const size = (await fs.stat(f)).size;
    if (size > offset) {
      const text = carry + await readRange(f, offset, size - offset);
      offset = size;
      const lines = text.split('\n');
      carry = lines.pop() || '';
      for (const line of lines) {
        if (!line.includes('"usage"')) continue;
        try {
          const e = JSON.parse(line);
          const id = e.message && e.message.id;
          const u = e.message && e.message.usage;
          if (e.type !== 'assistant' || !u || !id || seen.has(id)) continue;
          seen.add(id);
          calls += 1;
          cacheRead += u.cache_read_input_tokens || 0;
        } catch { /* a partial or foreign line */ }
      }
    }
    return { calls, cacheRead, subagents: await readSubagents(f) };
  }
  return { read };
}

module.exports.createCortexMeter = createCortexMeter;

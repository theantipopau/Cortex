'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

// Which transcript in a project's folder belongs to the Cortex pane: the interactive CLI ("entrypoint":"cli")
// started with the name Cortex. Worker jobs ("sdk-cli") share the folder, and a Claude Desktop session there can
// carry the same title. One finder for the chat, the context reading and the meter (3.2.2: they had disagreed).
const HEADS = [64 * 1024, 1024 * 1024, 4 * 1024 * 1024]; // read this much, then more only while undecided

/** Claude Code's project folder name for a working directory: every non-alphanumeric character becomes "-". */
const projectSlug = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, '-');

function readHead(file, fs, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

function createSessionFinder({ fs = nodeFs } = {}) {
  const kinds = new Map(); // file -> { kind, size }; size null: settled for good, else look again when it grows

  /** 'cortex', 'named' (called Cortex, no entrypoint yet), the entrypoint of any other session, or null. */
  function kindOf(f, size) {
    const hit = kinds.get(f);
    if (hit && (hit.size === null || hit.size === size)) return hit.kind;
    let kind = null; let settled = false;
    for (const bytes of HEADS) {
      const text = readHead(f, fs, Math.min(bytes, size));
      const m = /"entrypoint":"([a-z-]+)"/.exec(text);
      const named = text.includes('"agentName":"Cortex"');
      kind = m ? (m[1] === 'cli' && named ? 'cortex' : m[1]) : named ? 'named' : null;
      settled = !!m;
      if (m || size <= bytes) break;
      if (bytes === HEADS[HEADS.length - 1]) { kind = null; settled = true; } // 4 MB without an entrypoint: not the pane
    }
    kinds.set(f, { kind, size: settled ? null : size });
    if (kinds.size > 5000) kinds.delete(kinds.keys().next().value);
    return kind;
  }

  /** A project's transcripts, newest first. */
  function transcripts(home, cwd) {
    const dir = path.join(home, '.claude', 'projects', projectSlug(cwd));
    let names;
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { return []; }
    return names.map((n) => { const f = path.join(dir, n); try { const s = fs.statSync(f); return { f, m: s.mtimeMs, size: s.size }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.m - a.m);
  }

  return { kindOf, transcripts };
}

module.exports = { createSessionFinder, projectSlug, readHead };

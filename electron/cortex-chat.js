'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// The Cortex chat view reads Claude Code's own session transcript (~/.claude/projects/<cwd slug>/*.jsonl)
// for the Cortex pane. Worker jobs write transcripts in the same folder, but they run headless
// ("entrypoint":"sdk-cli"); the Cortex pane is the interactive CLI ("entrypoint":"cli").
const MAX_MESSAGES = 200;
const SCAN_BYTES = 4 * 1024 * 1024;
const MAX_FILE = 16 * 1024 * 1024; // the chat shows 200 messages; a bigger transcript is read from its last 16 MB
const CORTEX_MODEL = /fable|opus|sonnet/i; // Cortex runs on Fable, Opus or Sonnet; workers on Haiku and others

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

const short = (v, n) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };

/** One line saying what a tool call did: the file, command or pattern, not the whole input. */
function toolLabel(name, input = {}) {
  const i = input || {};
  // A delegate call reads as "worker (mode): task", for the chat's job card.
  if (/delegate$/.test(String(name)) && i.task) return short(`${i.worker || '?'}${i.mode ? ` (${i.mode})` : ''}: ${String(i.task).replace(/\s+/g, ' ').trim()}`, 160);
  const target =i.file_path || i.path || i.command || i.pattern || i.url || i.query || i.description || i.prompt || '';
  return short(target ? String(target) : JSON.stringify(i), 160);
}

// 3.1.6 chat v2: the first n lines of a text and how many more there were, for small diffs in the chat.
const headLines = (v, n) => { const all = String(v ?? '').replace(/\r/g, '').split('\n'); return [all.slice(0, n).map((l) => short(l, 300)), Math.max(0, all.length - n)]; };
/** Just enough of a tool's input for the chat's tool rows: the path, a 12-line diff, or the command. */
function toolInput(name, input) {
  const i = input || {};
  const n = String(name);
  if (/^(Edit|MultiEdit)$/.test(n) && typeof i.old_string === 'string') {
    const [old, oldMore] = headLines(i.old_string, 12); const [nu, newMore] = headLines(i.new_string, 12);
    return { path: String(i.file_path || ''), old, oldMore, new: nu, newMore };
  }
  if (n === 'Write' && typeof i.content === 'string') { const [content, contentMore] = headLines(i.content, 12); return { path: String(i.file_path || ''), content, contentMore }; }
  if (/^(Bash|PowerShell)$/.test(n) && i.command) return { command: short(String(i.command), 2000) };
  const p = i.file_path || i.notebook_path || i.path;
  return p ? { path: String(p) } : undefined;
}
const resultHead = (t) => { const [lines, more] = headLines(t, 20); return `${lines.join('\n')}${more ? `\n+${more} more lines` : ''}`; };

function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && b.type === 'text' ? b.text : b && b.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
  return '';
}

/** Transcript lines -> chat messages: text, tool calls with their results, and app wake lines. */
function parseTranscript(text, state = { out: [], tools: new Map() }) {
  const { out, tools } = state;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain || (o.type !== 'user' && o.type !== 'assistant') || !o.message) continue;
    const at = o.timestamp ? Date.parse(o.timestamp) : null;
    const content = o.message.content;
    if (o.type === 'user') {
      // Claude Code writes its compaction summary as a user line: show one app line, not a long "user" message.
      if (o.isCompactSummary) {
        const raw = typeof content === 'string' ? content : (Array.isArray(content) ? content : []).map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
        out.push({ role: 'app', kind: 'compact', text: 'Context compacted', summary: raw.trim().slice(0, 4000), at });
        continue;
      }
      if (typeof content === 'string') {
        const t = content.trim();
        if (!t || /^<(command|local-command|system-reminder)/.test(t)) continue;
        out.push({ role: /^\[[a-z:-]+\]/i.test(t) ? 'app' : 'user', text: short(t, 4000), at });
        continue;
      }
      for (const b of Array.isArray(content) ? content : []) {
        if (b && b.type === 'tool_result' && tools.has(b.tool_use_id)) {
          const m = tools.get(b.tool_use_id);
          m.result = short(resultHead(resultText(b.content)), 1500); m.error = !!b.is_error;
        } else if (b && b.type === 'text' && b.text && !/^<(system-reminder|command)/.test(b.text.trim())) {
          out.push({ role: /^\[[a-z:-]+\]/i.test(b.text.trim()) ? 'app' : 'user', text: short(b.text.trim(), 4000), at });
        }
      }
      continue;
    }
    for (const b of Array.isArray(content) ? content : []) {
      if (b && b.type === 'text' && b.text && b.text.trim()) out.push({ role: 'cortex', text: short(b.text.trim(), 8000), at });
      else if (b && b.type === 'tool_use') {
        const m = { role: 'tool', name: String(b.name || 'tool').replace(/^mcp__cortex__/, ''), label: toolLabel(b.name, b.input), result: null, error: false, at };
        const input = toolInput(m.name, b.input); if (input) m.input = input;
        tools.set(b.id, m); out.push(m);
      }
    }
  }
  // Keep the running state bounded: old messages and their tool ids drop off.
  if (out.length > MAX_MESSAGES * 2) out.splice(0, out.length - MAX_MESSAGES);
  if (tools.size > 1000) for (const k of [...tools.keys()].slice(0, tools.size - 500)) tools.delete(k);
  return out.slice(-MAX_MESSAGES);
}

/** Bytes [from, to) of a file. */
function readRange(file, fs, from, to) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(to - from);
    const n = fs.readSync(fd, buf, 0, buf.length, from);
    return buf.subarray(0, n);
  } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/**
 * Parse the whole lines in buf into state. The unfinished tail stays as bytes, so a character
 * split across two reads is decoded whole next time; a tail that is already complete JSON is parsed now.
 */
function feed(buf, state) {
  let cut = buf.lastIndexOf(10);
  const tail = buf.subarray(cut + 1);
  if (tail.length) { try { JSON.parse(tail.toString('utf8')); cut = buf.length - 1; } catch { /* still being written */ } }
  const messages = parseTranscript(buf.subarray(0, cut + 1).toString('utf8'), state);
  return { messages, rest: Buffer.from(buf.subarray(cut + 1)) };
}

/** A transcript, or only its last maxBytes from the first whole line on: long sessions pass 64 MB. */
function readTail(file, fs, size, maxBytes) {
  if (size <= maxBytes) return fs.readFileSync(file);
  const buf = readRange(file, fs, size - maxBytes, size);
  return buf.subarray(buf.indexOf(10) + 1);
}

function createCortexChat({ getProjectPath, home = os.homedir(), fs = nodeFs, maxBytes = MAX_FILE }) {
  // state carries parsed messages and open tool calls; rest is a trailing line Claude has not finished writing.
  let cache = { file: null, mtime: 0, size: 0, messages: [], state: null, rest: Buffer.alloc(0) };
  const kinds = new Map(); // file -> entrypoint ("cli" for the Cortex pane, "sdk-cli" for jobs); fixed per session
  function entrypointOf(f) {
    if (kinds.has(f)) return kinds.get(f);
    let text = '';
    try { const st = fs.statSync(f); text = st.size <= SCAN_BYTES ? fs.readFileSync(f, 'utf8') : readHead(f, fs, SCAN_BYTES); } catch { return null; }
    const m = /"entrypoint":"([a-z-]+)"/.exec(text);
    // The Cortex pane is started with the name Cortex; another `claude` run in the folder is "cli" too.
    const kind = m && m[1] === 'cli' && text.includes('"agentName":"Cortex"') ? 'cortex' : m && m[1];
    if (m) kinds.set(f, kind); // an empty new session has none yet: look again next time
    if (kinds.size > 200) kinds.delete(kinds.keys().next().value);
    return m ? kind : null;
  }
  const isCli = (k) => k === 'cli' || k === 'cortex';
  const projectDir = () => { const cwd = getProjectPath(); return cwd ? path.join(home, '.claude', 'projects', projectSlug(cwd)) : null; };
  /** The project's transcripts, newest first. */
  function transcripts(limit) {
    const dir = projectDir();
    if (!dir) return [];
    let names;
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { return []; }
    return names.map((n) => { const f = path.join(dir, n); try { return { f, m: fs.statSync(f).mtimeMs }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.m - a.m).slice(0, limit);
  }
  function sessionFile() {
    const list = transcripts(12);
    const hit = list.find(({ f }) => entrypointOf(f) === 'cortex') || list.find(({ f }) => entrypointOf(f) === 'cli');
    return hit ? hit.f : null;
  }
  // 3.1.6 chat v2: an earlier session is Cortex's when it is the interactive CLI and its own
  // (non-sidechain) assistant turns all ran on a Cortex model; a worker on Haiku is not listed.
  const sessionInfo = new Map(); // file -> { mtime, info|null }
  function describe(f, mtime) {
    const hit = sessionInfo.get(f);
    if (hit && hit.mtime === mtime) return hit.info;
    let info = null;
    if (isCli(entrypointOf(f))) {
      const text = readHead(f, fs, SCAN_BYTES);
      let startedAt = null; let firstLine = ''; let models = 0; let other = false;
      for (const l of text.split('\n')) {
        let o; try { o = JSON.parse(l); } catch { continue; }
        if (o.isSidechain || !o.message) continue;
        if (startedAt === null && o.timestamp) startedAt = Date.parse(o.timestamp);
        if (o.type === 'assistant' && typeof o.message.model === 'string' && o.message.model !== '<synthetic>') {
          if (CORTEX_MODEL.test(o.message.model)) models++; else other = true;
        }
        if (!firstLine && o.type === 'user' && typeof o.message.content === 'string') {
          const t = o.message.content.trim();
          if (t && !/^[<[]/.test(t)) firstLine = short(t.replace(/\s+/g, ' '), 120);
        }
      }
      if (models && !other) info = { file: path.basename(f), startedAt, lastAt: mtime, firstLine };
    }
    sessionInfo.set(f, { mtime, info });
    if (sessionInfo.size > 200) sessionInfo.delete(sessionInfo.keys().next().value);
    return info;
  }
  function listSessions() {
    const live = sessionFile();
    return transcripts(40).filter(({ f }) => f !== live).map(({ f, m }) => describe(f, m)).filter(Boolean).slice(0, 10);
  }
  return {
    /**
     * Newest Cortex messages. A transcript that only grew is read from where the last read stopped
     * (3.1.2: Cortex transcripts reach 8-15 MB, and the chat polls every 1.2 s while Cortex works).
     */
    read() {
      const file = sessionFile();
      if (!file) return { file: null, messages: [] };
      let st; try { st = fs.statSync(file); } catch { return { file: null, messages: [] }; }
      if (cache.file === file && cache.state && st.size > cache.size) {
        try {
          const { messages, rest } = feed(Buffer.concat([cache.rest, readRange(file, fs, cache.size, st.size)]), cache.state);
          cache = { ...cache, mtime: st.mtimeMs, size: st.size, messages, rest };
        } catch { /* keep the last one */ }
      } else if (cache.file !== file || cache.mtime !== st.mtimeMs || cache.size !== st.size) {
        let buf = null; try { buf = readTail(file, fs, st.size, maxBytes); } catch { /* keep the last one */ }
        if (buf && buf.length) {
          const state = { out: [], tools: new Map() };
          const { messages, rest } = feed(buf, state);
          cache = { file, mtime: st.mtimeMs, size: st.size, messages, state, rest };
        }
      }
      return { file: path.basename(file), at: st.mtimeMs, messages: cache.messages };
    },
    listSessions,
    /** An earlier session, read-only. Only a file name from listSessions() is accepted. */
    readSession(file) {
      const entry = typeof file === 'string' ? listSessions().find((s) => s.file === file) : null;
      if (!entry) return { file: null, messages: [], error: 'not an earlier Cortex session' };
      const f = path.join(projectDir(), entry.file);
      try {
        return { file: entry.file, at: entry.lastAt, messages: parseTranscript(readTail(f, fs, fs.statSync(f).size, maxBytes).toString('utf8')) };
      } catch (e) { return { file: entry.file, messages: [], error: e.message }; }
    },
  };
}

module.exports = { createCortexChat, parseTranscript, projectSlug };

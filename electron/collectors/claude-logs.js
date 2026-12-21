'use strict';

const fs = require('fs');
const path = require('path');

/**
 * @typedef {import('./types.js').Collector} Collector
 * @typedef {import('./types.js').Snapshot} Snapshot
 */

// Own small incremental parser: the fork's parseSessionFile re-reads whole files and
// its module pulls in snapshot-store/claude-home (touch ~/.claude). Metadata only; no text kept.

const BATCH = 50;
const CACHE_VERSION = 1;
const yieldLoop = () => new Promise((r) => setImmediate(r));

async function listJsonl(dir, out = []) {
  let ents;
  try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await listJsonl(p, out);
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

/**
 * @param {string} root  e.g. ~/.claude/projects
 * @param {{ pollMs?: number, chunkBytes?: number }} [opts]
 * opts.cacheFile: offsets and totals are saved there, so a restart reads only what is new.
 * `tokens` = main-thread + subagent usage (files under <session>/subagents/), deduped by message id.
 * @returns {Collector}
 */
function claudeLogs(root, opts = {}) {
  const pollMs = opts.pollMs || 30000;
  const chunkBytes = opts.chunkBytes || 1024 * 1024; // read size per step; yields between chunks
  const { cacheFile } = opts;
  return {
    id: 'claude-logs',
    async start(emit) {
      const files = new Map(); // path -> byte offset of end of last complete line
      const sessions = new Map(); // id -> row
      const seenMsgs = new Map(); // id -> Set(message ids)
      const subFiles = new Map(); // session id -> Set(subagent file paths)
      let stopped = false;
      let busy = Promise.resolve();

      const send = (health, data) => emit({ source: 'claude-logs', health, at: Date.now(), data });
      const snapshot = () => send('ok', {
        sessions: [...sessions.values()].map((s) => ({ ...s, skills: [...s.skills].sort() }))
          .sort((a, b) => (a.id < b.id ? -1 : 1)),
      });

      if (!fs.existsSync(root)) {
        send('no-data', { sessions: [] });
        return () => {};
      }

      function locate(file) {
        const rel = path.relative(root, file).split(path.sep);
        const project = rel[0];
        const subIdx = rel.indexOf('subagents');
        if (subIdx > 1) return { project, id: rel[subIdx - 1], sub: true };
        return { project, id: path.basename(file, '.jsonl'), sub: false };
      }

      function row(id, project) {
        let s = sessions.get(id);
        if (!s) {
          s = { id, project, model: null, tokens: 0, lastActivity: 0, subagents: 0, skills: new Set() };
          sessions.set(id, s);
          seenMsgs.set(id, new Set());
        }
        return s;
      }

      function apply(s, line, sub) {
        let o;
        try { o = JSON.parse(line); } catch { return; }
        if (!o || typeof o !== 'object') return;
        const ts = o.timestamp ? Date.parse(o.timestamp) : NaN;
        if (ts > s.lastActivity) s.lastActivity = ts;
        const m = o.message;
        if (o.type !== 'assistant' || !m) return;
        if (m.model && !sub) s.model = m.model;
        const mid = m.id;
        const seen = seenMsgs.get(s.id);
        const u = m.usage;
        if (u && !(mid && seen.has(mid))) {
          if (mid) seen.add(mid);
          s.tokens += (u.input_tokens || 0) + (u.output_tokens || 0) +
            (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        }
        if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (b && b.type === 'tool_use' && b.name === 'Skill' && b.input && b.input.skill) {
              s.skills.add(String(b.input.skill));
            }
          }
        }
      }

      // Returns true if anything changed. Reads in bounded chunks; the offset only advances past
      // the last newline, so a truncated tail is re-read once it is completed.
      async function readFile(file) {
        const { project, id, sub } = locate(file);
        let st;
        try { st = await fs.promises.stat(file); } catch { return false; }
        const off = files.get(file);
        let changed = false;
        if (sub && off === undefined) {
          const set = subFiles.get(id) || new Set();
          set.add(file);
          subFiles.set(id, set);
          row(id, project).subagents = set.size;
          changed = true;
        }
        // ponytail: shrink/rotate not handled (logs are append-only); would need row reset.
        let committed = off || 0;
        if (off === undefined) { files.set(file, committed); changed = true; row(id, project); }
        if (st.size <= committed) return changed;
        const s = row(id, project);
        const fh = await fs.promises.open(file, 'r');
        try {
          let pos = committed;
          let carry = Buffer.alloc(0);
          while (pos < st.size && !stopped) {
            const n = Math.min(chunkBytes, st.size - pos);
            const chunk = Buffer.alloc(n);
            await fh.read(chunk, 0, n, pos);
            pos += n;
            const buf = Buffer.concat([carry, chunk]);
            const nl = buf.lastIndexOf(0x0a);
            if (nl < 0) { carry = buf; } else {
              for (const line of buf.subarray(0, nl + 1).toString('utf8').split('\n')) if (line) apply(s, line, sub);
              carry = buf.subarray(nl + 1);
              committed = pos - carry.length;
              files.set(file, committed);
              changed = true;
            }
            if (pos < st.size) await yieldLoop();
          }
        } finally { await fh.close(); }
        return changed;
      }

      const groupOf = (file) => locate(file).id;
      // Saved: offsets, per-session totals and the last message ids (a streamed message repeats its id on
      // neighbouring lines, so only the newest ids matter). Metadata only, as in the snapshot.
      let dirty = false;
      async function save() {
        if (!cacheFile || !dirty) return;
        dirty = false;
        const rows = [...sessions.values()].map((s) => ({ ...s, skills: [...s.skills], seen: [...(seenMsgs.get(s.id) || [])].slice(-200), sub: [...(subFiles.get(s.id) || [])] }));
        const tmp = `${cacheFile}.tmp`;
        try {
          await fs.promises.writeFile(tmp, JSON.stringify({ v: CACHE_VERSION, root, files: [...files], rows }), { mode: 0o600 });
          await fs.promises.rename(tmp, cacheFile);
        } catch { dirty = true; }
      }
      async function load() {
        if (!cacheFile) return;
        try {
          const c = JSON.parse(await fs.promises.readFile(cacheFile, 'utf8'));
          if (c.v !== CACHE_VERSION || c.root !== root) return;
          // A file that is gone or shorter than its offset makes the whole session's totals wrong: read that session again.
          const bad = new Set();
          await Promise.all(c.files.map(async ([f, off]) => {
            try { if ((await fs.promises.stat(f)).size < off) bad.add(groupOf(f)); } catch { bad.add(groupOf(f)); }
          }));
          for (const { seen, sub, ...s } of c.rows) {
            if (bad.has(s.id)) continue;
            sessions.set(s.id, { ...s, skills: new Set(s.skills) });
            seenMsgs.set(s.id, new Set(seen));
            if (sub.length) subFiles.set(s.id, new Set(sub));
          }
          for (const [f, off] of c.files) if (sessions.has(groupOf(f))) files.set(f, off);
        } catch { files.clear(); sessions.clear(); seenMsgs.clear(); subFiles.clear(); /* no cache, or a damaged one */ }
      }

      async function scan() {
        const all = await listJsonl(root);
        let changed = false;
        for (let i = 0; i < all.length; i += BATCH) {
          if (stopped) return;
          const res = await Promise.all(all.slice(i, i + BATCH).map((f) => readFile(f).catch(() => false)));
          changed = changed || res.some(Boolean);
          await yieldLoop();
        }
        return changed;
      }

      const queue = (fn) => { busy = busy.then(fn).catch(() => {}); return busy; };

      await load();
      if (await scan()) dirty = true;
      snapshot();
      await save();

      let timer;
      const pending = new Set();
      const onChange = (file) => {
        pending.add(file);
        clearTimeout(timer);
        timer = setTimeout(() => queue(async () => {
          const batch = [...pending]; pending.clear();
          if (stopped) return;
          const res = await Promise.all(batch.map((f) => readFile(f).catch(() => false)));
          if (res.some(Boolean) && !stopped) { dirty = true; snapshot(); }
        }), 50);
      };

      let watcher;
      try {
        watcher = fs.watch(root, { recursive: true }, (_ev, name) => {
          if (name && String(name).endsWith('.jsonl')) onChange(path.join(root, String(name)));
        });
        watcher.on('error', () => {});
      } catch { /* polling fallback below still covers it */ }

      const poll = setInterval(() => queue(async () => {
        if (stopped) return;
        if (await scan()) { dirty = true; snapshot(); }
        await save();
      }), pollMs);
      poll.unref();

      return () => {
        stopped = true;
        clearTimeout(timer);
        clearInterval(poll);
        if (watcher) watcher.close();
        return queue(save);
      };
    },
  };
}

module.exports = { claudeLogs };

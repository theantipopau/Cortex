'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Freebuff never tells Cortex which model a job ran. Its own chat log records an opaque model handle
 * ("fbm1…") per request. On 29 Nov jobs sent as "MiMo 2.6 Pro" and as "DeepSeek V4.1 Flash" carried the
 * same handle: the MiMo jobs very likely ran on DeepSeek. This reads that handle for one job's chat and
 * returns a short fingerprint of it (the handle itself is never kept or logged).
 */
function chatModelFingerprint({ cwd, taskFile, since, configDir = path.join(os.homedir(), '.config', 'manicode'), fsMod = fs } = {}) {
  if (!cwd || !taskFile) return null;
  const chats = path.join(configDir, 'projects', path.basename(cwd), 'chats');
  let dirs;
  try { dirs = fsMod.readdirSync(chats); } catch { return null; }
  const name = path.basename(taskFile);
  for (const d of dirs.sort().reverse().slice(0, 12)) {
    const dir = path.join(chats, d);
    try {
      if (since && fsMod.statSync(dir).mtimeMs < since - 60000) continue;
      const meta = JSON.parse(fsMod.readFileSync(path.join(dir, 'chat-meta.json'), 'utf8'));
      if (!String(meta.firstPrompt || '').includes(name)) continue;
      const m = /"model":"(fbm1\.[A-Za-z0-9_.-]+)"/.exec(fsMod.readFileSync(path.join(dir, 'log.jsonl'), 'utf8'));
      return m ? crypto.createHash('sha256').update(m[1]).digest('hex').slice(0, 12) : null;
    } catch { /* not this chat, or still being written */ }
  }
  return null;
}

/**
 * Remembers which requested model each fingerprint ran for. One fingerprint seen for two different
 * requested models means the requested model was not the one that ran.
 */
function createModelWitness({ max = 50 } = {}) {
  const seen = new Map(); // fingerprint -> requested model
  return {
    check(fingerprint, requested) {
      if (!fingerprint || !requested) return 'unknown';
      const prior = seen.get(fingerprint);
      if (!prior) {
        seen.set(fingerprint, requested);
        if (seen.size > max) seen.delete(seen.keys().next().value);
        return 'recorded';
      }
      return prior === requested ? 'consistent' : 'mismatch';
    },
  };
}

// One job's chat folder: the newest chat whose first prompt names the job's task file.
function findJobChat({ cwd, taskFile, since, configDir = path.join(os.homedir(), '.config', 'manicode'), fsMod = fs } = {}) {
  if (!cwd || !taskFile) return null;
  const chats = path.join(configDir, 'projects', path.basename(cwd), 'chats');
  let dirs;
  try { dirs = fsMod.readdirSync(chats); } catch { return null; }
  const name = path.basename(taskFile);
  for (const d of dirs.sort().reverse().slice(0, 12)) {
    const dir = path.join(chats, d);
    try {
      if (since && fsMod.statSync(dir).mtimeMs < since - 60000) continue;
      const meta = JSON.parse(fsMod.readFileSync(path.join(dir, 'chat-meta.json'), 'utf8'));
      if (String(meta.firstPrompt || '').includes(name)) return dir;
    } catch { /* not this chat, or still being written */ }
  }
  return null;
}

const toolArg = (input) => {
  if (!input || typeof input !== 'object') return '';
  for (const k of ['paths', 'path', 'filePath', 'command', 'pattern', 'query', 'prompt']) {
    const v = input[k];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length) return v.filter((x) => typeof x === 'string').join(', ');
  }
  return '';
};

/**
 * Freebuff's CLI backend reports progress only when its turn ends, so a job log showed only
 * "no output for 11m" (1 Dec, job 9c2f512c). Its chat-messages.json is written as it works:
 * poll() returns one line per tool call not seen before. Only tool names and their first
 * argument are read; log.jsonl (which holds account details) is never touched.
 */
function createChatTail({ fsMod = fs, ...where } = {}) {
  let dir = null;
  let seen = 0;
  let lastMtime = 0;
  return {
    poll() {
      if (!dir) dir = findJobChat({ ...where, fsMod });
      if (!dir) return [];
      const file = path.join(dir, 'chat-messages.json');
      let msgs;
      try {
        const m = fsMod.statSync(file).mtimeMs;
        if (m === lastMtime) return [];
        lastMtime = m;
        msgs = JSON.parse(fsMod.readFileSync(file, 'utf8'));
      } catch { return []; } // mid-write: the next poll reads it
      const tools = [];
      for (const msg of Array.isArray(msgs) ? msgs : []) {
        for (const b of (msg && Array.isArray(msg.blocks) ? msg.blocks : [])) {
          if (b && b.type === 'tool' && typeof b.toolName === 'string') tools.push(b);
        }
      }
      const fresh = tools.slice(seen);
      seen = tools.length;
      return fresh.map((b) => { const a = toolArg(b.input).replace(/\s+/g, ' ').trim(); return `· ${b.toolName.slice(0, 40)}${a ? ` ${a.slice(0, 120)}` : ''}`; });
    },
  };
}

module.exports = { chatModelFingerprint, createModelWitness, findJobChat, createChatTail };

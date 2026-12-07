'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// One text file a user can attach to a bug report: a health check, recent app
// logs and job outcomes, with every saved key and common secret shapes removed.
// Keys are matched by value (from the app's own stores) and by pattern.
const PATTERNS = [
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[anthropic-key]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[api-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[github-token]'],
  [/\bgsk_[A-Za-z0-9]{20,}/g, '[groq-key]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[google-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g, 'Bearer [token]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[jwt]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
];
const TAIL_BYTES = 1024 * 1024; // last 1 MB of the newest Cortex log

function redact(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) if (typeof s === 'string' && s.length >= 8) out = out.split(s).join('[saved-secret]');
  for (const [re, sub] of PATTERNS) out = out.replace(re, sub);
  // C:\Users\<name>\ -> %USERPROFILE%\ (both slash styles, JSON-escaped too)
  out = out.replace(/[A-Za-z]:(\\\\|\\|\/)Users\1[^\\/"\s]+/gi, '%USERPROFILE%');
  return out;
}

function dirBytes(dir, fs = nodeFs) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      n += e.isDirectory() ? dirBytes(p, fs) : fs.statSync(p).size;
    }
  } catch { /* missing folder is 0 */ }
  return n;
}

function createDebugBundle({ dataDir, logsDir, secrets = () => [], health = async () => ({}), currentLog = () => null, version = '?', fs = nodeFs, now = Date.now }) {
  const read = (p, max = TAIL_BYTES) => {
    try {
      const size = fs.statSync(p).size;
      const fd = fs.openSync(p, 'r');
      try {
        const len = Math.min(size, max);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        return (size > len ? `[first ${size - len} bytes left out]\n` : '') + buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { return '(missing)'; }
  };
  const newestLog = () => {
    try {
      return fs.readdirSync(logsDir).filter((f) => /^cortex-.*\.jsonl$/.test(f))
        .map((f) => ({ f, at: fs.statSync(path.join(logsDir, f)).mtimeMs })).sort((a, b) => b.at - a.at)[0]?.f || null;
    } catch { return null; }
  };
  const jobs = () => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dataDir, 'job-journal.json'), 'utf8'));
      const list = Array.isArray(j) ? j : (j.jobs || []);
      // outcomes only: task text can hold project details the user did not mean to share
      return list.slice(-50).map((x) => ({ id: x.id, worker: x.worker, model: x.model, state: x.state, startedAt: x.startedAt, endedAt: x.endedAt, error: x.error ? String(x.error).slice(0, 300) : undefined }));
    } catch { return []; }
  };

  return {
    storage() {
      return { logsBytes: dirBytes(logsDir, fs), dataBytes: dirBytes(dataDir, fs) - dirBytes(logsDir, fs) };
    },
    /** Deletes Cortex session logs except the one being written. Returns how many. */
    clearOldLogs() {
      const keep = currentLog() ? path.basename(currentLog()) : null;
      let n = 0;
      try {
        for (const f of fs.readdirSync(logsDir)) {
          if (!/^cortex-.*\.jsonl$/.test(f) || f === keep) continue;
          fs.rmSync(path.join(logsDir, f), { force: true });
          n += 1;
        }
      } catch { /* nothing to clear */ }
      return { removed: n, ...this.storage() };
    },
    async build() {
      let h;
      try { h = await health(); } catch (e) { h = { error: e && e.message ? e.message : String(e) }; }
      const log = newestLog();
      const parts = [
        `Cortex Overlay debug bundle`,
        `version ${version} · ${os.platform()} ${os.release()} · ${new Date(now()).toISOString()}`,
        '',
        '== Health ==', JSON.stringify(h, null, 2), '',
        '== Storage ==', JSON.stringify(this.storage()), '',
        '== Last 50 jobs (outcomes only) ==', JSON.stringify(jobs(), null, 1), '',
        '== exit.log ==', read(path.join(logsDir, 'exit.log'), 64 * 1024), '',
        '== update.log ==', read(path.join(dataDir, 'update.log'), 64 * 1024), '',
        `== Newest Cortex log (${log || 'none'}) ==`, log ? read(path.join(logsDir, log)) : '(none)',
      ];
      return redact(parts.join('\n'), secrets());
    },
  };
}

module.exports = { createDebugBundle, redact, dirBytes };

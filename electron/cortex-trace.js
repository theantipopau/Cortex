'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 64 * 1024 * 1024; // rotate whole sessions instead of growing one file forever

const stamp = (ms) => new Date(ms).toISOString().replace(/[:.]/g, '-');

/**
 * Append-only JSONL trace of what the Cortex pane shows and receives.
 * This captures visible terminal output and inputs, not private model reasoning.
 * Defaults to enabled; setEnabled(false) stops future writes without deleting files.
 */
function createCortexTrace({
  dir,
  enabled = true,
  now = Date.now,
  fs = nodeFs,
  maxBytes = MAX_BYTES,
  keepFiles = 40,
  keepBytes = 400 * 1024 * 1024, // a 64 MB cap per file x 40 files could reach 2.5 GB
  meta = {},
  // 15 Nov: raw pane output was ~83% of the log (~5 MB/day). With a sample interval, only the last
  // outputTailChars of each interval is kept; 0 keeps every chunk.
  outputSampleMs = 0,
  outputTailChars = 4000,
} = {}) {
  if (!dir) throw new Error('no trace directory');
  let on = enabled !== false;
  let closed = false;
  let file = null;
  let part = 1;
  let bytes = 0;
  let error = null;
  let outBuf = '';
  let lastOutAt = -Infinity;
  let startedAt = now();

  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { error = e && e.message ? e.message : String(e); }

  const info = () => ({ enabled: on, dir, file, error });

  function openPart(n) {
    part = n;
    const suffix = n > 1 ? `-${n}` : '';
    file = path.join(dir, `cortex-${stamp(startedAt)}-${process.pid}${suffix}.jsonl`);
    bytes = 0;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const line = `${JSON.stringify({ ts: new Date(now()).toISOString(), kind: 'meta', data: { ...meta, part: n } })}\n`;
      fs.appendFileSync(file, line, { mode: 0o600 });
      bytes += Buffer.byteLength(line);
      error = null;
    } catch (e) {
      error = e && e.message ? e.message : String(e);
      file = null;
    }
  }

  // Old sessions were never removed (106 MB in 10 days by 12 Nov): keep the newest keepFiles, at most keepBytes.
  function prune() {
    try {
      const all = fs.readdirSync(dir).filter((f) => /^cortex-.*\.jsonl$/.test(f))
        .map((f) => { const s = fs.statSync(path.join(dir, f)); return { f, at: s.mtimeMs, size: s.size }; })
        .sort((a, b) => b.at - a.at);
      // newest first: keep up to keepFiles files and keepBytes in total
      let total = 0;
      all.forEach((o, i) => {
        total += o.size;
        if (i >= keepFiles || total > keepBytes) fs.rmSync(path.join(dir, o.f), { force: true });
      });
    } catch { /* retention is best effort */ }
  }

  function open() {
    if (!on || closed) return;
    if (!file) { startedAt = now(); prune(); openPart(1); }
  }

  function record(kind, data) {
    if (!on || closed) return;
    open();
    if (!file) return;
    try {
      const line = `${JSON.stringify({ ts: new Date(now()).toISOString(), kind, data })}\n`;
      const n = Buffer.byteLength(line);
      if (bytes + n > maxBytes) {
        openPart(part + 1);
        if (!file) return;
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
      bytes += n;
      error = null;
    } catch (e) {
      error = e && e.message ? e.message : String(e);
    }
  }

  function setEnabled(value) {
    const next = value === true;
    if (next === on) { open(); return info(); }
    on = next;
    if (!on) { file = null; return info(); }
    startedAt = now();
    part = 1;
    file = null;
    open();
    return info();
  }

  // 19 Dec: one closing line answers "what did this session do" without parsing the whole log.
  const counts = { inputs: 0, appLines: 0, events: {} };
  function close() {
    if (closed) return;
    if (on && file) record('event', { name: 'summary', data: { ...counts, minutes: Math.round((now() - startedAt) / 60000) } });
    closed = true;
    file = null;
  }

  if (on) open();
  return {
    info,
    setEnabled,
    close,
    output: (data) => {
      if (data === '' || data == null) return;
      if (!outputSampleMs) { record('output', data); return; }
      outBuf = (outBuf + data).slice(-outputTailChars);
      if (now() - lastOutAt < outputSampleMs) return;
      lastOutAt = now();
      record('output', outBuf);
      outBuf = '';
    },
    input: (data) => {
      // Terminal focus reports (ESC[I / ESC[O) were 1,087 input records by 19 Dec and say nothing.
      if (/^\u001b\[[IO]$/.test(data)) return;
      counts.inputs += 1;
      if (typeof data === 'string' && data.startsWith('[cortex]')) counts.appLines += 1;
      record('input', data);
    },
    event: (name, data) => { counts.events[name] = (counts.events[name] || 0) + 1; record('event', { name, data }); },
  };
}

module.exports = { createCortexTrace, MAX_BYTES };

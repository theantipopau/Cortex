'use strict';
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validatePowers, loadAllowedCommands, protectedPaths, MCP_INSTALL_PATHS } = require('./powers');

const MAX_OUTPUT = 1048576;
const MAX_FINISHED = 200;
const HEARTBEAT_MS = 60000; // some workers print nothing until they finish; the log still shows the job is alive
const OUTPUT_THROTTLE_MS = 250; // max 4 output updates/s per job
const FINAL = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);
// Task state belongs to the app's review bookkeeping, never to a worker's change record.
const TASK_STATE_PATHS = new Set(['.cortex/tasks.json', '.cortex/task-journal.json', '.cortex/decisions.json']);
const OUTPUT_TAIL_LINES = 20;
const CLI_DOWN_COOLDOWN_MS = 10 * 60 * 1000;
const CLI_DOWN_MAX_MS = 60 * 60 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;
const BILLING_RE = /check your plan and billing|insufficient_quota|billing details/i;
const BILLING_COOLDOWN_MS = 6 * 60 * 60 * 1000;
// 7 Dec: Z.AI was "overloaded" at 09:03 and again at 09:15. A limit with no stated reset doubles on each repeat.
const RATE_MAX_MS = 2 * 60 * 60 * 1000;
const BILLING_MAX_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const MAX_SCOPED_EDITS = 2;
const MAX_FREEBUFF = 3; // each Freebuff job is its own bridge process and burns session hours
const RATE_RE = /rate.?limit|quota|\b429\b|too many requests|usage limit|overloaded/i;
const RESULT_INSTRUCTION = '\n\nWhen finished, end your reply with a fenced block tagged cortex-result containing JSON: {"status":"done|partial|blocked","summary":"...","accomplished":[],"remaining":[],"blockers":[],"evidence":[]}. In evidence list what proves the result: files changed with a short diff stat, commands you ran with their exit codes, and validator results.';
const FP_MAX_FILES = 200;
const FP_MAX_FILE_BYTES = 256 * 1024;
const FP_SAMPLE_BYTES = 64 * 1024;
const FP_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

// Why a Freebuff turn produced no assistant text. The order matters: a model
// mismatch is more specific than a generic empty turn, and an unproven bridge
// result is more specific than "no tool call".
// ponytail: matches task wording ("Build the editor target", build_editor.cmd); a job flag if wording drifts.
// An Unreal map package path the app may open the editor on (job.map).
const MAP_RE = /^\/Game\/[A-Za-z0-9_/]{1,200}$/;

function isBuildJob(job) {
  return (job.powers || []).includes('shell') && /build_editor|UnrealBuildTool|Build\.bat|build the editor|editor build/i.test(job.task || '');
}

function emptyTurnReason(d) {
  if (!d || typeof d !== 'object') return 'no-diagnostics';
  if (!d.taskSubmittedAt) return 'task-never-submitted';
  if (d.model && d.model.switch === 'not-ready') return 'model-switch-not-ready';
  if (d.model && d.model.requested && d.model.active && d.model.active !== d.model.requested) return 'wrong-model-active';
  if (d.turn && !d.turn.started && (!d.progress || d.progress.events === 0)) return 'turn-not-started';
  if (d.turn && d.turn.completionProven === false) return 'bridge-result-read-too-early';
  if (d.progress && d.progress.toolCalls === 0) return 'no-tool-call';
  return 'turn-started-no-output';
}

// Scope entries: project-relative, forward slashes; a trailing / marks a directory prefix. Returns normalized list, null when unscoped, or throws.
function normalizeScope(files) {
  if (files === undefined) return null;
  if (!Array.isArray(files) || !files.length) throw new Error('files must be a non-empty list of project-relative paths');
  return files.map((f) => {
    const p = String(f).trim().replace(/\\/g, '/');
    if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..') || p.includes('\0')) throw new Error(`bad scope path: ${f}`);
    return p.replace(/^(\.\/)+/, '');
  });
}
const inScope = (file, scope) => { const f = String(file).replace(/\\/g, '/'); return scope.some((s) => (s.endsWith('/') ? f.startsWith(s) : f === s)); };
const overlaps = (a, b) => a.some((x) => b.some((y) => x === y || (x.endsWith('/') && y.startsWith(x)) || (y.endsWith('/') && x.startsWith(y))));

// The process finished, but the worker's own report says the work did not. Null otherwise.
function reportedProblem(job) {
  const status = job && job.state === 'done' && job.report && job.report.status;
  return status === 'blocked' || status === 'partial' ? status : null;
}

// Last fenced cortex-result JSON block in the text, or null.
function parseCortexResult(text) {
  const all = [...String(text || '').matchAll(/```cortex-result\s*([\s\S]*?)```/g)];
  if (!all.length) return null;
  try {
    const o = JSON.parse(all[all.length - 1][1]);
    if (!o || typeof o !== 'object') return null;
    const arr = (v) => (Array.isArray(v) ? v.map(String) : []);
    return { status: ['done', 'partial', 'blocked'].includes(o.status) ? o.status : 'partial', summary: String(o.summary || ''), accomplished: arr(o.accomplished), remaining: arr(o.remaining), blockers: arr(o.blockers) };
  } catch { return null; }
}

// `git status --porcelain -z -uall`: one record per path, including every file
// inside an untracked folder. Without -uall git prints a single "Folder/"
// entry, so a pre-existing untracked asset tree hides which files are new and
// makes path comparison unreliable. Returns tracked, untracked and staged path
// sets plus their union; nothing is hashed.
function parseGitStatus(stdout) {
  const parts = String(stdout).split('\0');
  const tracked = new Set();
  const untracked = new Set();
  const staged = new Set();
  const renamed = [];
  for (let i = 0; i < parts.length; i++) {
    const record = parts[i];
    if (!record || record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    if (x === '!' && y === '!') continue; // ignored
    const file = record.slice(3).replace(/\\/g, '/');
    // Porcelain -z puts a rename/copy origin in the next record; consume it even
    // when the destination is task state so the record stream stays aligned.
    const from = (x === 'R' || x === 'C') && i + 1 < parts.length ? parts[++i].replace(/\\/g, '/') : null;
    if (TASK_STATE_PATHS.has(file) || (from !== null && TASK_STATE_PATHS.has(from)) || file.startsWith('.cortex/job-tasks/')) continue;
    if (x === '?' && y === '?') { untracked.add(file); continue; }
    tracked.add(file);
    if (x !== ' ') staged.add(file);
    if (from !== null) {
      // Keep the origin in the observed set as well: a rename during a job must
      // not disappear just because only the destination is still present at finish.
      renamed.push({ from, to: file, kind: x === 'R' ? 'rename' : 'copy' });
    }
  }
  return {
    tracked: [...tracked], untracked: [...untracked], staged: [...staged],
    all: [...new Set([...tracked, ...untracked, ...renamed.map((r) => r.from)])], renamed,
  };
}

// Bounded content fingerprint. Only candidate paths from git status are read;
// large files are sampled at both ends, and the total read budget is capped so
// a dirty asset tree cannot turn job start/finish into a full-tree hash.
async function fingerprintPaths(cwd, paths) {
  const fingerprints = {};
  let bytes = 0;
  let limited = false;
  for (const rel of [...new Set(paths)].slice(0, FP_MAX_FILES)) {
    const abs = path.join(cwd, rel);
    try {
      const st = await fs.promises.lstat(abs);
      if (!st.isFile()) { fingerprints[rel] = { worktree: st.isDirectory() ? 'dir' : 'special', size: st.size }; continue; }
      let data;
      if (st.size <= FP_MAX_FILE_BYTES) {
        data = await fs.promises.readFile(abs);
      } else {
        limited = true;
        const fd = await fs.promises.open(abs, 'r');
        try {
          const first = Buffer.alloc(FP_SAMPLE_BYTES);
          const last = Buffer.alloc(FP_SAMPLE_BYTES);
          await fd.read(first, 0, FP_SAMPLE_BYTES, 0);
          await fd.read(last, 0, FP_SAMPLE_BYTES, Math.max(0, st.size - FP_SAMPLE_BYTES));
          data = Buffer.concat([first, last]);
        } finally { await fd.close(); }
      }
      if (bytes + data.length > FP_MAX_TOTAL_BYTES) { limited = true; break; }
      bytes += data.length;
      fingerprints[rel] = { worktree: crypto.createHash('sha1').update(String(st.size)).update(':').update(data).digest('hex'), size: st.size };
    } catch {
      fingerprints[rel] = { worktree: 'missing' };
    }
  }
  if (paths.length > FP_MAX_FILES) limited = true;
  return { fingerprints, limited };
}

function indexFingerprints(cwd, paths) {
  const list = [...new Set(paths)].slice(0, FP_MAX_FILES);
  if (!list.length) return Promise.resolve({});
  return new Promise((resolve) => {
    try {
      execFile('git', ['ls-files', '-s', '-z', '--', ...list], { cwd, maxBuffer: 16 * 1048576, windowsHide: true }, (err, stdout) => {
        const out = {};
        if (err) { resolve(out); return; }
        for (const record of String(stdout).split('\0')) {
          const m = /^(\d+) ([0-9a-f]+) (\d+)\t(.+)$/.exec(record);
          if (m) out[m[4].replace(/\\/g, '/')] = m[2];
        }
        resolve(out);
      });
    } catch { resolve({}); }
  });
}

async function fingerprintBaseline(cwd, status) {
  const candidates = [...new Set([...(status.all || []), ...(status.tracked || []), ...(status.staged || [])])];
  const [{ fingerprints, limited }, index] = await Promise.all([fingerprintPaths(cwd, candidates), indexFingerprints(cwd, candidates)]);
  for (const [rel, fp] of Object.entries(fingerprints)) if (index[rel]) fp.index = index[rel];
  return { ...status, fingerprints, limited: limited || candidates.length > FP_MAX_FILES };
}

function diffBaselines(before, after) {
  const b = before || {};
  const a = after || {};
  const bAll = new Set(Array.isArray(b.all) ? b.all : []);
  const aAll = new Set(Array.isArray(a.all) ? a.all : []);
  const added = [...aAll].filter((p) => !bAll.has(p));
  const removed = [...bAll].filter((p) => !aAll.has(p));
  const bfp = b.fingerprints || {};
  const afp = a.fingerprints || {};
  const modified = [...bAll].filter((p) => {
    if (!aAll.has(p)) return false;
    const x = bfp[p];
    const y = afp[p];
    if (!x || !y) return false;
    return x.worktree !== y.worktree || x.index !== y.index;
  });
  const observed = [...new Set([...added, ...removed, ...modified])].sort();
  const renamed = (a.renamed || []).filter((r) => observed.includes(r.from) || observed.includes(r.to));
  return { observed, added: added.sort(), removed: removed.sort(), modified: modified.sort(), renamed };
}

// Rejects on failure so the runner can mark changedFilesError instead of
// blaming every dirty path on the job.
function defaultGitBaseline(cwd) {
  return new Promise((resolve, reject) => {
    try {
      execFile('git', ['status', '--porcelain', '-z', '-uall'], { cwd, maxBuffer: 64 * 1048576, windowsHide: true }, async (err, stdout) => {
        if (err) { reject(err); return; }
        try { resolve(await fingerprintBaseline(cwd, parseGitStatus(stdout))); } catch (e) { reject(e); }
      });
    } catch (e) { reject(e); }
  });
}

// Paths from `git status --porcelain`; [] on any error or non-repo.
function defaultGitChanged(cwd) {
  return defaultGitBaseline(cwd).then((b) => b.all, () => []);
}

function defaultDiffStat(cwd) {
  return new Promise((resolve) => {
    try {
      execFile('git', ['diff', '--stat'], { cwd, maxBuffer: 1048576, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
    } catch { resolve(''); }
  });
}

// One file's working-tree diff against HEAD, for the review drawer (29 Nov). An untracked file
// is shown as all-added. Capped; '' on any error. Other jobs' edits to the same file show too.
const DIFF_CAP = 200000;
function defaultFileDiff(cwd, rel) {
  const run = (args) => new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, maxBuffer: 4 * 1048576, windowsHide: true }, (err, stdout) => resolve(err && !(err.code === 1 && stdout) ? '' : String(stdout || '')));
    } catch { resolve(''); }
  });
  return run(['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', rel])
    .then((d) => d || run(['diff', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', rel]))
    .then((d) => (d.length > DIFF_CAP ? `${d.slice(0, DIFF_CAP)}\n… diff cut at ${DIFF_CAP} characters` : d));
}

function createJobRunner({
  adapters, getProjectPath, now = Date.now, timeoutMs = 1200000, maxRead = 3,
  gitBaseline = defaultGitBaseline, setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout,
  jobLogDir = null, jobLogLimit = 200, cortexActive = null, beforeEditorJob = null, fastRetryMs = 30000,
  ensureEditor = null,
  closeEditorForBuild = null,
  // async () => Freebuff freebucks spent today (from the read-only balance call), or null. Read before and after each
  // Freebuff job, so a job shows what it spent (shared between overlapping jobs).
  readFreebuffUsed = null,
  // () => short text when the network is slow or down (net-health.js), or null. Added to start failures that a slow
  // network causes, so the error names the network instead of only the worker.
  networkNote = null,
}) {
  const jobs = new Map(); // id -> { job, ctl, timer, throttle, lastEmit, before, cwd, adapter }
  const listeners = new Set();
  const cooldownEndListeners = new Set();
  const cooldownTimers = new Map();

  // Full pty/bridge output for later diagnosis. The in-memory job output is
  // capped; the file keeps every line from this run.
  const jobLogFile = (id) => (jobLogDir ? path.join(jobLogDir, `${id}.log`) : null);
  const appendJobLog = (id, text) => {
    const file = jobLogFile(id);
    if (!file) return;
    try { fs.mkdirSync(jobLogDir, { recursive: true, mode: 0o700 }); fs.appendFileSync(file, text, { mode: 0o600 }); } catch { /* diagnostics are best effort */ }
  };
  const pruneJobLogs = () => {
    if (!jobLogDir) return;
    try {
      const files = fs.readdirSync(jobLogDir).filter((f) => /\.log$/i.test(f))
        .map((f) => ({ f, at: fs.statSync(path.join(jobLogDir, f)).mtimeMs }))
        .sort((a, b) => b.at - a.at);
      for (const old of files.slice(Math.max(0, jobLogLimit))) fs.rmSync(path.join(jobLogDir, old.f), { force: true });
    } catch { /* best effort */ }
  };

  const emit = (job) => {
    for (const l of [...listeners]) {
      try { l(job); } catch { /* a bad listener must not break others */ }
    }
  };

  // Sample only at job start/finish: no polling. Null means the app cannot tell.
  const cortexNow = () => {
    if (typeof cortexActive !== 'function') return null;
    try { const v = cortexActive(); return typeof v === 'boolean' ? v : null; } catch { return null; }
  };

  const quietEnds = new Set(); // workers whose current cooldown ends without waking Cortex
  const scheduleCooldownEnd = (worker, until, { quiet = false } = {}) => {
    if (quiet) quietEnds.add(worker); else quietEnds.delete(worker);
    const previous = cooldownTimers.get(worker);
    if (previous) clearT(previous);
    const delay = until - now();
    if (delay <= 0) { cooldownTimers.delete(worker); return; }
    const timer = setT(() => {
      cooldownTimers.delete(worker);
      if (cooldowns.get(worker) !== until) return;
      cooldowns.delete(worker);
      if (quietEnds.delete(worker)) return;
      for (const cb of [...cooldownEndListeners]) { try { cb(worker); } catch { /* best effort */ } }
    }, delay);
    if (timer && timer.unref) timer.unref();
    cooldownTimers.set(worker, timer);
  };

  const prune = () => {
    const finished = [...jobs.values()].filter((e) => FINAL.has(e.job.state));
    for (let i = 0; i < finished.length - MAX_FINISHED; i++) jobs.delete(finished[i].job.id);
  };

  const running = () => [...jobs.values()].filter((e) => e.job.state === 'running');
  const runningCount = (edit) => running().filter((e) => (e.job.mode === 'edit') === edit).length;
  const workerHealth = new Map(); // worker -> consecutive no_output count
  const healthOf = (worker) => {
    const h = workerHealth.get(worker);
    return h ? { ...h, degraded: h.count >= 2 } : { count: 0, degraded: false, reason: '' };
  };
  const cooldowns = new Map(); // worker -> until (ms)
  const rateStrikes = new Map(); // worker -> rate limits in a row, reset by any job that ends without one
  let cliDownCount = 0; // Freebuff start failures in a row (FREEBUFF_CLI_NOT_READY)
  const coolingUntil = (w) => {
    const u = cooldowns.get(w);
    if (u && u > now()) return u;
    if (u) {
      cooldowns.delete(w);
      const timer = cooldownTimers.get(w);
      if (timer) { clearT(timer); cooldownTimers.delete(w); }
    }
    return 0;
  };
  // edit jobs: unscoped run alone; scoped ones may share (max 2) when their scopes are disjoint
  const editFits = (job) => {
    const edits = running().filter((e) => e.job.mode === 'edit');
    if (!edits.length) return true;
    if (!job.files || edits.some((e) => !e.job.files) || edits.length >= MAX_SCOPED_EDITS) return false;
    return edits.every((e) => !overlaps(job.files, e.job.files));
  };
  // blender and unreal are single-seat editors: one running job each (others queue)
  // A job still launching (opening its editor) holds the seat too, so two editor jobs never start together.
  const powerBusy = (p) => [...jobs.values()].some((e) => (e.job.state === 'running' || (e.launching && e.job.state === 'queued')) && e.job.powers.includes(p));
  const freebuffFull = (job) => job.worker === 'freebuff' && running().filter((e) => e.job.worker === 'freebuff').length >= MAX_FREEBUFF;
  const canRun = (job) => !['blender', 'unreal'].some((p) => job.powers.includes(p) && powerBusy(p)) && !freebuffFull(job)
    && (job.mode === 'edit' ? editFits(job) : runningCount(false) < maxRead);

  const coolingError = (worker, until) => `${worker} is cooling down until ${new Date(until).toISOString()}: delegate to another worker`;
  function pump() {
    for (const e of [...jobs.values()]) {
      // 26 Nov: two Freebuff jobs queued behind a third each launched when it failed, straight into its cooldown.
      const until = e.job.state === 'queued' && !e.launching ? coolingUntil(e.job.worker) : 0;
      if (until) { void finish(e, 'error', { error: coolingError(e.job.worker, until) }); continue; }
      if (e.job.state === 'queued' && !e.launching && canRun(e.job)) launch(e);
    }
  }

  const GIT_BOUND_MS = 10000;
  const EMPTY_BASELINE = { tracked: [], untracked: [], staged: [], all: [], fingerprints: {}, renamed: [], limited: false };
  const asBaseline = (b) => (Array.isArray(b) ? { ...EMPTY_BASELINE, tracked: b, all: b } : { ...EMPTY_BASELINE, ...b });
  // Bounded by GIT_BOUND_MS; resolves the path sets or failed.
  function boundedBaseline(cwd) {
    return new Promise((resolve) => {
      const t = setT(() => resolve({ ...EMPTY_BASELINE, failed: true }), GIT_BOUND_MS);
      Promise.resolve().then(() => gitBaseline(cwd)).then(
        (b) => { clearT(t); resolve({ ...asBaseline(b), failed: false }); },
        () => { clearT(t); resolve({ ...EMPTY_BASELINE, failed: true }); },
      );
    });
  }

  async function finish(e, state, extra = {}) {
    const { job } = e;
    if (FINAL.has(job.state) || e.finishing) return;
    e.finishing = true;
    clearT(e.timer);
    clearT(e.heartbeat);
    clearT(e.throttle);
    e.throttle = null;
    const ran = job.state === 'running';
    if (state !== 'done') { try { e.ctl.abort(); } catch { /* no-op */ } }
    if (ran) {
      // Terminal state only after changedFiles is known, so job_result never
      // sees a half-filled job. Attribution is the path delta against this
      // job's own start baseline, never the whole dirty tree.
      const after = await boundedBaseline(e.cwd);
      const failed = e.beforeFailed || after.failed;
      const delta = failed ? { observed: [], added: [], removed: [], modified: [], renamed: [] } : diffBaselines(e.before, after);
      job.changedFiles = delta.observed;
      if (failed) job.changedFilesError = true;
      const concurrent = running().filter((o) => o !== e).map((o) => o.job);
      const outside = job.files ? delta.observed.filter((p) => !inScope(p, job.files)) : [];
      const contested = delta.observed.filter((p) => concurrent.some((o) => !o.files || o.files.some((sc) => inScope(p, [sc]))));
      const uncertain = [...new Set([...outside, ...contested])].sort();
      const attributable = delta.observed.filter((p) => !uncertain.includes(p));
      const limited = !!(e.before && e.before.limited) || !!after.limited;
      job.changeAttribution = {
        observed: delta.observed, attributable, uncertain, limited,
        confidence: !delta.observed.length ? 'none' : uncertain.length ? (attributable.length ? 'mixed' : 'uncertain') : 'attributable',
        added: delta.added, removed: delta.removed, modified: delta.modified, renamed: delta.renamed,
      };
      // A shared worktree delta cannot prove which process wrote a file. A
      // read job gets a policy violation only when the change is attributable
      // to this job alone (no concurrent job scope, no outside-scope path);
      // otherwise it is surfaced as an uncertain unexpected-change warning.
      if (!failed && job.mode === 'read' && delta.observed.length && !e.adapter.command) {
        if (job.changeAttribution.confidence === 'attributable') {
          job.policyViolation = { code: 'read_job_modified_files', files: delta.observed.slice(0, 50), confidence: 'attributable' };
        } else {
          job.unexpectedChange = { code: 'read_job_unexpected_change', files: delta.observed.slice(0, 50), confidence: job.changeAttribution.confidence, note: 'Another job or the user may have changed these paths during the read job.' };
        }
      }
      // files outside the job scope, minus files that belong to a scope of a job that ran alongside it
      // Cortex edits plan.md itself while jobs run, so a change there is not the worker's.
      if (job.files) job.outOfScope = job.changedFiles.filter((p) => p !== '.cortex/plan.md' && !inScope(p, job.files) && !e.peerScopes.some((sc) => inScope(p, sc)));
      // Freebuff and Codex cannot be stopped up front, so this is their guard.
      const locked = protectedPaths(loadAllowedCommands(e.cwd));
      const guarded = job.changedFiles.filter((p) => locked.includes(p));
      // The allow-list itself stays a hard stop. A script an allowed command runs
      // is a reviewable change: Cortex often edits the harness on purpose.
      // MCP install files are hard stops too: they decide which command gets a stored key.
      const hard = (p) => p === '.cortex/allowed-commands.json' || MCP_INSTALL_PATHS.includes(p);
      const listChanged = guarded.filter(hard);
      const scripts = guarded.filter((p) => !hard(p));
      if (listChanged.length) job.outOfScope = [...new Set([...(job.outOfScope || []), ...listChanged])];
      if (scripts.length) job.scriptChanged = scripts;
    }
    Object.assign(job, extra, { state, endedAt: now() });
    if (extra.model) job.modelActive = extra.model;
    // 3.1.7 (live review N1): the model the worker's own screen showed, so a request that did not take is not recorded as met.
    else if (job.diagnostics && job.diagnostics.model && typeof job.diagnostics.model.active === 'string' && job.diagnostics.model.active) job.modelActive = job.diagnostics.model.active.slice(0, 80);
    if (ran && job.worker === 'freebuff' && e.cortexAtStart !== null) {
      const atEnd = cortexNow();
      job.diagnostics = { ...(job.diagnostics || {}), cortexConcurrent: e.cortexAtStart === true || atEnd === true ? true : atEnd === false ? false : null };
    }
    job.usage = { ...(job.usage || {}), durationMs: job.endedAt - job.startedAt };
    if (ran && e.fbBefore) {
      const overlap = Math.max(e.fbPeak || 1, running().filter((o) => o !== e && o.job.worker === 'freebuff').length + 1);
      void Promise.all([e.fbBefore, Promise.resolve().then(readFreebuffUsed).catch(() => null)]).then(([before, after]) => {
        if (!Number.isFinite(before) || !Number.isFinite(after) || after < before) return;
        job.usage = { ...(job.usage || {}), freebucks: Math.round(((after - before) / overlap) * 100) / 100 };
        job.usageStatus = overlap > 1 ? 'estimated-shared' : 'measured';
        emit(job);
      });
    }
    // Stage diagnostics are persisted with the job and as one line in its full
    // log. Keep them for normal turns too, so the next silent turn is comparable.
    if (job.diagnostics && typeof job.diagnostics === 'object' && job.worker === 'freebuff') {
      if (job.state === 'done' && !String(job.result || '').trim()) job.diagnostics.emptyTurnReason = emptyTurnReason(job.diagnostics);
      appendJobLog(job.id, `[diagnostics] ${JSON.stringify(job.diagnostics)}\n`);
    }
    if (job.result) {
      const rep = parseCortexResult(job.result);
      if (rep) job.report = rep;
      // A Freebuff edit turn that ends without its cortex-result block often stopped mid-task
      // (13 Nov, job 8a81f04b: "Let me grab those quickly." with files half-edited). Say so.
      // 15 Nov: read jobs too ("I now have most evidence. A couple of remaining checks I'd like:").
      else if (job.state === 'done' && job.worker === 'freebuff') {
        job.report = { status: 'partial', summary: '', accomplished: [], blockers: [],
          remaining: [job.mode === 'edit'
            ? 'The worker ended without its cortex-result block, so it may have stopped early: check the diff before building on it.'
            : 'The worker ended without its cortex-result block, so it may have stopped mid-investigation: its last message may not be the answer.'] };
      }
      job.summary = (rep && rep.summary) || job.result.trim().slice(0, 500);
    }
    // Freebuff runs its own commands, so the allow-list is enforced in the task
    // text and reviewed from the `$ cmd` progress lines; the app cannot block them.
    if (job.worker === 'freebuff' && Array.isArray(job.powers) && job.powers.includes('shell')) {
      const permitted = ['git status', 'git diff', 'git log', ...(Array.isArray(job.allowedCommands) ? job.allowedCommands : [])];
      const seen = [...String(job.output || '').matchAll(/^\$\s+(.+)$/gm)].map((m) => m[1].trim());
      // A chained or redirected command passes only as an exact allowed entry, so
      // `git status && curl x` is not taken for `git status`.
      const chained = (cmd) => /[;&|`<>\n]|\$\(/.test(cmd);
      const unlisted = seen.filter((cmd) => !permitted.some((p) => cmd === p || (!chained(cmd) && cmd.startsWith(`${p} `))));
      if (unlisted.length) job.shellReview = { unlisted: [...new Set(unlisted)].slice(0, 10) };
    }
    // A successful edit that touched nothing is not done: the worker may have
    // exited early or refused silently (the 2.5.2 Freebuff jobs). Keep the last
    // 20 output lines so the review has something concrete to read.
    const explained = !!(job.summary && job.summary.trim()) || !!(job.report && String(job.report.summary || '').trim());
    const emptyResult = !String(job.result || '').trim();
    const toolCalls = Number(job.diagnostics && job.diagnostics.progress && job.diagnostics.progress.toolCalls) || 0;
    // 3.1.7 (live review N2): an empty turn with no tool call is no_output in every mode, edits included:
    // "no changes" told Cortex the worker looked and found nothing, and it cleared the empty-turn health count.
    const silent = job.state === 'done' && emptyResult && toolCalls === 0;
    if (!silent && job.state === 'done' && job.mode === 'edit' && (!job.changedFiles || job.changedFiles.length === 0) && !explained) {
      job.state = 'no_changes';
      const tail = String(job.output || '').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-OUTPUT_TAIL_LINES);
      job.outputTail = tail.length ? tail.join('\n') : '(worker produced no output)';
      job.summary = `no changes: ${job.outputTail.split('\n').slice(-1)[0].slice(0, 180)}`;
    } else if (silent) {
      // Empty text with no tool calls is a failed turn in every mode.
      job.state = 'no_output';
      const tail = String(job.output || '').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-OUTPUT_TAIL_LINES);
      job.outputTail = tail.length ? tail.join('\n') : '(worker produced no output)';
      job.summary = `no output: ${(job.diagnostics && job.diagnostics.emptyTurnReason) || 'no assistant text or tool call'}`;
    }
    if (job.state === 'no_output') {
      const count = (workerHealth.get(job.worker)?.count || 0) + 1;
      workerHealth.set(job.worker, {
        count, reason: `no output on ${count} consecutive ${count === 1 ? 'job' : 'jobs'}: ${(job.diagnostics && job.diagnostics.emptyTurnReason) || 'empty turn'}`, jobId: job.id, at: job.endedAt,
      });
    } else if (FINAL.has(job.state)) {
      workerHealth.delete(job.worker);
    }
    if (job.worker === 'freebuff' && job.state !== 'error' && job.state !== 'cancelled') cliDownCount = 0; // the CLI started
    if (FINAL.has(job.state) && job.state !== 'error' && job.state !== 'cancelled') rateStrikes.delete(job.worker);
    if (job.state === 'error' && (RATE_RE.test(job.error || '') || (job.rateLimit && job.rateLimit.status === 429))) {
      // A quota error that names its reset ("Resets in 71h44m5s", Antigravity 30 Nov) cools until then:
      // 10 minutes would tell Cortex the worker was free again, only for the next job to fail the same way.
      const resets = /resets? in\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?!s))?\s*(?:(\d+)\s*s)?/i.exec(job.error || '');
      const resetMs = resets && (resets[1] || resets[2] || resets[3]) ? (((Number(resets[1]) || 0) * 60 + (Number(resets[2]) || 0)) * 60 + (Number(resets[3]) || 0)) * 1000 : null;
      const retry = job.rateLimit && Number.isFinite(job.rateLimit.retryAfterMs) ? job.rateLimit.retryAfterMs : resetMs;
      // A billing quota (Codex 1 Dec: "Quota exceeded. Check your plan and billing details.") does not come back in
      // 10 minutes: cool for 6 hours and end quietly, so Cortex is not woken just to fail the same way.
      const billing = retry === null && BILLING_RE.test(job.error || '');
      const strikes = (rateStrikes.get(job.worker) || 0) + 1;
      rateStrikes.set(job.worker, strikes);
      const grow = (base, max) => Math.min(base * 2 ** (strikes - 1), max);
      const cooldownMs = billing ? grow(BILLING_COOLDOWN_MS, BILLING_MAX_MS) : retry === null ? grow(COOLDOWN_MS, RATE_MAX_MS) : Math.max(0, retry);
      const start = now();
      const until = start + cooldownMs;
      job.cooldownStart = start;
      job.cooldownUntil = until;
      cooldowns.set(job.worker, until);
      scheduleCooldownEnd(job.worker, until, { quiet: billing || strikes > 1 });
      if (job.rateLimit) {
        const body = String(job.rateLimit.body || '').replace(/\s+/g, ' ').slice(0, 600);
        appendJobLog(job.id, `[rate-limit] status=${job.rateLimit.status} retry-after=${job.rateLimit.retryAfter || '(none)'} request-id=${job.rateLimit.requestId || '(none)'} body=${body || '(empty)'}\n`);
      }
    // 19 Nov: Freebuff's CLI stuck on its Connecting screen twice in a row; Cortex kept trying it.
    // A CLI that cannot start cools for 10 minutes like a rate limit, so Cortex routes elsewhere.
    // 22-23 Nov: 8 of 8 Freebuff jobs hit this while a home network link was down (1-2 s round trips), and each
    // cooldown end woke Cortex (about 150k tokens of context) only for the next job to fail the same way. Repeats
    // now cool longer (10, 30, then 60 minutes) and end quietly: Freebuff is routable again, Cortex is not woken.
    // 26 Nov: "Freebuff session over" (FREEBUFF_SESSION_OVER): the free session ended and the CLI holds messages
    // until it rejoins. Every new job failed in seconds or hung; it cools the same way.
    } else if (job.state === 'error' && job.worker === 'freebuff' && /FREEBUFF_CLI_NOT_READY|FREEBUFF_SESSION_OVER/.test(job.error || '')) {
      cliDownCount += 1;
      const net = typeof networkNote === 'function' ? (() => { try { return networkNote(); } catch { return null; } })() : null;
      if (net) job.error = `${job.error} (${net})`;
      const start = now();
      job.cooldownStart = start;
      job.cooldownUntil = start + Math.min(CLI_DOWN_COOLDOWN_MS * 3 ** (cliDownCount - 1), CLI_DOWN_MAX_MS);
      cooldowns.set(job.worker, job.cooldownUntil);
      scheduleCooldownEnd(job.worker, job.cooldownUntil, { quiet: cliDownCount > 1 });
      appendJobLog(job.id, `[cooldown] freebuff ${/SESSION_OVER/.test(job.error) ? 'session over' : 'CLI did not start'}: cooling until ${new Date(job.cooldownUntil).toISOString()}
`);
    }
    pruneJobLogs();
    emit(job);
    pump();
    prune();
  }

  function heartbeat(e) {
    e.heartbeat = setT(() => {
      const { job } = e;
      if (job.state !== 'running' || e.finishing) return;
      const quietMs = now() - (job.lastOutputAt || job.startedAt);
      if (quietMs >= HEARTBEAT_MS) appendJobLog(job.id, `[waiting ${new Date(now()).toISOString()}] no output for ${Math.round(quietMs / 60000)}m
`);
      heartbeat(e);
    }, HEARTBEAT_MS);
    if (e.heartbeat && e.heartbeat.unref) e.heartbeat.unref();
  }

  function onLine(e, line) {
    const { job } = e;
    if (job.state !== 'running' || e.finishing) return;
    const text = String(line);
    job.lastOutputAt = now();
    job.output += text + '\n';
    appendJobLog(job.id, text + '\n');
    if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(job.output.length - MAX_OUTPUT);
    if (text.trim()) job.lastLine = text.trim();
    const wait = e.lastEmit + OUTPUT_THROTTLE_MS - now();
    if (wait <= 0) { e.lastEmit = now(); emit(job); return; }
    if (e.throttle) return;
    e.throttle = setT(() => {
      e.throttle = null;
      if (job.state === 'running' && !e.finishing) { e.lastEmit = now(); emit(job); }
    }, wait);
  }

  async function launch(e) {
    const { job } = e;
    if (e.launching) return;
    e.launching = true;
    // A per-job config is written and checked before the job becomes running:
    // a missing connector must fail before the model ever starts.
    try {
      if (typeof e.adapter.prepare === 'function') e.prepared = await e.adapter.prepare({ powers: job.powers, cwd: e.cwd, model: job.model });
      // Editor jobs: open the editor first when the user allowed it (Settings, Editors).
      const editor = ensureEditor ? ['unreal', 'blender'].find((p) => job.powers.includes(p)) : null;
      if (editor) {
        const r = await ensureEditor(editor, job, (line) => appendJobLog(job.id, `[editor ${new Date(now()).toISOString()}] ${line}
`));
        if (r && r.ok === false) throw new Error(`editor did not open: ${r.reason}`);
      } else if (closeEditorForBuild && isBuildJob(job)) {
        // An editor build fails on locked DLLs while Unreal is open; the idle closer may not have run yet.
        const r = await closeEditorForBuild(job, (line) => appendJobLog(job.id, `[editor ${new Date(now()).toISOString()}] ${line}
`));
        if (r && r.ok === false) throw new Error(`editor still open before the build: ${r.reason}`);
      }
    } catch (err) {
      e.launching = false;
      await finish(e, 'error', { error: err && err.message ? err.message : String(err) });
      return;
    }
    e.launching = false;
    if (job.state !== 'queued') { try { e.prepared?.cleanup?.(); } catch { /* best effort */ } return; }
    job.state = 'running';
    job.startedAt = now();
    job.modelActive = job.model || null;
    e.timer = setT(() => finish(e, 'timeout', { error: 'timed out' }), e.adapter.timeoutMs || timeoutMs); // the app's command runner allows hours
    appendJobLog(job.id, `[started ${new Date(job.startedAt).toISOString()}] ${[job.worker, job.model, job.mode].filter(Boolean).join(' ')}
`);
    heartbeat(e);
    emit(job);
    // After emit, Cortex has seen this job as running; sample with that state.
    if (job.worker === 'freebuff') e.cortexAtStart = cortexNow();
    if (job.worker === 'freebuff' && readFreebuffUsed) {
      e.fbBefore = Promise.resolve().then(readFreebuffUsed).catch(() => null);
      e.fbPeak = running().filter((o) => o.job.worker === 'freebuff').length;
    }
    if (beforeEditorJob && job.powers.includes('unreal')) { try { await beforeEditorJob(job); } catch { /* best effort: the job still runs */ } }
    // Snapshot the working tree before the adapter runs. All three path sets
    // are captured; finish compares only the union's delta.
    try { const base = await boundedBaseline(e.cwd); e.before = base; e.beforeFailed = base.failed; } catch { e.before = null; e.beforeFailed = true; }
    if (job.state !== 'running') return;
    // scoped edit jobs running side by side: each remembers the other's scope so it is not blamed for it
    if (job.files) for (const o of running()) if (o !== e && o.job.files) { e.peerScopes.push(o.job.files); o.peerScopes.push(job.files); }
    try {
      const runOnce = () => e.adapter.run({ task: e.adapter.rawTask ? job.task : job.task + RESULT_INSTRUCTION, mode: job.mode, powers: job.powers, cwd: e.cwd, model: job.model, ...(job.files ? { files: job.files } : {}), ...(e.env ? { env: e.env } : {}), signal: e.ctl.signal, onLine: (l) => onLine(e, l), ...(e.prepared || {}) });
      const runStart = now();
      let res = await runOnce();
      // Freebuff sometimes ends a turn within seconds without one tool call
      // (a service blip, 2026-11-08). Retry once on the same model before it
      // counts as a failure, so Cortex does not reroute to a Claude worker.
      const empty = (r) => !String((r && r.result) || '').trim() && (r && r.diagnostics && r.diagnostics.progress ? r.diagnostics.progress.toolCalls === 0 : true);
      // An idle stall (a command hung mid-turn) is not retried: the worker may have half-edited files.
      const stalled = !!(res && res.diagnostics && res.diagnostics.turn && res.diagnostics.turn.stalled && res.diagnostics.turn.stalled !== 'idle');
      if (job.worker === 'freebuff' && empty(res) && (stalled || now() - runStart < 30000) && !e.ctl.signal.aborted) {
        appendJobLog(job.id, `[retry ${new Date(now()).toISOString()}] ${stalled ? (res.diagnostics.turn.stalled === 'silent' ? 'no Freebuff activity at all' : 'turn stalled waiting for input') : 'empty turn with no tool call'}; retrying once in ${Math.round(fastRetryMs / 1000)}s
`);
        await new Promise((r) => { const t = setT(r, fastRetryMs); e.ctl.signal.addEventListener('abort', () => { clearT(t); r(); }, { once: true }); });
        if (!e.ctl.signal.aborted) res = await runOnce();
      }
      finish(e, 'done', { usage: res && res.usage, result: res && res.result !== undefined ? String(res.result) : '', unrestricted: !!(res && res.unrestricted), sandboxed: !!(res && res.sandboxed), ...(res && res.model ? { model: res.model } : {}), ...(res && res.diagnostics ? { diagnostics: res.diagnostics } : {}) });
    } catch (err) {
      const rateLimit = err && err.rateLimit && err.rateLimit.status === 429 ? err.rateLimit : null;
      finish(e, 'error', { error: err && err.message ? err.message : String(err), ...(rateLimit ? { rateLimit } : {}), ...(err && err.diagnostics ? { diagnostics: err.diagnostics } : {}) });
    } finally {
      try { e.prepared?.cleanup?.(); } catch { /* best effort */ }
    }
  }

  return {
    start({ worker, task, mode, powers, files, retryOf, model, reason, taskId, map, env }) {
      const cwd = getProjectPath();
      if (!cwd) throw new Error('no project loaded');
      const adapter = adapters[worker];
      if (!adapter) throw new Error('unknown worker');
      const until = coolingUntil(worker);
      if (until) throw new Error(coolingError(worker, until));
      const ps = validatePowers(worker, powers);
      // Capability truth before a job exists: never create a job that will run
      // without a connector it explicitly requested.
      if (typeof adapter.preflight === 'function') adapter.preflight({ worker, powers: ps, cwd });
      const allowedCommands = ps.includes('shell') ? loadAllowedCommands(cwd) : [];
      if (worker === 'freebuff') {
        task += '\n\nEDITORS: Do not use Unreal Editor or Blender connectors or tools, even if your CLI lists them. Another worker owns the editors.';
      }
      if (worker === 'freebuff' && ps.includes('shell')) {
        task += `\n\nSHELL LIMIT: Freebuff runs its own commands, and Cortex cannot intercept them. Use only git status, git diff, git log${allowedCommands.length ? `, ${allowedCommands.join(', ')}` : ''}. Do not run any other command.`;
      }
      if (String(worker).startsWith('claude') && ps.includes('shell')) {
        task += `\n\nSHELL FORM: The working directory is already the project root. Make each shell call exactly one allowed command, typed as listed with forward slashes and no cmd /c wrapper: git status, git diff, git log${allowedCommands.length ? `, ${allowedCommands.join(', ')}` : ''}. Do not add cd, ;, &&, a pipe, a redirect or echo: those calls are refused. The tool reports a failed command's exit code. Read logs with the file tools.`;
      }
      const scope = normalizeScope(files);
      let attempt = 1;
      let linkedTask = typeof taskId === 'string' && /^tsk_[a-f0-9]{12}$/.test(taskId) ? taskId : null;
      if (retryOf) {
        const prev = jobs.get(retryOf);
        if (!prev) throw new Error('unknown retryOf job');
        if (prev.job.taskId && linkedTask && prev.job.taskId !== linkedTask) throw new Error('retry must keep the same taskId');
        if (prev.job.taskId) linkedTask = prev.job.taskId;
        attempt = (prev.job.attempt || 1) + 1;
        if (attempt > MAX_ATTEMPTS) throw new Error(`retry limit reached (${MAX_ATTEMPTS} attempts): stop and ask the user`);
      }
      const job = {
        id: crypto.randomBytes(4).toString('hex'), worker, task, mode: mode === 'edit' ? 'edit' : 'read',
        powers: ps, ...(ps.includes('shell') ? { allowedCommands } : {}), state: 'queued', startedAt: now(), lastLine: '', output: '', unrestricted: false, sandboxed: false,
        taskLength: task.length, modelRequested: model || null, project: cwd,
        ...(scope ? { files: scope } : {}), ...(typeof map === 'string' && MAP_RE.test(map) && (powers || []).includes('unreal') ? { map } : {}), ...(model ? { model } : {}), ...(reason ? { reason: String(reason).trim().slice(0, 200) } : {}), ...(retryOf ? { retryOf } : {}), ...(linkedTask ? { taskId: linkedTask } : {}), attempt,
        ...(worker === 'freebuff' ? { usageStatus: 'unavailable' } : {}),
      };
      const e = { peerScopes: [], job, ctl: new AbortController(), timer: null, throttle: null, lastEmit: 0, before: null, beforeFailed: false, cwd, adapter, cortexAtStart: null, prepared: null, launching: false };
      // run_command env values live on the internal entry only: never on the job, so the list, the journal and the UI never see them.
      if (env && Object.keys(env).length) e.env = { ...env };
      jobs.set(job.id, e);
      emit(job);
      pump();
      return job;
    },
    // true while an unreal job holds the editor: Cortex must not drive it
    editorBusy: () => powerBusy('unreal'),
    coolingUntil,
    workerHealth: healthOf,
    get: (id) => jobs.get(id)?.job || null,
    list: () => [...jobs.values()].map((e) => e.job),
    // Seed durable history after a restart. A job that was live when the process
    // died cannot still be running, so it becomes an explicit error instead of a ghost.
    restore(saved) {
      const out = [];
      for (const raw of Array.isArray(saved) ? saved : []) {
        if (!raw || typeof raw.id !== 'string' || jobs.has(raw.id)) continue;
        const wasFinal = FINAL.has(raw.state);
        const state = wasFinal ? raw.state : 'error';
        const startedAt = Number.isFinite(raw.startedAt) ? raw.startedAt : now();
        const endedAt = Number.isFinite(raw.endedAt) ? raw.endedAt : now();
        const job = {
          id: raw.id, worker: String(raw.worker || 'unknown'), task: String(raw.task || '').slice(0, 20000),
          mode: raw.mode === 'edit' ? 'edit' : 'read', state, startedAt, endedAt, lastLine: '', unrestricted: false, sandboxed: false,
          ...(typeof raw.model === 'string' ? { model: raw.model.slice(0, 80) } : {}),
          ...(typeof raw.project === 'string' ? { project: raw.project.slice(0, 400) } : {}),
          ...(typeof raw.reason === 'string' ? { reason: raw.reason.slice(0, 200) } : {}),
          ...(typeof raw.summary === 'string' ? { summary: raw.summary.slice(0, 4000) } : {}),
          ...(Number.isFinite(raw.taskLength) ? { taskLength: raw.taskLength } : {}),
          ...(typeof raw.taskId === 'string' && /^tsk_[a-f0-9]{12}$/.test(raw.taskId) ? { taskId: raw.taskId } : {}),
          ...(typeof raw.modelRequested === 'string' ? { modelRequested: raw.modelRequested.slice(0, 80) } : {}),
          ...(typeof raw.modelActive === 'string' ? { modelActive: raw.modelActive.slice(0, 80) } : {}),
          ...(Number.isFinite(raw.resultReadAt) ? { resultReadAt: raw.resultReadAt } : {}),
          ...(Number.isFinite(raw.cooldownStart) ? { cooldownStart: raw.cooldownStart } : {}),
          ...(Number.isFinite(raw.cooldownUntil) ? { cooldownUntil: raw.cooldownUntil } : {}),
          ...(raw.rateLimit && typeof raw.rateLimit === 'object' ? { rateLimit: raw.rateLimit } : {}),
          ...(typeof raw.error === 'string' ? { error: raw.error.slice(0, 2000) } : {}),
          ...(!wasFinal ? { error: 'interrupted by app restart' } : {}),
          ...(Array.isArray(raw.changedFiles) ? { changedFiles: raw.changedFiles.filter((x) => typeof x === 'string').slice(0, 100) } : {}),
          ...(Array.isArray(raw.outOfScope) ? { outOfScope: raw.outOfScope.filter((x) => typeof x === 'string').slice(0, 100) } : {}),
          ...(Array.isArray(raw.scriptChanged) ? { scriptChanged: raw.scriptChanged.filter((x) => typeof x === 'string').slice(0, 100) } : {}),
          ...(raw.usage && typeof raw.usage === 'object' ? { usage: raw.usage } : {}),
          ...(raw.report && typeof raw.report === 'object' ? { report: raw.report } : {}),
          ...(Number.isInteger(raw.attempt) ? { attempt: raw.attempt } : {}),
          ...(typeof raw.outputTail === 'string' ? { outputTail: raw.outputTail.slice(0, 4000) } : {}),
          ...(Array.isArray(raw.powers) ? { powers: raw.powers.filter((x) => typeof x === 'string').slice(0, 8) } : {}),
          ...(raw.shellReview && typeof raw.shellReview === 'object' ? { shellReview: raw.shellReview } : {}),
          ...(raw.diagnostics && typeof raw.diagnostics === 'object' ? { diagnostics: raw.diagnostics } : {}),
          ...(['unavailable', 'measured', 'estimated-shared'].includes(raw.usageStatus) ? { usageStatus: raw.usageStatus } : {}),
        };
        jobs.set(job.id, { restored: true, job });
        if (job.cooldownUntil > now()) {
          cooldowns.set(job.worker, job.cooldownUntil);
          scheduleCooldownEnd(job.worker, job.cooldownUntil);
        }
        out.push(job);
      }
      prune();
      return out;
    },
    cancel(id) {
      const e = jobs.get(id);
      if (e) finish(e, 'cancelled');
    },
    // Attach a historical job to a task without rerunning it. Task acceptance
    // remains a separate desktop action.
    setTask(id, taskId) {
      const e = jobs.get(id);
      if (!e || typeof taskId !== 'string' || !/^tsk_[a-f0-9]{12}$/.test(taskId)) return null;
      if (e.job.taskId && e.job.taskId !== taskId) throw new Error('job is already linked to another task');
      if (e.job.taskId === taskId) return e.job;
      e.job.taskId = taskId;
      emit(e.job);
      return e.job;
    },
    // Reading a result clears the dashboard review prompt; finishing alone does not.
    markRead(id) {
      const e = jobs.get(id);
      if (!e) return null;
      if (e.job.result && !Number.isFinite(e.job.resultReadAt)) { e.job.resultReadAt = now(); emit(e.job); }
      else if (!FINAL.has(e.job.state)) {
        e.job.diagnostics = { ...(e.job.diagnostics || {}), resultReadBeforeFinish: true };
        emit(e.job);
      }
      return e.job;
    },
    cancelAll() { for (const e of [...jobs.values()]) finish(e, 'cancelled'); },
    onCooldownEnd(cb) { cooldownEndListeners.add(cb); return () => cooldownEndListeners.delete(cb); },
    onUpdate(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}

module.exports = { reportedProblem, isBuildJob, createJobRunner, defaultGitBaseline, defaultGitChanged, defaultDiffStat, defaultFileDiff, parseGitStatus, parseCortexResult, normalizeScope, emptyTurnReason, RATE_RE, diffBaselines, fingerprintPaths };

'use strict';
const fsDefault = require('node:fs');
const path = require('node:path');
const { readJsonKeep } = require('./json-file');

const MAX_JOBS = 50;
// The newest jobs, plus any older job whose cooldown is still running: Antigravity said "Resets in 165h32m30s"
// on 1 Dec, and at about 40 jobs a day that job left the journal long before the reset, so a restart forgot it.
const keep = (list, at = Date.now()) => [...list.slice(0, -MAX_JOBS).filter((r) => r && Number.isFinite(r.cooldownUntil) && r.cooldownUntil > at), ...list.slice(-MAX_JOBS)];
const DEFAULT_DEBOUNCE_MS = 350;

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const paths = (v, max = 100) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max) : undefined);

/** The durable subset of a job: no task output, no full result, no prompts from other workers. */
function toRecord(job) {
  if (!job || typeof job.id !== 'string' || !job.id) return null;
  const report = job.report && typeof job.report === 'object' ? {
    status: ['done', 'partial', 'blocked'].includes(job.report.status) ? job.report.status : 'partial',
    summary: str(job.report.summary, 2000) || '',
    accomplished: Array.isArray(job.report.accomplished) ? job.report.accomplished.map(String).slice(0, 20) : [],
    remaining: Array.isArray(job.report.remaining) ? job.report.remaining.map(String).slice(0, 20) : [],
    blockers: Array.isArray(job.report.blockers) ? job.report.blockers.map(String).slice(0, 20) : [],
  } : undefined;
  return {
    id: job.id,
    worker: str(job.worker, 100) || 'unknown',
    task: str(job.task, 20000) || '',
    mode: job.mode === 'edit' ? 'edit' : 'read',
    state: str(job.state, 20) || 'error',
    startedAt: Number.isFinite(job.startedAt) ? job.startedAt : Date.now(),
    ...(Number.isFinite(job.endedAt) ? { endedAt: job.endedAt } : {}),
    ...(str(job.model, 80) ? { model: str(job.model, 80) } : {}),
    ...(str(job.project, 400) ? { project: str(job.project, 400) } : {}),
    ...(str(job.reason, 200) ? { reason: str(job.reason, 200) } : {}),
    ...(Number.isFinite(job.taskLength) ? { taskLength: job.taskLength } : {}),
    ...(str(job.taskId, 40) ? { taskId: str(job.taskId, 40) } : {}),
    ...(str(job.modelRequested, 80) ? { modelRequested: str(job.modelRequested, 80) } : {}),
    ...(str(job.modelActive, 80) ? { modelActive: str(job.modelActive, 80) } : {}),
    ...(Number.isFinite(job.resultReadAt) ? { resultReadAt: job.resultReadAt } : {}),
    ...(Number.isFinite(job.cooldownStart) ? { cooldownStart: job.cooldownStart } : {}),
    ...(Number.isFinite(job.cooldownUntil) ? { cooldownUntil: job.cooldownUntil } : {}),
    ...(job.rateLimit && typeof job.rateLimit === 'object' ? {
      rateLimit: {
        status: Number.isFinite(job.rateLimit.status) ? job.rateLimit.status : 429,
        retryAfter: str(job.rateLimit.retryAfter, 80),
        retryAfterMs: Number.isFinite(job.rateLimit.retryAfterMs) ? job.rateLimit.retryAfterMs : null,
        requestId: str(job.rateLimit.requestId, 200),
        body: str(job.rateLimit.body, 800) || '',
      },
    } : {}),
    ...(str(job.summary, 4000) ? { summary: str(job.summary, 4000) } : {}),
    ...(str(job.error, 2000) ? { error: str(job.error, 2000) } : {}),
    ...(str(job.outputTail, 4000) ? { outputTail: str(job.outputTail, 4000) } : {}),
    ...(Array.isArray(job.powers) ? { powers: job.powers.filter((p) => typeof p === 'string').slice(0, 8) } : {}),
    ...(paths(job.changedFiles) ? { changedFiles: paths(job.changedFiles) } : {}),
    ...(paths(job.outOfScope) ? { outOfScope: paths(job.outOfScope) } : {}),
    ...(job.usage && typeof job.usage === 'object' ? { usage: job.usage } : {}),
    ...(report ? { report } : {}),
    ...(Number.isInteger(job.attempt) ? { attempt: job.attempt } : {}),
    ...(job.diagnostics && typeof job.diagnostics === 'object' ? { diagnostics: job.diagnostics } : {}),
    ...(Array.isArray(job.validators) ? { validators: job.validators.slice(0, 30) } : {}),
    ...(['unavailable', 'measured', 'estimated-shared'].includes(job.usageStatus) ? { usageStatus: job.usageStatus } : {}),
  };
}

/**
 * Debounced, atomic job history. The caller still owns the live in-memory jobs;
 * this file is only a restart bridge. `flush()` is synchronous so quit can wait.
 */
function createJobJournal({
  file, fs = fsDefault, debounceMs = DEFAULT_DEBOUNCE_MS,
  setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout, log = console.warn,
}) {
  let timer = null;
  let pending = null;

  function writeNow(jobs) {
    const records = keep((Array.isArray(jobs) ? jobs : []).map(toRecord).filter(Boolean));
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(records), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
  }

  function flush() {
    if (timer) { clearT(timer); timer = null; }
    if (!pending) return false;
    writeNow(pending);
    pending = null;
    return true;
  }

  return {
    file,
    /** Read the last durable records. A missing or corrupt journal means no history; a corrupt one is kept aside. */
    load() {
      const list = readJsonKeep(file, fs, log);
      return Array.isArray(list) ? keep(list) : [];
    },
    /** Coalesce frequent output updates into one atomic write. */
    save(jobs) {
      pending = Array.isArray(jobs) ? [...jobs] : [];
      if (timer) return;
      timer = setT(flush, debounceMs);
      if (timer && timer.unref) timer.unref();
    },
    flush,
  };
}

module.exports = { createJobJournal, toRecord, MAX_JOBS };

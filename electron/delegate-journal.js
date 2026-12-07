'use strict';
const crypto = require('node:crypto');
const fsDefault = require('node:fs');
const path = require('node:path');
const { readJsonKeep } = require('./json-file');

const MAX_ATTEMPTS = 200;
const str = (v, max) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const arr = (v, max = 50) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max) : []);

/** A safe, bounded attempt record. No task text or published tool output is stored. */
function toAttempt(input = {}, at = Date.now()) {
  const accepted = input.accepted === true;
  return {
    id: str(input.id, 40) || crypto.randomBytes(6).toString('hex'),
    at: Number.isFinite(input.at) ? input.at : at,
    worker: str(input.worker, 100),
    mode: str(input.mode, 20),
    model: str(input.model, 80),
    chosenModel: str(input.chosenModel, 80),
    requestedPowers: arr(input.requestedPowers, 8),
    grantedPowers: arr(input.grantedPowers, 8),
    files: arr(input.files, 50),
    reason: str(input.reason, 500),
    accepted,
    rejectionReason: accepted ? null : str(input.rejectionReason, 1000),
    jobId: accepted ? str(input.jobId, 40) : null,
    ...(str(input.taskId, 40) ? { taskId: str(input.taskId, 40) } : {}),
    taskLength: Number.isFinite(input.taskLength) ? input.taskLength : null,
  };
}

/**
 * Append-only, atomic delegate history. Records every attempt before the error is
 * returned, so a rejected call cannot disappear from the UI.
 */
function createDelegateJournal({ file, fs = fsDefault, max = MAX_ATTEMPTS, now = Date.now, onRecord = null, log = console.warn } = {}) {
  let attempts = [];
  // A missing or corrupt journal means no history; a corrupt one is kept aside.
  const raw = readJsonKeep(file, fs, log);
  if (Array.isArray(raw)) attempts = raw.map((x) => toAttempt(x, now())).slice(-max);

  function writeNow() {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(attempts), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
  }

  return {
    file,
    list: () => attempts.map((x) => ({ ...x, requestedPowers: [...x.requestedPowers], grantedPowers: [...x.grantedPowers], files: [...x.files] })),
    record(input) {
      const entry = toAttempt(input, now());
      attempts.push(entry);
      if (attempts.length > max) attempts = attempts.slice(-max);
      writeNow();
      if (typeof onRecord === 'function') { try { onRecord({ ...entry }); } catch { /* UI updates are best effort */ } }
      return { ...entry };
    },
  };
}

module.exports = { createDelegateJournal, toAttempt, MAX_ATTEMPTS };

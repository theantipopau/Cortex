'use strict';
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_LOCK_MESSAGE = 'Another Cortex instance owns this project';
const LOCK_FILE = path.join('.cortex', 'project.lock');

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function readLock(file, f) {
  try {
    const value = JSON.parse(f.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Claim a project's `.cortex` folder for this process. A live owner blocks the
 * claim; a malformed or dead lock is replaced. The returned lease only removes
 * the file it wrote, so a stale takeover can never delete the new owner.
 */
function acquireProjectLock(projectPath, options = {}) {
  const f = options.fs || fs;
  const pid = options.pid || process.pid;
  const now = options.now || Date.now;
  const isAlive = options.isAlive || processIsAlive;
  const file = path.join(projectPath, LOCK_FILE);
  f.mkdirSync(path.dirname(file), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt++) {
    const startedAt = new Date(now()).toISOString();
    let fd = null;
    try {
      fd = f.openSync(file, 'wx', 0o600);
      f.writeFileSync(fd, JSON.stringify({ pid, startedAt }), 'utf8');
      f.closeSync(fd);
      fd = null;
      let released = false;
      return {
        file,
        pid,
        startedAt,
        release() {
          if (released) return;
          released = true;
          const current = readLock(file, f);
          if (!current || current.pid !== pid || current.startedAt !== startedAt) return;
          try { f.unlinkSync(file); } catch { /* another cleanup already removed it */ }
        },
      };
    } catch (e) {
      if (fd !== null) { try { f.closeSync(fd); } catch { /* closed */ } }
      if (!e || e.code !== 'EEXIST') throw e;
      const current = readLock(file, f);
      if (current && current.pid !== pid && isAlive(current.pid)) throw new Error(PROJECT_LOCK_MESSAGE);
      try { f.unlinkSync(file); } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== 'ENOENT') throw unlinkError;
      }
    }
  }
  throw new Error(PROJECT_LOCK_MESSAGE);
}

module.exports = { PROJECT_LOCK_MESSAGE, LOCK_FILE, acquireProjectLock, processIsAlive };

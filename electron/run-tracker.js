'use strict';
const crypto = require('node:crypto');

/** One autopilot run at a time with a hard time budget (default 2 h). */
function createRunTracker({ now = Date.now, maxMs = 7200000 } = {}) {
  let run = null;
  const status = () => (run ? { goal: run.goal, startedAt: run.startedAt, deadline: run.deadline, remainingMs: run.deadline - now() } : null);
  return {
    start(goal) {
      const startedAt = now();
      run = { goal: String(goal), startedAt, deadline: startedAt + maxMs };
      return { runId: crypto.randomBytes(4).toString('hex'), deadline: run.deadline };
    },
    end() { const s = status(); run = null; return s; },
    status,
  };
}

module.exports = { createRunTracker };

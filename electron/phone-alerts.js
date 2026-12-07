'use strict';

// What reaches the phone as a Web Push alert (3.1.6): every new open decision card, attention
// matters of severity critical or action (a changed fingerprint may alert again), and every
// Autopilot end. Not degraded/info matters or ordinary job ends. Run-end titles are fixed so the
// goal text never leaves the PC; phone-push.js redacts the other titles.
const MAX_KEYS = 500;
const URGENT = new Set(['critical', 'action']);

function createPhoneAlerts({ push, now = Date.now }) {
  let runs = 0;
  const seen = new Set(); // insertion-ordered; oldest dropped past MAX_KEYS
  const remember = (key) => { seen.add(key); if (seen.size > MAX_KEYS) seen.delete(seen.values().next().value); };
  const fire = (key, payload) => {
    if (seen.has(key)) return;
    remember(key);
    Promise.resolve(push.notify(payload)).catch(() => {});
  };
  const decisionKeys = (open) => (Array.isArray(open) ? open : []).filter((d) => d && d.id && (!d.state || d.state === 'open')).map((d) => [`d:${d.id}`, d]);
  const attentionKeys = (items) => (Array.isArray(items) ? items : []).filter((i) => i && i.id && URGENT.has(i.severity) && i.state === 'active').map((i) => [`a:${i.id}|${i.fingerprint}`, i]);
  return {
    /** 3.1.7 (R7): marks what is already open at start as alerted, so a restart does not push it again. */
    seed({ decisions = [], attention = [] } = {}) {
      for (const [key] of [...decisionKeys(decisions), ...attentionKeys(attention)]) remember(key);
    },
    decisions(open) {
      for (const [key, d] of decisionKeys(open)) fire(key, { id: d.id, kind: 'decision', title: String(d.question || 'Cortex needs a decision') });
    },
    attention(items) {
      for (const [key, i] of attentionKeys(items)) fire(key, { id: i.id, kind: 'attention', title: String(i.title || 'Cortex needs you') });
    },
    runEnded({ kind }) {
      const id = `run-${now()}-${++runs}`;
      fire(`r:${id}`, { id, kind: 'run', title: kind === 'done' ? 'Autopilot finished' : 'Autopilot stopped: Cortex needs you' });
    },
    _size: () => seen.size, // test hook
  };
}

module.exports = { createPhoneAlerts };

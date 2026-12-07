'use strict';

// A paused notice means Cortex is waiting on the user. When no decision card is
// open, the notice itself becomes a blocker card, so it shows in Your input
// instead of only as a toast (2.8.3: four open choices were lost in prose).
const DEDUPE_MS = 10 * 60 * 1000;

function createPausedCards({ decisions, now = Date.now }) {
  const seen = new Map(); // message -> time a card was made for it
  return {
    /** Returns the new card, or null when a card is already open or was just made for this text. */
    ensure(message) {
      const text = String(message || '').trim();
      if (!text || !decisions) return null;
      let open;
      try { open = decisions.list().open; } catch { return null; } // no project loaded
      if (open.length) return null;
      const t = now();
      for (const [k, at] of seen) if (t - at > DEDUPE_MS) seen.delete(k);
      if (seen.has(text)) return null;
      seen.set(text, t);
      try {
        return decisions.ask({ question: text.slice(0, 300), kind: 'blocker', options: [{ label: 'Seen, continue' }], blocking: true });
      } catch { return null; }
    },
  };
}

module.exports = { createPausedCards, DEDUPE_MS };

'use strict';

// With auto-switch off, a Claude limit used to leave Cortex dead until someone
// noticed (12 Nov: 4 hours at 100% of the 5-hour window, Copilot suggested the
// whole time). The app now asks once per limit: a blocking card in Your input
// (and on the phone) that the app itself acts on. Cortex is not told: it cannot
// read anything until the engine changes or the window resets.
const TAG = 'engine-switch';

function createLimitCard({ decisions, engine, labelOf = (e) => e, notify = async () => {} }) {
  let askedFor = null; // suggestion a card was already raised for
  return {
    /** Call on a timer. Raises one card per limit episode; returns it, or null. */
    check() {
      let info;
      try { info = engine.info(); } catch { return null; }
      const target = info && info.suggest;
      // The weekly soft limit suggests Sonnet: that is advice, not an outage.
      // Fable has its own limit, so there another Claude model is a real way out.
      const hard = target && !info.auto && String(info.engine).startsWith('claude') && (!target.startsWith('claude') || info.limitHit === true);
      if (!hard) { if (!target) askedFor = null; return null; }
      if (askedFor === target) return null;
      askedFor = target;
      let open = [];
      try { open = decisions.list().open; } catch { return null; }
      if (open.some((d) => d.tag === TAG)) return null;
      const pct = typeof info.sessionPct === 'number' ? ` (5-hour window at ${Math.round(info.sessionPct)}%)` : '';
      let d;
      try {
        d = decisions.ask({
          question: `Claude has hit its limit${pct}. Switch Cortex to ${labelOf(target)}?`,
          context: 'Auto-switch is off, so Cortex stops here until you choose. Work in progress on workers is not affected.',
          options: [
            { label: `Switch to ${labelOf(target)}`, detail: 'Cortex restarts on that engine now.' },
            { label: 'Switch, and turn auto-switch on', detail: 'Next time the app switches by itself and returns to Claude after the reset.' },
            { label: 'Wait for the reset', detail: 'Cortex stays on Claude and resumes when the window resets.' },
          ],
          recommended: 1, blocking: true, tag: TAG, app: { handler: TAG, target },
        });
      } catch { return null; }
      void Promise.resolve(notify({ kind: 'paused', message: `Decision ${d.id}: ${d.question}`, decision: d })).catch(() => {});
      return d;
    },
    /** True when this answered decision was the app's own and has been acted on. */
    handle(d) {
      if (!d || !d.app || d.app.handler !== TAG || !d.answer) return false;
      const id = String(d.answer.optionId);
      try {
        if (id === '2') engine.setAuto(true);
        if (id === '1' || id === '2') engine.setEngine(d.app.target);
      } catch (e) { console.warn('limit card:', e && e.message); }
      return true;
    },
  };
}

module.exports = { createLimitCard, TAG };

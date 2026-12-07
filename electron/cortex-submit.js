'use strict';
const { hasIdlePrompt } = require('./cortex-ready');
const { stripAnsi } = require('./usage-parse');

const TYPE_GAP_MS = 400;
const CONFIRM_MS = 5000;
const RETRY_MS = 1000;
const ACCEPTANCE_MS = 5000;
const BUSY = /\b(?:thinking|working|processing|planning|reading|searching|running|esc(?:ape)? to interrupt)\b/i;
const ACCEPTED_UI = /\b(?:your message is saved|starting your model session)\b/i;
const HANDSHAKE_ECHO = /you are cortex[\s\S]{0,100}?\.cortex[\\/]cortex\.md/i;
const COMPOSER_TRAILER = /^\s+(?:enter a coding task|add to the current task|deepseek|gpt|claude|copilot|freebuff|model|chat:|\/model|\u2190|\u2022|\u00b7|\d+\s*\/\s*\d+|high|medium|low)\b/i;

function accepted(text) {
  return BUSY.test(String(text || '')) || hasIdlePrompt(text);
}

const evidenceText = (value) => stripAnsi(String(value || ''))
  .replace(/[\u2500-\u257f\u2580-\u259f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

/** True only while the exact handshake text is still sitting in the composer. */
function composerHasUnchangedDraft(view, text) {
  if (!view || !(view.composerStart >= 0)) return false;
  const composer = evidenceText(view.composer);
  const draft = evidenceText(text);
  if (!composer || !draft) return false;
  const at = composer.indexOf(draft);
  if (at < 0) return false;
  const rest = composer.slice(at + draft.length);
  return rest === '' || COMPOSER_TRAILER.test(rest);
}

/**
 * Positive rendered-screen evidence that the handshake left the composer and
 * became a turn. A resize redraw, an echoed draft, or unrelated old output is
 * deliberately not enough; the caller may suppress composer-cleared evidence
 * for a geometry change.
 */
function submissionEvidence(view, text, { allowComposerCleared = true } = {}) {
  if (!view || typeof view !== 'object') return null;
  const body = evidenceText((view.lines || []).join('\n'));
  const draftVisible = composerHasUnchangedDraft(view, text);
  if (ACCEPTED_UI.test(body)) return 'accepted-message';
  if (view.busy === true && !draftVisible) return 'busy-turn';
  if (!draftVisible && HANDSHAKE_ECHO.test(body)) return 'conversation-message';
  if (allowComposerCleared && !draftVisible && view.composerStart < 0
    && /(?:session active|starting your model session|your message is saved|esc: back to draft)/.test(body)) {
    return 'composer-cleared';
  }
  return null;
}

/**
 * Startup handshake submitter. It types, sends one separate Enter, then waits
 * for rendered evidence that the turn started. A missing reply is not a failed
 * submission: it becomes `uncertain`, and only an idle composer containing the
 * unchanged draft may get the one retry Enter. Model confirmation is handled by
 * the engine's separate, bounded startup clock.
 */
function createHandshakeSubmitter({
  write, onFail = () => {}, onDone = () => {}, onSubmitted = () => {},
  onAccepted = () => {}, onUncertain = () => {}, onRetry = () => {},
  setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout,
} = {}) {
  let active = false;
  let phase = 'idle';
  let draft = '';
  let timer = null;
  let submitted = false;
  let retried = false;

  const unref = (h) => { try { if (h && typeof h.unref === 'function') h.unref(); } catch { /* test handles */ } return h; };
  const clear = () => { if (timer !== null) { clearT(timer); timer = null; } };
  const stop = () => { active = false; clear(); };
  const fail = (detail) => { if (!active) return; stop(); try { onFail(detail); } catch { /* status is best effort */ } };
  const uncertain = (reason) => {
    if (!active) return;
    phase = 'uncertain';
    clear();
    try { onUncertain(reason); } catch { /* status is best effort */ }
  };
  const accept = (evidence) => {
    if (!active) return;
    phase = 'accepted';
    stop();
    try { onAccepted(evidence); } catch { /* status is best effort */ }
    try { onDone(); } catch { /* listener is best effort */ }
  };
  const enter = () => {
    if (!active) return;
    try { write('\r'); } catch { fail('prompt not submitted'); return; }
    if (!submitted) { submitted = true; try { onSubmitted(); } catch { /* status is best effort */ } }
    phase = 'submitted';
    clear();
    timer = unref(setT(() => {
      timer = null;
      if (active && phase === 'submitted') uncertain('no rendered submission evidence');
    }, ACCEPTANCE_MS));
  };

  return {
    send(text) {
      if (active) return false;
      active = true;
      phase = 'typing';
      draft = String(text);
      submitted = false;
      retried = false;
      timer = null;
      try { write(draft); } catch { fail('prompt not submitted'); return false; }
      timer = unref(setT(enter, TYPE_GAP_MS));
      return true;
    },
    observeScreen(view, options = {}) {
      if (!active) return false;
      // The split submit is not complete until the separate Enter has been
      // written. A busy repaint during typing must never cancel that Enter.
      if (phase === 'typing') return false;
      const evidence = submissionEvidence(view, draft, options);
      if (evidence) { accept(evidence); return true; }
      if (phase === 'uncertain' && !retried && view && view.busy !== true
        && composerHasUnchangedDraft(view, draft)) {
        retried = true;
        try { onRetry('unchanged draft'); } catch { /* status is best effort */ }
        enter();
        return true;
      }
      return false;
    },
    // Manual recovery from an unconfirmed wake: send Enter through the same
    // split-submit path. No second typing/submit implementation is created.
    retry() {
      if (!active || (phase !== 'submitted' && phase !== 'uncertain')) return false;
      enter();
      return true;
    },
    cancel: stop,
    active: () => active,
    phase: () => phase,
  };
}

/**
 * Type a prompt, submit it with a separate Enter, and verify that the composer
 * cleared or the TUI started working. A miss gets exactly one more Enter; a
 * second miss is reported as `prompt not submitted`.
 */
function createPromptSubmitter({ write, onFail = () => {}, onDone = () => {}, onSubmitted = () => {}, setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout }) {
  let active = false;
  let entered = false;
  let retried = false;
  let submitted = false;
  let seen = '';
  let timer = null;

  const unref = (h) => { try { if (h && typeof h.unref === 'function') h.unref(); } catch { /* test handles */ } return h; };
  const clear = () => { if (timer !== null) { clearT(timer); timer = null; } };
  const stop = () => { active = false; entered = false; clear(); };
  const finish = () => { if (!active) return; stop(); try { onDone(); } catch { /* listener is best effort */ } };
  const fail = (detail) => { if (!active) return; stop(); try { onFail(detail); } catch { /* status is best effort */ } };
  const deadline = () => {
    timer = null;
    if (!active) return;
    if (retried) { fail('prompt not submitted'); return; }
    retried = true;
    timer = unref(setT(() => {
      timer = null;
      if (!active) return;
      entered = true;
      seen = '';
      try { write('\r'); } catch { fail('prompt not submitted'); return; }
      if (!submitted) { submitted = true; try { onSubmitted(); } catch { /* status is best effort */ } }
      timer = unref(setT(deadline, CONFIRM_MS));
    }, RETRY_MS));
  };

  return {
    send(text) {
      if (active) return false;
      active = true; entered = false; retried = false; submitted = false; seen = '';
      try { write(String(text)); } catch { fail('prompt not submitted'); return false; }
      timer = unref(setT(() => {
        timer = null;
        if (!active) return;
        entered = true;
        seen = '';
        try { write('\r'); } catch { fail('prompt not submitted'); return; }
        if (!submitted) { submitted = true; try { onSubmitted(); } catch { /* status is best effort */ } }
        timer = unref(setT(deadline, CONFIRM_MS));
      }, TYPE_GAP_MS));
      return true;
    },
    observe(chunk) {
      if (!active || !entered) return;
      seen = (seen + String(chunk || '')).slice(-8192);
      if (accepted(seen)) finish();
    },
    cancel: stop,
    active: () => active,
  };
}

module.exports = {
  createPromptSubmitter,
  createHandshakeSubmitter,
  accepted,
  composerHasUnchangedDraft,
  submissionEvidence,
  TYPE_GAP_MS,
  CONFIRM_MS,
  RETRY_MS,
  ACCEPTANCE_MS,
};

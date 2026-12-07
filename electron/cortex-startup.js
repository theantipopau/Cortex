'use strict';

// Only prompts that require an answer block the handshake. Welcome panels,
// plan notices, ads and first-message training copy are static chrome: they may
// stay on screen above a usable composer.
const TRUST_UI = /\b(?:do you trust|trust (?:the )?(?:files|folder|repo(?:sitory)?)|repository trust|press enter to (?:continue|trust))\b/i;
const AUTH_UI = /\b(?:sign in|log in|login required|authentication required|authenticate|not signed in|session expired|authorization required)\b/i;
const LOADING_UI = /\b(?:connecting|loading|starting|initializing|preparing|please wait)\b/i;
// The rendered screen already computes busy from the composer/footer. Keep a
// short-text fallback for screen views that carry the turn status in the body.
const TURN_UI = /\b(?:working|thinking|processing|planning|running|esc(?:ape)? to interrupt)\b/i;
const BODY_REACH = 12;

const text = (v) => (typeof v === 'string' ? v : '');
const lines = (view) => (Array.isArray(view && view.lines) ? view.lines.map(text) : []);
const hasComposer = (view) => !!(view && Number.isFinite(view.composerStart) && view.composerStart >= 0 && text(view.composer).trim());

function bodyRegion(view) {
  return lines(view).slice(-BODY_REACH).join('\n');
}

/**
 * Classify the rendered startup screen. `ready` is deliberately stricter than
 * "a box is visible": the composer must be empty and idle, no confirmation or
 * authentication prompt may be pending, and no turn may be active. Unknown
 * views never become ready by default.
 */
function classifyStartupScreen(view) {
  if (!view || typeof view !== 'object') {
    return { state: 'unknown', reason: 'no rendered screen', composer: false };
  }
  const body = bodyRegion(view);
  const composer = hasComposer(view);

  if (TRUST_UI.test(body)) return { state: 'blocked', reason: 'repository trust confirmation', composer };
  if (AUTH_UI.test(body)) return { state: 'blocked', reason: 'authentication required', composer };
  if (view.busy === true) return { state: 'blocked', reason: 'active model or tool turn', composer };
  if (!composer) {
    if (LOADING_UI.test(body)) return { state: 'blocked', reason: 'connecting or loading without a usable composer', composer };
    return { state: 'unknown', reason: 'composer not detected', composer };
  }
  if (view.empty !== true) return { state: 'draft', reason: 'composer contains a draft', composer };
  if (view.idle !== true) {
    // A cursor/status repaint can make idle momentarily false without a real
    // turn. Report it as waiting, never as ready.
    return { state: 'waiting', reason: 'composer is not idle', composer };
  }
  return { state: 'ready', reason: 'empty composer', composer };
}

/**
 * A stable window is about the input surface, not the whole terminal. Ad,
 * clock, plan and footer counters can change while this key stays the same.
 */
function stableInputKey(view) {
  if (!view || typeof view !== 'object') return 'unknown';
  return JSON.stringify({
    cols: Number.isFinite(view.cols) ? view.cols : null,
    rows: Number.isFinite(view.rows) ? view.rows : null,
    composerStart: Number.isFinite(view.composerStart) ? view.composerStart : -1,
    empty: view.empty === true,
    busy: view.busy === true,
  });
}

module.exports = {
  AUTH_UI,
  LOADING_UI,
  TRUST_UI,
  TURN_UI,
  bodyRegion,
  classifyStartupScreen,
  stableInputKey,
};

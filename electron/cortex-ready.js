'use strict';
const { stripAnsi } = require('./usage-parse');

// The Freebuff/Copilot TUI paints confirmations inside borders and redraws with
// cursor-control sequences. Keep line boundaries, then remove the decoration so
// the text matcher sees a plain line. ANSI is stripped from the whole buffer so
// escape sequences split across pty chunks do not leak into a line.
const BOX_AND_BLOCK = /[\u2500-\u257f\u2580-\u259f\u25a0-\u25ff\u2b00-\u2bff]/g;
const CURSOR_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const CORTEX_READY_LINE = /\bcortex\s+ready\b/i;
const CORTEX_HANDSHAKE = /read\s+\.cortex[\\/]cortex\.md/i;
// The composer placeholder is either "Enter a coding task or / for commands"
// or the newer "Add to the current task (/ for commands)".
const IDLE_PROMPT = new RegExp(
  '^(?:[\\u2588\\u2591-\\u2593\\u25ae\\u25af\\u25b0\\u25b1\\u275a\\u276f\\u203a>]\\s*)?'
  + '(?:enter a coding task|add to the current task)'
  + '(?:\\s*(?:\\(\\s*/\\s+for\\s+com\\s*m?ands?\\s*\\)|or\\s+/\\s+for\\s+com\\s*m?ands?))?\\s*$',
  'i',
);

function normalizeLine(line) {
  return stripAnsi(String(line))
    .replace(CURSOR_CONTROLS, ' ')
    .replace(BOX_AND_BLOCK, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lines(text) {
  return stripAnsi(String(text))
    .split(/\r\n|\n|\r/)
    .map(normalizeLine)
    .filter(Boolean);
}

/**
 * True only for a confirmation line. The handshake echo also contains "Cortex
 * ready" in its instruction, so a line carrying the CORTEX.md instruction is
 * not evidence that Cortex finished reading it.
 */
function hasCortexReady(text) {
  return lines(text).some((line) => CORTEX_READY_LINE.test(line) && !CORTEX_HANDSHAKE.test(line));
}

/**
 * The idle composer is the fallback proof that Freebuff/Copilot is at a prompt
 * instead of still starting. Only the last visible line counts: a placeholder
 * earlier in the buffer is stale once the user has typed into the composer.
 */
function hasIdlePrompt(text) {
  const rows = lines(text);
  return rows.length > 0 && IDLE_PROMPT.test(rows[rows.length - 1]);
}

module.exports = {
  BOX_AND_BLOCK,
  CORTEX_HANDSHAKE,
  CORTEX_READY_LINE,
  IDLE_PROMPT,
  hasCortexReady,
  hasIdlePrompt,
  lines,
  normalizeLine,
};

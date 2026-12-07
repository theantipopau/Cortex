'use strict';
const { Terminal } = require('@xterm/headless');
const { IDLE_PROMPT, normalizeLine } = require('./cortex-ready');

// Reading the buffer on every pty chunk would burn CPU during a TUI repaint.
const READ_THROTTLE_MS = 250;
// The size the 09:22 capture was rendered at; live panes start at the pty size.
const DEFAULT_COLS = 84;
const DEFAULT_ROWS = 72;
const MAX_QUEUE = 1048576;
// The composer is found from its own furniture: the placeholder inside the input
// row, and the box border drawn just above it. A fixed footer of ten rows was
// wrong in both directions — it hid the confirmation on a short console (at 24
// rows "Cortex ready" sat inside those ten rows) and it kept nothing reliable
// when the TUI wrapped at 84 columns.
const COMPOSER_PLACEHOLDER = /(?:enter a coding task|add to the current task)/i;
const BOX_TOP = /[\u256d\u250c]\s*[\u2500\u2501]{4,}/;
const BOX_BOTTOM = /[\u2570\u2514]\s*[\u2500\u2501]{4,}|[\u2500\u2501]{4,}\s*[\u256f\u2518]/;
const BOX_CHARS = /[\u2500-\u257f\u2580-\u259f]/g;
const BORDER_ROWS_ABOVE_INPUT = 3;
const BOX_REACH = 8;
// Busy indicators are read from the rendered composer/footer, never raw silence.
// A silent shell command paints no new bytes for minutes, but Freebuff keeps its
// "working... 3m 4s" status on screen; that must never look like an idle prompt.
const BUSY_INDICATOR = /\b(?:working|thinking|processing|planning|reading|searching|running|esc(?:ape)? to interrupt)\b|\b\d+[mh]\s+\d+s\b|\b\d+s\s+\u00b7/i;

// Claude Code draws its composer as a bare "> " between plain rules, with no
// placeholder or corners. Its footer says "esc to interrupt" only during a turn,
// and a finished turn leaves "Churned for 5m 53s" and prose above the composer, so
// the general indicator would read those as busy. The spinner row is the fallback
// for a footer too narrow to show the hint.
const BARE_PROMPT = /^\s*[>❯](?:\s|$)/;
const BARE_EMPTY = /^[>❯]$/;
const BARE_BUSY = /\besc(?:ape)? to interrupt\b/i;
const BARE_SPINNER = /…\s*\(\d/;

function borderDensity(line) {
  const dense = String(line).replace(/\s+/g, '');
  if (dense.length < 6) return 0;
  return (dense.match(BOX_CHARS) || []).length / dense.length;
}

const isBorderRow = (line) => borderDensity(line) >= 0.6;

/** Row of a bare-prompt composer: a rule directly above and a closing rule below. */
function barePromptRow(texts) {
  for (let y = texts.length - 1; y >= 1; y--) {
    if (!BARE_PROMPT.test(texts[y]) || !isBorderRow(texts[y - 1])) continue;
    for (let b = y + 1; b <= Math.min(texts.length - 1, y + BOX_REACH); b++) {
      if (isBorderRow(texts[b])) return y;
    }
  }
  return -1;
}

/**
 * Index of the first row that belongs to the composer, or -1 when no composer
 * is on screen. The placeholder locates the input row and the border above it
 * marks the top. Once the user types, the placeholder is gone, so a box drawn
 * against the bottom of the screen still counts; that keeps typed text out of
 * the readiness evidence without hiding answer text on a short console, where a
 * box higher up (an ad, a permission prompt) is never treated as the composer.
 */
function composerStart(rows) {
  const texts = rows.map((row) => String(row == null ? '' : row));
  let input = -1;
  for (let y = texts.length - 1; y >= 0; y--) {
    if (COMPOSER_PLACEHOLDER.test(texts[y])) { input = y; break; }
  }
  if (input >= 0) {
    for (let y = input - 1; y >= Math.max(0, input - BORDER_ROWS_ABOVE_INPUT); y--) {
      if (BOX_TOP.test(texts[y]) || isBorderRow(texts[y])) return y;
    }
    return input;
  }
  const bare = barePromptRow(texts);
  if (bare >= 0) return bare - 1;
  for (let top = texts.length - 1; top >= 0; top--) {
    if (!BOX_TOP.test(texts[top])) continue;
    for (let bottom = top + 1; bottom <= Math.min(texts.length - 1, top + BOX_REACH); bottom++) {
      if (!BOX_BOTTOM.test(texts[bottom])) continue;
      if (bottom >= texts.length - BOX_REACH) return top;
      break;
    }
  }
  return -1;
}

/**
 * A headless terminal mirroring one advisor pty. It replays the same output at
 * the same geometry and reports the visible screen, so readiness is matched on
 * what a human would see instead of on a raw stream whose cursor escapes hide
 * word boundaries ("...ready\x1b[26;3HI'm Cortex...").
 */
function createCortexScreen({
  cols = DEFAULT_COLS, rows = DEFAULT_ROWS, throttleMs = READ_THROTTLE_MS,
  onScreen = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const term = new Terminal({
    cols: Math.max(1, Math.floor(cols)),
    rows: Math.max(1, Math.floor(rows)),
    scrollback: 0,
    allowProposedApi: true, // Terminal.buffer is a proposed API
  });
  const size = () => ({ cols: term.cols, rows: term.rows });
  let queue = '';
  let timer = null;
  let writing = false;
  let disposed = false;
  let lastRead = 0;

  const rowText = (y) => {
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + y);
    return line ? line.translateToString(true) : '';
  };

  // Claude Code draws its next-prompt suggestion dim in the composer. It is not
  // typed text, and typing replaces it, so it must not hold back a wake.
  const typedText = (y) => {
    const line = term.buffer.active.getLine(term.buffer.active.viewportY + y);
    if (!line) return '';
    let out = '';
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (cell && !cell.isDim()) out += cell.getChars() || ' ';
    }
    return out;
  };

  function snapshot() {
    const { cols: c, rows: r } = size();
    const raw = [];
    for (let y = 0; y < r; y++) raw.push(rowText(y));
    const start = composerStart(raw);
    const cut = start < 0 ? r : start;
    const body = raw.slice(0, cut).map(normalizeLine).filter(Boolean);
    const composer = raw.slice(cut).map(normalizeLine).filter(Boolean);
    const bare = start >= 0 && !raw.some((row) => COMPOSER_PLACEHOLDER.test(row)) && barePromptRow(raw) === start + 1;
    const emptyComposer = bare ? BARE_EMPTY.test(normalizeLine(typedText(start + 1))) : composer.some((line) => IDLE_PROMPT.test(line));
    const busy = bare
      ? BARE_BUSY.test(composer.join('\n')) || BARE_SPINNER.test(body.slice(-3).join('\n'))
      : BUSY_INDICATOR.test(body.slice(-4).concat(composer).join('\n'));
    return {
      cols: c,
      rows: r,
      lines: body,
      text: body.concat(composer).join('\n'),
      composer: composer.join('\n'),
      composerStart: start,
      empty: emptyComposer,
      busy,
      idle: emptyComposer && !busy,
    };
  }

  function read() {
    lastRead = now();
    let view;
    try { view = snapshot(); } catch { return; }
    try { onScreen(view); } catch { /* a bad listener must not stop output */ }
  }

  function writeQueued() {
    if (writing || disposed || !queue) return;
    const data = queue;
    queue = '';
    writing = true;
    term.write(data, () => {
      writing = false;
      if (disposed) return;
      read();
      if (queue) schedule();
    });
  }

  function schedule() {
    if (disposed || timer || writing || !queue) return;
    const wait = Math.max(0, throttleMs - (now() - lastRead));
    timer = setTimer(() => { timer = null; writeQueued(); }, wait);
    if (timer && timer.unref) timer.unref();
  }

  return {
    feed(chunk) {
      if (disposed || chunk == null) return;
      queue += String(chunk);
      if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
      schedule();
    },
    resize(nextCols, nextRows) {
      if (disposed) return size();
      const c = Math.floor(Number(nextCols));
      const r = Math.floor(Number(nextRows));
      if (!Number.isFinite(c) || !Number.isFinite(r) || c < 1 || r < 1) return size();
      term.resize(c, r);
      if (writing) return size(); // the pending read picks up the new geometry
      read();
      return size();
    },
    size,
    snapshot,
    /** Resolves once every queued chunk has been parsed and read. */
    idle() {
      return new Promise((resolve) => {
        const check = () => {
          if (disposed || (!queue && !timer && !writing)) resolve();
          else setTimer(check, 1);
        };
        check();
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      queue = '';
      if (timer) { clearTimer(timer); timer = null; }
      try { term.dispose(); } catch { /* already gone */ }
    },
    get disposed() { return disposed; },
  };
}

/**
 * Binds one pty pane to its own screen: a fresh terminal per spawn (a restarted
 * advisor starts from a blank screen), fed every chunk, and resized whenever the
 * renderer resizes the pty.
 */
function attachPaneScreen({ ptyManager, paneId = 'cortex', ...opts }) {
  let screen = null;
  const build = () => {
    const size = ptyManager.size ? ptyManager.size(paneId) : null;
    if (screen) screen.dispose();
    screen = createCortexScreen({ ...opts, cols: size ? size.cols : opts.cols, rows: size ? size.rows : opts.rows });
    return screen;
  };
  const offData = ptyManager.onData((id, chunk) => {
    if (id !== paneId) return;
    (screen || build()).feed(chunk);
  });
  const offState = ptyManager.onState((id, state) => {
    if (id === paneId && state === 'running') build();
  });
  const offResize = ptyManager.onResize
    ? ptyManager.onResize((id, cols, rows) => { if (id === paneId && screen) screen.resize(cols, rows); })
    : () => {};
  if (ptyManager.state && ptyManager.state(paneId) === 'running') build();
  return {
    get screen() { return screen; },
    dispose() {
      offData();
      offState();
      offResize();
      if (screen) screen.dispose();
      screen = null;
    },
  };
}

module.exports = {
  attachPaneScreen,
  composerStart,
  createCortexScreen,
  isBorderRow,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  READ_THROTTLE_MS,
};

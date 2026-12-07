'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPtyManager } = require('../pty-manager');
const { hasCortexReady } = require('../cortex-ready');
const { stripAnsi } = require('../usage-parse');
const {
  attachPaneScreen, composerStart, createCortexScreen, READ_THROTTLE_MS,
} = require('../cortex-screen');
const fixture = require('./fixtures/cortex/freebuff-ready-screen.json');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const view = (screen) => screen.snapshot();

// Real pty chunks arrive in bursts, and the 250 ms throttle reads after a burst.
// Replaying in bursts keeps the same order and end state at a sane test speed.
async function replay(chunks, screen, burst = 12) {
  for (let i = 0; i < chunks.length; i += burst) {
    for (const chunk of chunks.slice(i, i + burst)) screen.feed(chunk);
    await screen.idle();
  }
  return view(screen);
}

test('the real 09:22 capture is not readable from the raw stream', () => {
  const raw = fixture.chunks.join('');
  assert.strictEqual(hasCortexReady(raw), false);
  assert.strictEqual(hasCortexReady(stripAnsi(raw)), false);
  assert.strictEqual(hasCortexReady(fixture.chunks[fixture.readyChunk]), false);
  assert.ok(fixture.chunks[fixture.readyChunk].includes('Cortex ready'));
});

test('the real 09:22 capture reaches READY from the rendered screen', async () => {
  const seen = [];
  const screen = createCortexScreen({ cols: fixture.cols, rows: fixture.rows, throttleMs: 0, onScreen: (s) => seen.push(s) });
  const last = await replay(fixture.chunks, screen);
  assert.ok(last.lines.length > 5, 'the body was rendered');
  assert.ok(hasCortexReady(last.lines.join('\n')), 'the visible screen carries the confirmation');
  assert.ok(seen.some((s) => hasCortexReady(s.lines.join('\n'))), 'a throttled read matched');
  assert.ok(last.composer.includes("Reply 'Cortex ready'"), 'the echoed handshake stays in the composer');
  assert.ok(last.lines.length > 5 && last.rows === fixture.rows);
  screen.dispose();
});

test('the echoed handshake alone is never READY', async () => {
  const echoAt = fixture.chunks.findIndex((c) => stripAnsi(c).includes("Reply 'Cortex ready'"));
  assert.ok(echoAt > 0 && echoAt < fixture.readyChunk, `echo chunk ${echoAt}`);

  const seen = [];
  const screen = createCortexScreen({ cols: fixture.cols, rows: fixture.rows, throttleMs: 0, onScreen: (s) => seen.push(s) });
  const last = await replay(fixture.chunks.slice(0, echoAt + 1), screen);
  assert.ok(seen.length > 0);
  assert.ok(seen.every((s) => !hasCortexReady(s.lines.join('\n'))), 'no visible line is confirmation evidence');
  assert.ok(last.composer.includes("Reply 'Cortex ready'"));
  assert.strictEqual(last.idle, false, 'a composer holding the handshake is not idle');
  screen.dispose();
});

test('a pty resize keeps the screen geometry in sync', async () => {
  const children = [];
  const spawnPty = (command, args, opts) => {
    const c = {
      opts, dataCb: null, resized: null, killed: 0,
      onData(cb) { c.dataCb = cb; }, onExit() {}, write() {},
      resize(a, b) { c.resized = [a, b]; }, kill() { c.killed++; },
    };
    children.push(c);
    return c;
  };
  const ptyManager = createPtyManager({ spawnPty, getAllowedCwd: () => 'C:\\p' });
  const seen = [];
  const host = attachPaneScreen({ ptyManager, paneId: 'cortex', throttleMs: 0, onScreen: (s) => seen.push(s) });
  ptyManager.open('cortex', { command: 'freebuff', args: [], cwd: 'C:\\p', cols: 84, rows: 72 });
  assert.deepStrictEqual(ptyManager.size('cortex'), { cols: 84, rows: 72 });
  assert.deepStrictEqual(host.screen.size(), { cols: 84, rows: 72 });

  children[0].dataCb('early output');
  await host.screen.idle();
  ptyManager.resize('cortex', 100, 40);
  assert.deepStrictEqual(children[0].resized, [100, 40]);
  assert.deepStrictEqual(host.screen.size(), { cols: 100, rows: 40 });
  assert.strictEqual(seen[seen.length - 1].rows, 40);

  children[0].dataCb('\x1b[5;1HCortex ready');
  await host.screen.idle();
  assert.ok(hasCortexReady(seen[seen.length - 1].lines.join('\n')), 'the resized screen still matches');
  assert.strictEqual(seen[seen.length - 1].cols, 100);
  host.dispose();
  ptyManager.closeAll();
});

test('screen reads are throttled to 250 ms', async () => {
  assert.strictEqual(READ_THROTTLE_MS, 250);
  const seen = [];
  const screen = createCortexScreen({ cols: 84, rows: 72, onScreen: () => seen.push(Date.now()) });
  screen.feed('one');
  await delay(40);
  assert.strictEqual(seen.length, 1, 'the first batch is read immediately');
  screen.feed('two');
  screen.feed('three');
  screen.feed('four');
  await delay(120);
  assert.strictEqual(seen.length, 1, 'later batches wait for the window');
  await delay(300);
  assert.strictEqual(seen.length, 2, 'the queued batches are read once the window elapses');
  screen.dispose();
});

test('a composer box is found from its border and placeholder, not a row count', async () => {
  const screen = createCortexScreen({ cols: 84, rows: 24, throttleMs: 0 });
  screen.feed('\x1b[3;3HCortex ready');
  screen.feed(`\x1b[19;1H\u256d${'\u2500'.repeat(63)}\u256e`);
  screen.feed('\x1b[20;1H\u2502 Add to the current task (/ for commands)                              \u2502');
  screen.feed(`\x1b[21;1H\u2570${'\u2500'.repeat(63)}\u256f`);
  screen.feed('\x1b[23;1H DeepSeek V4.1 Flash 10/17 \u00b7 high \u00b7 /model to change');
  await screen.idle();
  const now = screen.snapshot();
  assert.deepStrictEqual(composerStart(['', 'x', '\u256d\u2500\u2500\u2500\u2500\u2500\u2500', '\u2502 Add to the current task (/ for commands) \u2502']), 2);
  assert.strictEqual(now.composerStart, 18, 'the box top border starts the composer');
  assert.strictEqual(now.idle, true);
  assert.ok(now.composer.includes('Add to the current task'));
  assert.ok(now.composer.includes('DeepSeek'), 'the status line below the box is chrome too');
  assert.ok(now.lines.includes('Cortex ready'));
  assert.ok(hasCortexReady(now.lines.join('\n')));
  screen.dispose();
});

test('the real capture keeps its confirmation on a 24-row console', async () => {
  const screen = createCortexScreen({ cols: fixture.cols, rows: fixture.rows, throttleMs: 0 });
  await replay(fixture.chunks, screen);
  screen.resize(fixture.cols, 24);
  await screen.idle();
  const now = screen.snapshot();
  assert.strictEqual(now.rows, 24);
  assert.strictEqual(now.composerStart, -1, 'the composer is below the visible screen at this height');
  assert.ok(now.lines.includes('Cortex ready'), 'a fixed ten-row footer would have hidden this line');
  assert.ok(hasCortexReady(now.lines.join('\n')));
  screen.dispose();
});

test('Claude Code composer: idle, busy and draft from the 2026-11-07 trace', async () => {
  const { cases } = require('./fixtures/cortex/claude-composer-2026-11-07.json');
  for (const c of cases) {
    const screen = createCortexScreen({ cols: 95, rows: 64, throttleMs: 0 });
    const last = await replay([`${c.rows.join('\r\n')}`], screen);
    assert.ok(last.composerStart >= 0, `${c.name}: composer found`);
    assert.strictEqual(last.empty, c.empty, `${c.name}: empty`);
    assert.strictEqual(last.busy, c.busy, `${c.name}: busy`);
    assert.strictEqual(last.idle, c.idle, `${c.name}: idle`);
    screen.dispose();
  }
});

test('a quoted > line inside an answer is not the Claude composer', async () => {
  const screen = createCortexScreen({ cols: 95, rows: 64, throttleMs: 0 });
  const last = await replay(['Some answer\r\n> quoted text\r\nmore answer'], screen);
  assert.strictEqual(last.composerStart, -1);
  assert.strictEqual(last.idle, false);
  screen.dispose();
});

const RULE = '\u2500'.repeat(60);
const bareComposer = (input) => `\x1b[38;2;136;136;136m${RULE}\x1b[m\r\n> ${input}\x1b[K\r\n\x1b[38;2;136;136;136m${RULE}\x1b[m\r\n  auto mode on`;

test('a dim next-prompt suggestion leaves the composer empty, as in the 2026-11-08 stall', async () => {
  const screen = createCortexScreen({ cols: 80, rows: 12, throttleMs: 0 });
  screen.feed(bareComposer('\x1b[2mcommit it once the rebuild passes\x1b[22m'));
  await screen.idle();
  assert.strictEqual(view(screen).idle, true);
});

test('typed text in the composer still holds a wake back', async () => {
  const screen = createCortexScreen({ cols: 80, rows: 12, throttleMs: 0 });
  screen.feed(bareComposer('commit it once the rebuild passes'));
  await screen.idle();
  assert.strictEqual(view(screen).idle, false);
});

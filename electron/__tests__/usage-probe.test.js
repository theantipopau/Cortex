'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createUsageProbe, CLAUDE_PROMPT, CLAUDE_USAGE_READY } = require('../usage-probe');
const { parseClaudeUsage } = require('../usage-parse');

const FIXTURE = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'usage', n), 'utf8');
const CLAUDE = 'Current session\r\n[██████░░░] 65% used\r\nResets 9:40pm (Australia/Canberra)\r\n';

function setup({ cwd = 'C:\p', clis } = {}) {
  let t = 0; let id = 0; const q = new Map();
  const timers = {
    setTimeout: (fn, ms) => { q.set(++id, { fn, at: t + ms }); return id; },
    clearTimeout: (h) => q.delete(h),
  };
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const next = [...q.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      q.delete(next[0]); t = next[1].at; next[1].fn();
    }
    t = end;
  };
  const kids = []; const out = [];
  const spawnPty = (cmd, args, o) => {
    const k = { cmd, o, writes: [], killed: false, data: null, exit: null };
    k.onData = (cb) => { k.data = cb; }; k.onExit = (cb) => { k.exit = cb; };
    k.write = (s) => k.writes.push(s); k.kill = () => { k.killed = true; };
    kids.push(k); return k;
  };
  const p = createUsageProbe({
    spawnPty, resolve: (c) => c, makeEnv: () => ({}), getProjectPath: () => cwd,
    emit: (c, s) => out.push([c, s]), now: () => 1000 + t, timers,
    clis: clis || [{
      command: 'claude', parse: (s) => (s.includes('% used') ? [{ id: 'w' }] : null), source: 'claude-pane-usage',
      prompt: /❯(?:\s|$)/, promptQuietMs: 1000, timeoutMs: 20000, usageReady: /Current\s*(?:session|week)[\s\S]*?%\s*used/i,
    }],
  });
  return { p, kids, out, advance };
}

const flush = () => new Promise((r) => setImmediate(r));

test('idle, writes /usage, emits parsed windows, Escape, kill', async () => {
  const { p, kids, out, advance } = setup();
  const run = p.runOnce();
  kids[0].data('welcome\n❯ '); advance(1000);
  assert.deepStrictEqual(kids[0].writes, ['/usage\r']); // prompt seen, then one quiet second, then ONE write
  kids[0].data(CLAUDE);
  assert.deepStrictEqual(kids[0].writes, ['/usage\r', '\x1b']);
  await run;
  assert.deepStrictEqual(kids[0].writes, ['/usage\r', '\x1b']);
  assert.ok(kids[0].killed);
  assert.strictEqual(out[0][1].source, 'claude-pane-usage');
  assert.strictEqual(out[0][1].data.windows.length, 1);
});

test('never writes before a prompt marker appears, then reports no-data', async () => {
  const { p, kids, out, advance } = setup();
  const run = p.runOnce();
  kids[0].data('loading…'); advance(30000); await run;
  assert.ok(kids[0].killed);
  assert.deepStrictEqual(kids[0].writes, []);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0][1].health, 'no-data');
  assert.strictEqual(out[0][1].data.reason, 'probe ran, no data');
});

test('accepts the recorded > welcome prompt and reads both percentages', async () => {
  const { p, kids, out, advance } = setup({ clis: [{
    command: 'claude', parse: parseClaudeUsage, source: 'claude-pane-usage',
    prompt: CLAUDE_PROMPT, promptQuietMs: 1000, timeoutMs: 20000, usageReady: CLAUDE_USAGE_READY,
  }] });
  const run = p.runOnce();
  kids[0].data(FIXTURE('claude-welcome-gt.txt'));
  advance(1000);
  assert.deepStrictEqual(kids[0].writes, ['/usage\r']);
  kids[0].data(FIXTURE('claude-usage-scrubbed.txt'));
  await run;
  const windows = out[0][1].data.windows;
  assert.strictEqual(out[0][1].health, 'ok');
  assert.ok(windows.some((w) => /session/.test(w.label)));
  assert.ok(windows.some((w) => /week/.test(w.label)));
  assert.strictEqual(windows.find((w) => /session/.test(w.label)).percentUsed, 65);
  assert.strictEqual(windows.find((w) => /week/.test(w.label)).percentUsed, 45);
});

test('repaints reset the one-second prompt quiet timer', async () => {
  const { p, kids, advance } = setup();
  const run = p.runOnce();
  kids[0].data('❯ '); advance(900);
  kids[0].data('still drawing'); advance(900);
  assert.deepStrictEqual(kids[0].writes, []);
  advance(1000);
  assert.deepStrictEqual(kids[0].writes, ['/usage\r']);
  kids[0].data(CLAUDE); await run;
});

test('waits up to 20 s for the usage screen after sending', async () => {
  const { p, kids, out, advance } = setup();
  const run = p.runOnce();
  kids[0].data('❯ '); advance(1000);
  assert.deepStrictEqual(kids[0].writes, ['/usage\r']);
  kids[0].data('still thinking'); advance(19999); await flush();
  assert.strictEqual(out.length, 0);
  advance(1); await run;
  assert.ok(kids[0].killed);
});

test('skips without a project', async () => {
  const { p, kids } = setup({ cwd: null });
  await p.runOnce();
  assert.strictEqual(kids.length, 0);
});

test('starts all CLIs together instead of waiting for the first', async () => {
  const parse = (s) => (s.includes('% used') ? [{ id: 'w' }] : null);
  const { p, kids, out, advance } = setup({ clis: [
    { command: 'claude', parse, source: 'claude-pane-usage', prompt: /❯(?:\s|$)/, promptQuietMs: 1000, timeoutMs: 20000, usageReady: /Current\s*(?:session|week)[\s\S]*?%\s*used/i },
    { command: 'agy', parse, source: 'antigravity-usage' },
  ] });
  const run = p.runOnce();
  assert.strictEqual(kids.length, 2);
  kids.forEach((k) => k.data('welcome'));
  kids[0].data('\n❯ ');
  advance(1000);
  assert.deepStrictEqual(kids.map((k) => k.writes), [['/usage\r'], []]);
  advance(2000);
  assert.deepStrictEqual(kids.map((k) => k.writes), [['/usage\r'], ['/usage\r']]);
  kids.forEach((k) => k.data(CLAUDE));
  advance(1500);
  await run;
  assert.strictEqual(out.length, 2);
});

test('a signed-out agy login menu is never typed into, is reported, and is not probed again for 6 hours', async () => {
  const { LOGIN_RE, SIGNED_OUT_MS } = require('../usage-probe');
  let t = 0; let id = 0; const q = new Map();
  const timers = { setTimeout: (fn, ms) => { q.set(++id, { fn, at: t + ms }); return id; }, clearTimeout: (h) => q.delete(h) };
  const advance = (ms) => { const end = t + ms; for (;;) { const n = [...q.entries()].sort((a, b) => a[1].at - b[1].at)[0]; if (!n || n[1].at > end) break; q.delete(n[0]); t = n[1].at; n[1].fn(); } t = end; };
  const kids = []; const out = []; const outs = []; const ins = [];
  const spawnPty = () => { const k = { writes: [], killed: false }; k.onData = (cb) => { k.data = cb; }; k.onExit = (cb) => { k.exit = cb; }; k.write = (s) => k.writes.push(s); k.kill = () => { k.killed = true; }; kids.push(k); return k; };
  const p = createUsageProbe({ spawnPty, resolve: (c) => c, makeEnv: () => ({}), getProjectPath: () => 'C:/p', emit: (c, s) => out.push(s), now: () => 1000 + t, timers,
    clis: [{ command: 'agy', parse: (s) => (s.includes('Quota') ? [{ id: 'q' }] : null), source: 'antigravity-usage', login: LOGIN_RE }],
    onSignedOut: (c) => outs.push(c), onSignedIn: (c) => ins.push(c) });
  const run = p.runOnce();
  kids[0].data(' > 1. Google OAuth\r\n   2. Use a Google Cloud project   ↑/↓ Navigate · enter Select');
  advance(60000);
  await run;
  assert.deepStrictEqual(kids[0].writes, [], 'no Enter, no /usage: the browser never opens');
  assert.ok(kids[0].killed);
  assert.deepStrictEqual(outs, ['agy']);
  assert.strictEqual(out[0].data.signedOut, true);
  await p.runOnce();
  assert.strictEqual(kids.length, 1, 'left alone while signed out');
  t += SIGNED_OUT_MS + 1;
  const again = p.runOnce();
  assert.strictEqual(kids.length, 2, 'tried again after 6 hours');
  kids[1].data('agy ready'); advance(3000);
  assert.deepStrictEqual(kids[1].writes, ['/usage\r'], 'a signed-in agy is probed normally');
  kids[1].data('Quota ok'); advance(60000);
  await again;
  assert.deepStrictEqual(ins, ['agy'], 'a good probe clears signed-out');
});

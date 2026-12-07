'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { codexUsage, mapRateLimits, labelFor } = require('../collectors/codex-usage.js');

const T0 = Date.parse('2026-11-02T13:03:21.000Z');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const event = (pct, mins = 43200, ts = '2026-11-02T13:03:21.000Z') => JSON.stringify({
  timestamp: ts,
  type: 'event_msg',
  payload: {
    type: 'token_count',
    rate_limits: { plan_type: 'free', primary: { used_percent: pct, window_minutes: mins, resets_at: 1796166384 }, secondary: null },
  },
});

function makeRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-usage-'));
  for (const [rel, text, mtime] of files) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    if (mtime) fs.utimesSync(p, new Date(mtime), new Date(mtime));
  }
  return root;
}

async function collect(root, ms = 80) {
  const snaps = [];
  const stop = await codexUsage(root, { intervalMs: 20 }).start((s) => snaps.push(s));
  await wait(ms);
  stop();
  return snaps;
}

test('maps Codex windows by length, with reset and plan notes', () => {
  const d = mapRateLimits({
    plan_type: 'plus',
    primary: { used_percent: 15, window_minutes: 300, resets_at: '2026-11-02T18:00:00.000Z' },
    secondary: { used_percent: 88.4, window_minutes: 10080, resets_at: 1796166384 },
  }, T0);
  assert.deepStrictEqual(d.windows.map((w) => [w.label, w.percentUsed]), [
    ['Codex · session (5-hour)', 15],
    ['Codex · week', 88.4],
  ]);
  assert.strictEqual(d.windows[0].resetsAt, '2026-11-02T18:00:00.000Z');
  assert.strictEqual(d.windows[1].resetsAt, new Date(1796166384 * 1000).toISOString());
  assert.strictEqual(d.windows[0].note, 'Plus plan');
  assert.strictEqual(d.planType, 'plus');
  assert.strictEqual(d.capturedAt, new Date(T0).toISOString());
  assert.strictEqual(labelFor(43200), 'Codex · month');
});

test('ignores malformed or missing windows', () => {
  assert.deepStrictEqual(mapRateLimits(null, T0).windows, []);
  assert.deepStrictEqual(mapRateLimits({ primary: { window_minutes: 43200 } }, T0).windows, []);
});

test('reads the newest session file and its last rate_limits event', async () => {
  const root = makeRoot([
    ['2026/11/02/older.jsonl', '{"timestamp":"2026-11-02T12:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"plan_type":"free","primary":{"used_percent":40,"window_minutes":43200,"resets_at":1796166384}}}}\n', '2026-11-02T12:00:00Z'],
    ['2026/11/02/newer.jsonl', `${'not json\n'}{"timestamp":"2026-11-02T13:00:00Z","type":"event_msg","payload":{"type":"agent_message","message":"x"}}\n${event(63, 43200, '2026-11-02T13:02:00Z')}\n${event(82)}\n`, '2026-11-02T13:03:00Z'],
    ['2026/11/02/notes.txt', 'ignored', '2026-11-02T14:00:00Z'],
  ]);
  const snaps = await collect(root);
  assert.equal(snaps[0].source, 'codex-usage');
  assert.equal(snaps[0].health, 'ok');
  assert.equal(snaps[0].data.windows.length, 1);
  assert.equal(snaps[0].data.windows[0].label, 'Codex · month');
  assert.equal(snaps[0].data.windows[0].percentUsed, 82);
  assert.equal(snaps[0].data.windows[0].note, 'Free plan');
  assert.equal(snaps[0].data.capturedAt, new Date(T0).toISOString());
});

test('no session directory or no rate-limit events => no-data', async () => {
  const none = await collect(path.join(os.tmpdir(), 'codex-usage-does-not-exist'));
  assert.equal(none[0].health, 'no-data');
  assert.deepStrictEqual(none[0].data.windows, []);
  assert.match(none[0].data.reason, /Codex sessions folder not found/);

  const root = makeRoot([['2026/11/02/plain.jsonl', '{"timestamp":"2026-11-02T13:00:00Z","type":"event_msg","payload":{"type":"agent_message","message":"x"}}\n']]);
  const snaps = await collect(root);
  assert.equal(snaps[0].health, 'no-data');
  assert.deepStrictEqual(snaps[0].data.windows, []);
  assert.match(snaps[0].data.reason, /No Codex rate-limit event/);
});

test('stop prevents further emits', async () => {
  const root = makeRoot([['2026/11/02/a.jsonl', `${event(10)}\n`]]);
  let count = 0;
  const stop = await codexUsage(root, { intervalMs: 10 }).start(() => { count++; throw new Error('emit failed'); });
  stop();
  const seen = count;
  await wait(60);
  assert.equal(count, seen);
});

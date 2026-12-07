'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readCodexUsage } = require('../collectors/codex-usage');

const line = (at, limits) => JSON.stringify({
  timestamp: at,
  type: 'event_msg',
  payload: { type: 'token_count', rate_limits: limits },
}) + '\n';

test('Codex skips a newer empty quota event and uses the newest usable window', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-usage-'));
  fs.writeFileSync(path.join(root, 'new.jsonl'), line('2026-11-04T13:14:19Z', {
    plan_type: 'free', primary: null, secondary: null,
  }));
  fs.writeFileSync(path.join(root, 'old.jsonl'), line('2026-11-04T13:10:25Z', {
    plan_type: 'free', primary: { used_percent: 96, window_minutes: 43200, resets_at: 1796166384 }, secondary: null,
  }));
  const r = readCodexUsage(root, Date.parse('2026-11-05T05:00:00Z'));
  assert.strictEqual(r.health, 'ok');
  assert.strictEqual(r.data.windows[0].percentUsed, 96);
  assert.strictEqual(r.data.capturedAt, '2026-11-04T13:10:25.000Z');
  fs.rmSync(root, { recursive: true, force: true });
});

test('Codex reports an exact reason when no recent event has quota windows', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-usage-'));
  fs.writeFileSync(path.join(root, 'only.jsonl'), line('2026-11-04T13:14:19Z', {
    plan_type: 'free', primary: null, secondary: null,
  }));
  const r = readCodexUsage(root, Date.parse('2026-11-05T05:00:00Z'));
  assert.strictEqual(r.health, 'no-data');
  assert.match(r.data.reason, /no quota windows/);
  assert.strictEqual(r.data.capturedAt, '2026-11-04T13:14:19.000Z');
  fs.rmSync(root, { recursive: true, force: true });
});
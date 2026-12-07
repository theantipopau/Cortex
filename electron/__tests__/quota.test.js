'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { quotaFromSnapshots } = require('../quota');

const NOW = Date.parse('2026-11-02T12:00:00.000Z');
const at = (m) => new Date(NOW - m * 60000).toISOString();
const snap = (source, windows, mins = 1) => ({ source, at: NOW - mins * 60000, data: { windows } });

test('no snapshots: no quota', () => {
  assert.deepStrictEqual(quotaFromSnapshots([], { now: () => NOW }), { copilot: { noUsageSource: true } });
  assert.deepStrictEqual(quotaFromSnapshots(null, { now: () => NOW }), { copilot: { noUsageSource: true } });
});

test('Claude week is shared by both tiers, with the session window and reset details', () => {
  const q = quotaFromSnapshots([snap('claude-pane-usage', [
    { label: 'Claude · session (5-hour)', percentUsed: 41.2, resetsAt: '2026-11-02T15:00:00.000Z' },
    { label: 'Claude · week', percentUsed: 86.44, resetsAt: '2026-11-05T00:00:00.000Z' },
  ])], { now: () => NOW });
  assert.strictEqual(q.claude.unit, '%');
  assert.strictEqual(q.claude.usedPct, 86.4);
  assert.strictEqual(q.claude.leftPct, 13.6);
  assert.strictEqual(q.claude.shared, true);
  assert.strictEqual(q.claude.session.usedPct, 41.2);
  assert.deepStrictEqual(q['claude-sonnet'], q.claude);
  assert.strictEqual(q.claude.resetsAt, '2026-11-05T00:00:00.000Z');
  assert.strictEqual(q.claude.at, at(1));
  assert.strictEqual(q.claude.expired, undefined);
  assert.strictEqual(q.claude.low, undefined);
});

test('the freshest source wins over an older pane reading', () => {
  const q = quotaFromSnapshots([
    snap('claude-pane-usage', [{ label: 'Claude · week', percentUsed: 99 }], 240),
    snap('claude-usage', [{ label: 'Claude · week', percentUsed: 40 }], 2),
  ], { now: () => NOW });
  assert.strictEqual(q.claude.usedPct, 40);
  assert.strictEqual(q.claude.at, at(2));
});

test('a window whose resetsAt has passed is marked expired and not low', () => {
  const q = quotaFromSnapshots([snap('claude-usage', [{ label: 'Claude · week', percentUsed: 100, resetsAt: '2026-11-02T10:00:00.000Z' }])], { now: () => NOW });
  assert.strictEqual(q.claude.expired, true);
  assert.strictEqual(q.claude.low, undefined);
});

test('codex reports its window as percent used and left', () => {
  const q = quotaFromSnapshots([snap('codex-usage', [{ label: 'Codex · month', percentUsed: 82, resetsAt: '2026-12-02T13:00:00.000Z' }])], { now: () => NOW });
  assert.strictEqual(q.codex.unit, '%');
  assert.strictEqual(q.codex.usedPct, 82);
  assert.strictEqual(q.codex.leftPct, 18);
  assert.strictEqual(q.codex.window, 'Codex · month');
  assert.strictEqual(q.codex.resetsAt, '2026-12-02T13:00:00.000Z');
  assert.strictEqual(q.codex.at, at(1));
});

test('antigravity reports the Gemini weekly window plus the Claude/GPT one', () => {
  const q = quotaFromSnapshots([snap('antigravity-usage', [
    { label: 'Antigravity · Gemini (weekly)', percentUsed: 20 },
    { label: 'Antigravity · Claude/GPT (weekly)', percentUsed: 100 },
  ])], { now: () => NOW });
  assert.strictEqual(q.antigravity.leftPct, 80);
  assert.strictEqual(q.antigravity.claudeGpt.usedPct, 100);
  assert.strictEqual(q.antigravity.claudeGpt.low, true);
});

test('freebuff hours become leftHours, with low at one hour or less', () => {
  const q = quotaFromSnapshots([snap('freebuff-usage', [{ label: 'Freebuff · session hours', used: 41, limit: 53, unit: 'h' }])], { now: () => NOW });
  assert.deepStrictEqual(q.freebuff, { unit: 'h', leftHours: 12, limitHours: 53, usedHours: 41, percentLeft: 22.6, at: at(1) });
  const low = quotaFromSnapshots([snap('freebuff-usage', [{ label: 'Freebuff · session hours', used: 52.5, limit: 53, unit: 'h' }])], { now: () => NOW });
  assert.strictEqual(low.freebuff.low, true);
});

test('freebuff daily freebucks win over footer hours and stay in freebucks', () => {
  const q = quotaFromSnapshots([
    snap('freebuff-usage', [{ label: 'Freebuff · session hours', used: 41, limit: 53, unit: 'h' }], 1),
    snap('freebuff-balance', [{ label: 'Freebuff · daily freebucks', used: 60, limit: 265, unit: 'FB', resetsAt: '2026-11-03T14:00:00.000Z' }], 1),
  ], { now: () => NOW });
  assert.deepStrictEqual(q.freebuff, { unit: 'FB', leftFreebucks: 205, limitFreebucks: 265, usedFreebucks: 60, percentLeft: 77.4, at: at(1), resetsAt: '2026-11-03T14:00:00.000Z' });
});

test('groq reports the window closest to its limit; copilot stays explicit when no source exists', () => {
  const q = quotaFromSnapshots([snap('groq-usage', [
    { label: 'Groq · requests today', percentUsed: 12, resetsAt: '2026-11-02T12:03:00.000Z' },
    { label: 'Groq · tokens this minute', percentUsed: 88, resetsAt: '2026-11-02T12:00:08.000Z' },
  ])], { now: () => NOW });
  assert.strictEqual(q.groq.usedPct, 88);
  assert.strictEqual(q.groq.window, 'Groq · tokens this minute');
  assert.deepStrictEqual(q.copilot, { noUsageSource: true });
});

// 3.1.6: every API worker in the registry gets its quota, not a hand-written list.
test('quotaFromSnapshots reads every API worker id from the registry', () => {
  const q = quotaFromSnapshots([snap('openrouter-usage', [
    { label: 'OpenRouter · requests today', percentUsed: 40, resetsAt: '2026-11-03T00:00:00.000Z' },
  ])], { now: () => NOW });
  assert.strictEqual(q.openrouter.usedPct, 40);
  assert.strictEqual(q.openrouter.window, 'OpenRouter · requests today');
});

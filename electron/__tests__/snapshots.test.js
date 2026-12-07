'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startSnapshots } = require('../snapshots');

test('snapshots: a collector that throws on start yields a no-data snapshot while others still send', async () => {
  const sent = [];
  const good = { id: 'good', start: async (emit) => { emit({ source: 'good', health: 'ok', at: 1, data: {} }); return () => {}; } };
  const bad = { id: 'bad', start: async () => { throw new Error('boom'); } };
  const s = startSnapshots({ collectors: [bad, good], send: (ch, p) => sent.push([ch, p]) }); await s.ready;
  assert.ok(sent.every(([ch]) => ch === 'snapshot'));
  assert.strictEqual(sent.find(([, p]) => p.source === 'bad')[1].health, 'no-data');
  assert.strictEqual(sent.find(([, p]) => p.source === 'good')[1].health, 'ok');
  await s.stop();
});

test('snapshots: stop() stops every collector', async () => {
  const stopped = [];
  const mk = (id) => ({ id, start: async () => () => stopped.push(id) });
  const s = startSnapshots({ collectors: [mk('a'), mk('b')], send: () => {} }); await s.ready;
  await s.stop();
  assert.deepStrictEqual(stopped.sort(), ['a', 'b']);
});

test('snapshot cache keeps latest per source and replays all', () => {
  const { createSnapshotCache } = require('../snapshots');
  const c = createSnapshotCache();
  c.set({ source: 'a', at: 1 }); c.set({ source: 'a', at: 2 }); c.set({ source: 'b', at: 3 }); c.set(null);
  const out = [];
  c.replay((ch, p) => out.push([ch, p.source, p.at]));
  assert.deepStrictEqual(out, [['snapshot', 'a', 2], ['snapshot', 'b', 3]]);
  assert.deepStrictEqual(c.list().map((s) => s.source).sort(), ['a', 'b']);
});

const providerSnapshots = (at) => ({
  'claude-pane-usage': { source: 'claude-pane-usage', health: 'ok', at, data: { windows: [
    { label: 'Claude · session (5-hour)', percentUsed: 35 },
    { label: 'Claude · week (all models)', percentUsed: 80 },
  ] } },
  'antigravity-usage': { source: 'antigravity-usage', health: 'ok', at, data: { windows: [{ label: 'Antigravity · Gemini (weekly)', percentUsed: 22 }] } },
  'codex-usage': { source: 'codex-usage', health: 'ok', at, data: { windows: [{ label: 'Codex · week', percentUsed: 55 }] } },
  'copilot-usage': { source: 'copilot-usage', health: 'ok', at, data: { windows: [{ label: 'Copilot · month', percentUsed: 40 }] } },
  'groq-usage': { source: 'groq-usage', health: 'ok', at, data: { windows: [{ label: 'Groq · requests today', percentUsed: 12, used: 120, limit: 1000, unit: 'req' }] } },
  'freebuff-usage': { source: 'freebuff-usage', health: 'ok', at, data: { windows: [{ label: 'Freebuff · session hours', percentUsed: 77, used: 77, limit: 100, unit: 'h' }] } },
});

test('snapshot cache hydrates every provider from disk before collectors run and replays all seven gauge sources', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-usage-'));
  const file = path.join(dir, 'usage-snapshots.json');
  const at = Date.parse('2026-11-03T08:00:00Z');
  const snapshots = providerSnapshots(at);
  fs.writeFileSync(file, JSON.stringify({ version: 1, snapshots }));
  const { createSnapshotCache } = require('../snapshots');
  const cache = createSnapshotCache({ file });
  assert.deepStrictEqual(cache.list().map((s) => s.source).sort(), Object.keys(snapshots).sort());
  const replayed = [];
  cache.replay((ch, p) => replayed.push([ch, p.source, p.at]));
  assert.strictEqual(replayed.length, 6);
  assert.ok(replayed.every(([ch, , timestamp]) => ch === 'snapshot' && timestamp === at));
  // Simulate collectors replacing each source; the file then hydrates the newer values.
  for (const s of Object.values(snapshots)) cache.set({ ...s, at: at + 1000 });
  const reloaded = createSnapshotCache({ file });
  assert.ok(reloaded.list().every((s) => s.at === at + 1000));
  assert.ok(!cache.list().some((s) => s.source === 'home-assistant'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('snapshot cache ignores an older event after startup hydration and does not persist non-usage data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-usage-'));
  const file = path.join(dir, 'usage-snapshots.json');
  const at = Date.parse('2026-11-03T08:00:00Z');
  fs.writeFileSync(file, JSON.stringify({ version: 1, snapshots: providerSnapshots(at) }));
  const { createSnapshotCache } = require('../snapshots');
  const cache = createSnapshotCache({ file });
  cache.set({ source: 'codex-usage', health: 'ok', at: at - 1, data: { windows: [] } });
  assert.strictEqual(cache.set({ source: 'antigravity-usage', health: 'no-data', at: at + 10, data: { windows: [], reason: 'probe timed out' } }), true);
  const preserved = cache.list().find((s) => s.source === 'antigravity-usage');
  assert.strictEqual(preserved.at, at);
  assert.strictEqual(preserved.probe.reason, 'probe timed out');
  cache.set({ source: 'home-assistant', health: 'ok', at: at + 5, data: { status: 'connected' } });
  assert.strictEqual(cache.set({ source: 'antigravity-usage', health: 'ok', at: at + 20, data: { windows: [{ label: 'Antigravity · Gemini (weekly)', percentUsed: 19 }] } }), true);
  assert.strictEqual(cache.list().find((s) => s.source === 'codex-usage').at, at);
  assert.strictEqual(cache.list().find((s) => s.source === 'antigravity-usage').at, at + 20);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).snapshots;
  assert.ok(!saved['home-assistant']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Claude footer reading keeps the 5-hour window until its reset; other sources still replace', () => {
  const { createSnapshotCache } = require('../snapshots');
  const c = createSnapshotCache();
  const at = Date.parse('2026-11-14T00:00:00Z');
  const snap = (source, t, windows) => ({ source, health: 'ok', at: t, data: { windows } });
  c.set(snap('claude-pane-usage', at, [{ label: 'Claude · session (5-hour)', percentUsed: 40, resetsAt: '2026-11-14T02:00:00Z' }, { label: 'Claude · week (all models)', percentUsed: 70, resetsAt: null }]));
  c.set(snap('claude-pane-usage', at + 60000, [{ label: 'Claude · week (all models)', percentUsed: 79, resetsAt: null }]));
  assert.deepStrictEqual(c.get('claude-pane-usage').data.windows.map((w) => [w.label, w.percentUsed]), [['Claude · session (5-hour)', 40], ['Claude · week (all models)', 79]]);
  c.set(snap('claude-pane-usage', Date.parse('2026-11-14T03:00:00Z'), [{ label: 'Claude · week (all models)', percentUsed: 80, resetsAt: null }]));
  assert.deepStrictEqual(c.get('claude-pane-usage').data.windows.map((w) => w.percentUsed), [80], 'a 5-hour window past its reset is dropped');
  c.set(snap('antigravity-usage', at, [{ label: 'a', percentUsed: 1, resetsAt: null }]));
  c.set(snap('antigravity-usage', at + 1, [{ label: 'b', percentUsed: 2, resetsAt: null }]));
  assert.deepStrictEqual(c.get('antigravity-usage').data.windows.map((w) => w.label), ['b']);
});

test('Claude week labels that differ only in spaces count as one window', () => {
  const { createSnapshotCache } = require('../snapshots');
  const c = createSnapshotCache();
  const snap = (t, windows) => ({ source: 'claude-pane-usage', health: 'ok', at: t, data: { windows } });
  c.set(snap(1, [{ label: 'Claude · session (5-hour)', percentUsed: 62, resetsAt: null }, { label: 'Claude · week (allmodels)', percentUsed: 91, resetsAt: null }]));
  c.set(snap(2, [{ label: 'Claude · week (all models)', percentUsed: 92, resetsAt: null }]));
  assert.deepStrictEqual(c.get('claude-pane-usage').data.windows.map((w) => w.percentUsed), [62, 92]);
});

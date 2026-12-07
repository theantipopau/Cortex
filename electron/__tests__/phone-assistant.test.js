'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { digest, createPhoneAssistant } = require('../phone-assistant');

const NOW = Date.parse('2026-11-22T08:00:00Z');
const GB = 1024 ** 3;
const state = {
  project: 'SampleProject',
  engine: { engine: 'claude', busy: true, jobs: 1, resting: false },
  jobs: [
    { id: 'aaa', worker: 'claude-sonnet', state: 'running', task: 'Audit Marringa nav', startedAt: NOW - 120000 },
    { id: 'bbb', worker: 'freebuff', state: 'done', summary: 'Changelog updated', startedAt: NOW - 900000, endedAt: NOW - 600000 },
    { id: 'ccc', worker: 'copilot', state: 'error', error: 'model refused Bearer abcdefghijklmnop', startedAt: NOW - 400000, endedAt: NOW - 300000 },
  ],
  telemetry: { at: NOW, system: { cpu: { value: 42 }, memory: { usedBytes: 19.6 * GB, totalBytes: 32 * GB }, disk: { freeBytes: 666 * GB, totalBytes: 2000 * GB, drive: 'C:' } }, gpu: { utilization: { value: 38 } } },
  decisions: [{ id: 'D-101', question: 'Commit the nav fixes?' }],
  run: { goal: 'Make every map playable', remainingMs: 3600000 },
  ha: 'connected',
};

test('digest is short plain text with running, recent, decisions, PC and Home Assistant lines', () => {
  const d = digest(state, { now: NOW });
  assert.match(d, /Project: SampleProject/);
  assert.match(d, /claude-sonnet running 2 min: Audit Marringa nav/);
  assert.match(d, /freebuff done 10 min ago: Changelog updated/);
  assert.match(d, /copilot error 5 min ago: model refused Bearer \[redacted\]/);
  assert.match(d, /D-101: Commit the nav fixes\?/);
  assert.match(d, /CPU 42%/);
  assert.match(d, /RAM 19\.6 of 32 GB/);
  assert.match(d, /GPU 38%/);
  assert.match(d, /Autopilot: Make every map playable/);
  assert.match(d, /Home Assistant: connected/);
  assert.ok(d.length < 4000);
});

test('the digest names a bad network and says nothing when it is fine', () => {
  assert.match(digest({ net: 'network slow: internet round trip 1.9 s' }), /Network: network slow: internet round trip 1\.9 s\./);
  assert.doesNotMatch(digest({ net: null }), /Network/);
});

test('digest survives an empty state', () => {
  assert.match(digest(null, { now: NOW }), /No jobs/);
});

test('answer uses the local model when up, else Groq, and keeps a short history per device', async () => {
  const seen = [];
  const a = createPhoneAssistant({
    getState: () => state, now: () => NOW,
    local: { available: () => false, chat: async () => 'local' },
    groq: async ({ messages }) => { seen.push(messages); return { text: 'Sir, one job is running.' }; },
  });
  assert.strictEqual(await a.answer('dev1', 'What is Cortex doing?'), 'Sir, one job is running.');
  await a.answer('dev1', 'And Freebuff?');
  const last = seen[1];
  assert.strictEqual(last[0].role, 'system');
  assert.match(last[0].content, /JARVIS/);
  assert.match(last[0].content, /claude-sonnet running/);
  assert.deepStrictEqual(last.slice(1).map((m) => m.role), ['user', 'assistant', 'user']);
  await a.answer('dev2', 'Hello');
  assert.deepStrictEqual(seen[2].slice(1).map((m) => m.role), ['user'], 'each device has its own history');
  const b = createPhoneAssistant({ getState: () => state, local: { available: () => true, chat: async () => 'from local' }, groq: async () => { throw new Error('no'); } });
  assert.strictEqual(await b.answer('d', 'hi'), 'from local');
});

test('answer falls back to Groq when the local model fails, and reports when nothing can answer', async () => {
  const a = createPhoneAssistant({ getState: () => state, local: { available: () => true, chat: async () => { throw new Error('down'); } }, groq: async () => ({ text: 'ok' }) });
  assert.strictEqual(await a.answer('d', 'hi'), 'ok');
  const none = createPhoneAssistant({ getState: () => state, local: null, groq: async () => { throw new Error('GROQ_API_KEY is not configured'); } });
  await assert.rejects(none.answer('d', 'hi'), /GROQ_API_KEY/);
});

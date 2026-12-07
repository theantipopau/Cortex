'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobJournal, toRecord } = require('../job-journal');

test('job journal strips full output and reloads a summary record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-journal-'));
  const file = path.join(dir, 'jobs.json');
  try {
    const journal = createJobJournal({ file, debounceMs: 1000 });
    journal.save([{
      id: 'a', worker: 'freebuff', task: 'do the thing', mode: 'edit', state: 'done', startedAt: 1, endedAt: 2,
      summary: 'ok', result: 'SECRET FULL OUTPUT', output: 'SECRET OUTPUT', changedFiles: ['src/a.js'],
    }]);
    assert.strictEqual(journal.flush(), true);
    const loaded = journal.load();
    assert.strictEqual(loaded.length, 1);
    assert.strictEqual(loaded[0].summary, 'ok');
    assert.deepStrictEqual(loaded[0].changedFiles, ['src/a.js']);
    assert.ok(!JSON.stringify(loaded).includes('SECRET'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('toRecord ignores invalid jobs and keeps a bounded attempt count', () => {
  assert.strictEqual(toRecord(null), null);
  assert.strictEqual(toRecord({}), null);
  const r = toRecord({ id: 'x', worker: 'w', task: 't', state: 'error', attempt: 2 });
  assert.strictEqual(r.attempt, 2);
  assert.strictEqual(r.state, 'error');
});

test('job journal keeps an old job whose cooldown is still running beyond the newest 50', () => {
  // 1 Dec: Antigravity cooled for 165 h; at about 40 jobs a day its job left the journal and a restart forgot the cooldown.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-journal-'));
  const file = path.join(dir, 'jobs.json');
  try {
    const journal = createJobJournal({ file, debounceMs: 1000 });
    const job = (id, extra = {}) => ({ id, worker: 'w', task: 't', mode: 'read', state: 'done', startedAt: 1, endedAt: 2, ...extra });
    const list = [
      job('cool', { worker: 'antigravity', state: 'error', error: 'quota', cooldownStart: 1, cooldownUntil: Date.now() + 3600e3 }),
      job('stale', { state: 'error', cooldownStart: 1, cooldownUntil: Date.now() - 1000 }),
      ...Array.from({ length: 60 }, (_, i) => job(`j${i}`)),
    ];
    journal.save(list);
    assert.strictEqual(journal.flush(), true);
    const loaded = journal.load();
    assert.strictEqual(loaded.length, 51);
    assert.strictEqual(loaded[0].id, 'cool');
    assert.ok(!loaded.some((r) => r.id === 'stale'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

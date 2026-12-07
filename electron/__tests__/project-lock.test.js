'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PROJECT_LOCK_MESSAGE, LOCK_FILE, acquireProjectLock } = require('../project-lock');

const project = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-lock-'));

test('a project lock records the PID and start time', () => {
  const dir = project();
  const lease = acquireProjectLock(dir, { pid: 4242, now: () => Date.parse('2026-11-04T09:00:00Z') });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8'));
  assert.deepStrictEqual(saved, { pid: 4242, startedAt: '2026-11-04T09:00:00.000Z' });
  lease.release();
  assert.strictEqual(fs.existsSync(path.join(dir, LOCK_FILE)), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a live owner blocks a second copy with the exact message', () => {
  const dir = project();
  const first = acquireProjectLock(dir, { pid: 4242, isAlive: () => true });
  assert.throws(
    () => acquireProjectLock(dir, { pid: 5151, isAlive: () => true }),
    (e) => e.message === PROJECT_LOCK_MESSAGE,
  );
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8')).pid, 4242);
  first.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a dead owner is cleared and the new lease cannot remove a replacement', () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, '.cortex'));
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid: 9999, startedAt: 'old' }));
  const replacement = acquireProjectLock(dir, { pid: 5151, isAlive: () => false });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8')).pid, 5151);
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid: 6161, startedAt: 'new' }));
  replacement.release();
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8')).pid, 6161);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a malformed lock is treated as stale', () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, '.cortex'));
  fs.writeFileSync(path.join(dir, LOCK_FILE), '{not json');
  const lease = acquireProjectLock(dir, { pid: 5151, isAlive: () => false });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8')).pid, 5151);
  lease.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

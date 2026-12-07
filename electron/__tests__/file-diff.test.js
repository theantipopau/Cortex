'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defaultFileDiff } = require('../jobs');

// 29 Nov: the review drawer's diff of one file: tracked edits against HEAD, untracked files as all-added.
test('defaultFileDiff shows a tracked edit and an untracked file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-diff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: dir, windowsHide: true });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '.'); git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'fresh\n');
  const tracked = await defaultFileDiff(dir, 'a.txt');
  assert.match(tracked, /^\+two$/m);
  const untracked = await defaultFileDiff(dir, 'new.txt');
  assert.match(untracked, /^\+fresh$/m);
  assert.strictEqual(await defaultFileDiff(dir, 'missing.txt'), '');
});

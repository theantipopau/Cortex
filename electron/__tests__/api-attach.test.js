'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { attachFiles } = require('../api-attach');

// 30 Nov: zai and groq read jobs get the named files attached, since they cannot read the project.
test('attachFiles attaches diffs, else file text, skips directories and stays inside the project', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'plain.rs'), 'fn main() {}\n');
  const fileDiff = async (_cwd, rel) => (rel === 'changed.rs' ? '@@ -1 +1 @@\n-old\n+new\n' : '');
  fs.writeFileSync(path.join(dir, 'changed.rs'), 'new\n');
  const out = await attachFiles(dir, ['changed.rs', 'plain.rs', 'src/', 'missing.rs'], { fileDiff });
  assert.match(out, /### changed\.rs \(uncommitted changes against HEAD\)\n```diff\n@@ -1 \+1 @@/);
  assert.match(out, /### plain\.rs \(current file\)\n```\nfn main\(\) \{\}/);
  assert.match(out, /### src\/\n\(a directory/);
  assert.match(out, /### missing\.rs\n\(not found\)/);
  assert.strictEqual(await attachFiles(dir, [], { fileDiff }), '');
});

test('attachFiles caps the total size', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const n of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(dir, `${n}.txt`), 'x'.repeat(20000));
  const out = await attachFiles(dir, ['a.txt', 'b.txt', 'c.txt', 'd.txt'], { fileDiff: async () => '' });
  assert.ok(out.length < 50000, `attached ${out.length} characters`);
  assert.match(out, /cut at 16000 characters/);
  assert.match(out, /### d\.txt\n\(not attached: the 48000-character limit was reached\)/);
});

// 3.1.7 (R5): 48k characters is more than Groq's per-minute token limit (HTTP 413).
test('attachFiles honours a smaller total for Groq (R5)', async (t) => {
  const { GROQ_ATTACH_TOTAL } = require('../api-attach');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = await attachFiles(dir, ['a.txt', 'b.txt', 'c.txt'], { total: GROQ_ATTACH_TOTAL, fileDiff: async () => 'x'.repeat(12000) });
  assert.strictEqual(GROQ_ATTACH_TOTAL, 16000);
  assert.match(out, /cut at 4000 characters/);
  assert.match(out, /### c\.txt\n\(not attached: the 16000-character limit was reached\)/);
});

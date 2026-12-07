'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Fixtures are recorded from real sessions, so they are the one place where a
// home path, a user name or a key can slip into the repository unnoticed. This
// test is the gate: the list below is the policy, and a match fails the suite.
// The collector fixtures moved here from server/__tests__/fixtures in 3.0.
const ROOTS = [
  path.join(__dirname, 'fixtures'),
];

const FORBIDDEN = [
  ['windows profile path', /[A-Za-z]:\\{1,2}Users\\{1,2}/i],
  ['posix home path', /\/(?:home|Users)\/[A-Za-z0-9._-]+\//],
  ['recorded project folder', /SampleProject/i],
  ['user name', /\bMatt\b/],
  ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['openai-style key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github token', /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack token', /\bxox[bpas]-[A-Za-z0-9-]{10,}/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._-]{12,}/],
];

function walk(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

test('committed fixtures carry no user paths, names or secrets', () => {
  const files = ROOTS.flatMap((root) => {
    assert.ok(fs.existsSync(root), `fixture root exists: ${root}`);
    return walk(root);
  });
  assert.ok(files.length > 10, `scanned ${files.length} fixture files`);

  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [label, pattern] of FORBIDDEN) {
      if (pattern.test(text)) hits.push(`${path.basename(file)}: ${label}`);
    }
  }
  assert.deepStrictEqual(hits, [], `fixtures must be scrubbed:\n${hits.join('\n')}`);
});

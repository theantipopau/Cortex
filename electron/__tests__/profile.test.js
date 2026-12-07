'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUserProfile, validName, DEFAULT_USER_NAME, MAX_NAME } = require('../profile');
const { fileStore } = require('../home-assistant');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-profile-'));

test('defaults to the neutral user name and persists a configured name', () => {
  const file = path.join(tmp(), 'profile.json');
  const p = createUserProfile({ store: fileStore({ file }) });
  assert.strictEqual(p.info().userName, DEFAULT_USER_NAME);
  assert.strictEqual(p.name(), 'the user');
  p.setUserName('  Alex  ');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { userName: 'Alex' });
  assert.deepStrictEqual(createUserProfile({ store: fileStore({ file }) }).info(), { userName: 'Alex' });
});

test('rejects empty, overlong and control-character names without overwriting the saved value', () => {
  const file = path.join(tmp(), 'profile.json');
  const p = createUserProfile({ store: fileStore({ file }) });
  p.setUserName('Alex');
  for (const bad of ['', '   ', 'x'.repeat(MAX_NAME + 1), 'line\nbreak']) {
    assert.throws(() => p.setUserName(bad), /Name must be/);
  }
  assert.strictEqual(p.name(), 'Alex');
  assert.strictEqual(validName('  A  B  '), 'A B');
});
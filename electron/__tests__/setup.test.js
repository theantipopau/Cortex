'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSetup } = require('../setup');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-setup-'));
const fixture = (over = {}) => {
  const userData = tmp();
  let name = 'the user';
  const projects = [];
  const setup = createSetup({
    userData,
    profile: {
      info: () => ({ userName: name }),
      setUserName: (v) => { const s = String(v || '').trim(); if (!s) throw new Error('Name must be 1-50 characters'); name = s; },
    },
    projects: { add: (dirPath) => { const p = { id: 'p1', name: path.basename(dirPath), path: dirPath }; projects.push(p); return p; } },
    now: () => Date.UTC(2026, 10, 4, 12),
    ...over,
  });
  return { setup, userData, projects, name: () => name };
};

test('a fresh profile needs setup and stores name and folder', () => {
  const f = fixture();
  assert.deepStrictEqual(f.setup.state(), { needed: true, done: false, migrated: false, needsReentry: false, userName: 'the user' });
  const dir = tmp();
  const after = f.setup.complete({ userName: 'Alex', projectPath: dir });
  assert.strictEqual(after.needed, false);
  assert.strictEqual(after.done, true);
  assert.strictEqual(f.name(), 'Alex');
  assert.strictEqual(f.projects[0].path, dir);
  const saved = JSON.parse(fs.readFileSync(path.join(f.userData, 'setup.json'), 'utf8'));
  assert.strictEqual(saved.userName, 'Alex');
});

test('migrated data skips setup and refuses to overwrite it', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.userData, 'migration.json'), JSON.stringify({ at: 'x', files: ['profile.json'], secrets: [{ file: 'home-assistant.json', ok: false }] }));
  const s = f.setup.state();
  assert.strictEqual(s.needed, false);
  assert.strictEqual(s.migrated, true);
  assert.strictEqual(s.needsReentry, true);
  assert.strictEqual(f.setup.complete({ userName: 'Nope' }).error, 'migrated data skips setup');
});

test('validation errors leave setup open', () => {
  const f = fixture();
  const bad = f.setup.complete({ userName: '   ' });
  assert.match(bad.error, /Name must be/);
  assert.strictEqual(bad.needed, true);
});

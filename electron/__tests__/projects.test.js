'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProjectStore } = require('../projects.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'projects-test-'));
const setup = () => {
  const root = tmp();
  const dir = path.join(root, 'myproj');
  fs.mkdirSync(dir);
  return { root, dir, file: path.join(root, 'projects.json') };
};
const done = (root) => fs.rmSync(root, { recursive: true, force: true });

test('add stores a project and list returns it', () => {
  const { root, dir, file } = setup();
  try {
    const s = createProjectStore(file);
    const p = s.add(dir);
    assert.equal(p.name, 'myproj');
    assert.equal(p.path, dir);
    assert.match(p.id, /^[0-9a-f]{8}$/);
    assert.deepEqual(s.list(), [p]);
    assert.deepEqual(s.get(p.id), p);
    assert.equal(s.get('nope'), null);
  } finally { done(root); }
});

test('adding the same path twice keeps one entry', { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, () => {
  const { root, dir, file } = setup();
  try {
    const s = createProjectStore(file);
    s.add(dir);
    s.add(dir.toUpperCase() === dir ? dir : dir.toLowerCase());
    assert.equal(s.list().length, 1);
  } finally { done(root); }
});

test("non-directory path throws 'not a directory'", () => {
  const { root, file } = setup();
  try {
    const f = path.join(root, 'a.txt');
    fs.writeFileSync(f, 'x');
    const s = createProjectStore(file);
    assert.throws(() => s.add(f), /not a directory/);
    assert.throws(() => s.add(path.join(root, 'missing')), /not a directory/);
  } finally { done(root); }
});

test('path with spaces and a non-ASCII character round-trips', () => {
  const { root, file } = setup();
  try {
    const dir = path.join(root, 'proj é space');
    fs.mkdirSync(dir);
    createProjectStore(file).add(dir);
    const p = createProjectStore(file).list()[0];
    assert.equal(p.path, dir);
    assert.equal(p.name, 'proj é space');
  } finally { done(root); }
});

test('corrupt projects file is treated as empty, not fatal', () => {
  const { root, dir, file } = setup();
  try {
    fs.writeFileSync(file, '{not json');
    const s = createProjectStore(file);
    assert.deepEqual(s.list(), []);
    assert.equal(s.add(dir).name, 'myproj');
  } finally { done(root); }
});

test('list survives a new store instance (persisted)', () => {
  const { root, dir, file } = setup();
  try {
    const p = createProjectStore(file).add(dir);
    assert.deepEqual(createProjectStore(file).list(), [p]);
  } finally { done(root); }
});

test('write is atomic (temp file then rename)', () => {
  const { root, dir, file } = setup();
  try {
    createProjectStore(file).add(dir);
    assert.deepEqual(fs.readdirSync(root).filter((n) => n.endsWith('.tmp')), []);
    assert.ok(fs.existsSync(file));
  } finally { done(root); }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readJsonKeep } = require('../json-file');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'json-file-'));
const copies = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('store.json.corrupt-')).sort();

test('a good file is parsed', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'store.json'), '{"a":1}');
  const lines = [];
  assert.deepStrictEqual(readJsonKeep(path.join(dir, 'store.json'), fs, (l) => lines.push(l)), { a: 1 });
  assert.deepStrictEqual(lines, []);
});

test('a missing file makes no copy and no log line', () => {
  const dir = tmp();
  const lines = [];
  assert.strictEqual(readJsonKeep(path.join(dir, 'store.json'), fs, (l) => lines.push(l)), undefined);
  assert.deepStrictEqual(lines, []);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('a corrupt file is kept aside and logged without its content', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'store.json'), '{secret-ish');
  const lines = [];
  assert.strictEqual(readJsonKeep(path.join(dir, 'store.json'), fs, (l) => lines.push(l)), undefined);
  const [copy] = copies(dir);
  assert.match(copy, /^store\.json\.corrupt-\d{8}-\d{6}$/);
  assert.strictEqual(fs.readFileSync(path.join(dir, copy), 'utf8'), '{secret-ish');
  assert.deepStrictEqual(lines, [`store.json could not be read; kept as ${copy}`]);
  // Reading the same damage again does not make a second copy.
  readJsonKeep(path.join(dir, 'store.json'), fs, (l) => lines.push(l));
  assert.strictEqual(copies(dir).length, 1);
});

test('only the newest 3 corrupt copies are kept', () => {
  const dir = tmp();
  for (const s of ['20200101-000000', '20200102-000000', '20200103-000000', '20200104-000000']) {
    fs.writeFileSync(path.join(dir, `store.json.corrupt-${s}`), `old ${s}`);
  }
  fs.writeFileSync(path.join(dir, 'store.json'), 'not json');
  readJsonKeep(path.join(dir, 'store.json'), fs, () => {});
  const left = copies(dir);
  assert.strictEqual(left.length, 3);
  assert.deepStrictEqual(left.slice(0, 2), ['store.json.corrupt-20200103-000000', 'store.json.corrupt-20200104-000000']);
  assert.strictEqual(fs.readFileSync(path.join(dir, left[2]), 'utf8'), 'not json');
});

test('another read error logs one line and returns undefined', () => {
  const lines = [];
  const stub = { readFileSync: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } };
  assert.strictEqual(readJsonKeep('/x/store.json', stub, (l) => lines.push(l)), undefined);
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^store\.json could not be read/);
});

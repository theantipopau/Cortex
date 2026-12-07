'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEvidence } = require('../evidence');

test('lists the newest evidence images with thumbnails and only opens paths inside the evidence folders', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
  const put = (rel, t) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); fs.utimesSync(p, t, t); };
  put('Docs/evidence/s1/old.png', 1000);
  put('Docs/evidence/s2/a/new.png', 3000);
  put('.cortex/captures/cap.jpg', 2000);
  put('Docs/evidence/s2/notes.md', 4000);
  put('Content/secret.png', 5000);
  const thumbs = [];
  const ev = createEvidence({ getProjectPath: () => root, makeThumb: (abs) => { thumbs.push(abs); return `thumb:${path.basename(abs)}`; } });
  const l = ev.list(2);
  assert.deepStrictEqual(l.map((x) => [x.rel, x.thumb]), [['Docs/evidence/s2/a/new.png', 'thumb:new.png'], ['.cortex/captures/cap.jpg', 'thumb:cap.jpg']]);
  ev.list(2);
  assert.strictEqual(thumbs.length, 2, 'thumbnails are cached');
  assert.ok(ev.resolve('Docs/evidence/s1/old.png'));
  assert.strictEqual(ev.resolve('Content/secret.png'), null);
  assert.strictEqual(ev.resolve('Docs/evidence/../../Content/secret.png'), null);
  assert.strictEqual(ev.resolve('Docs/evidence/s2/notes.md'), null);
  assert.deepStrictEqual(createEvidence({ getProjectPath: () => null, makeThumb: () => null }).list(), []);
});

test('runs group evidence by folder with the report as caption, include GIFs and videos, and serve only evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evr-'));
  const put = (rel, t, body = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); fs.utimesSync(p, t, t); };
  put('Docs/evidence/s1/a/frame1.png', 1000);
  put('Docs/evidence/s1/a/result.json', 1000, JSON.stringify({ status: 'done', summary: 'Hand reaches  the mag.' }));
  put('Docs/evidence/s2/b/clip.mp4', 3000);
  put('Docs/evidence/s2/b/loop.gif', 2900);
  put('Docs/evidence/s2/b/notes.json', 2900, JSON.stringify({ verdict: 'Marks visible' }));
  const ev = createEvidence({ getProjectPath: () => root, makeThumb: (abs) => `t:${path.basename(abs)}` });
  const runs = ev.runs();
  assert.deepStrictEqual(runs.map((r) => [r.dir, r.caption, r.count]), [['Docs/evidence/s2/b', 'Marks visible', 2], ['Docs/evidence/s1/a', 'Hand reaches the mag.', 1]]);
  assert.strictEqual(runs[1].status, 'done');
  assert.deepStrictEqual(runs[0].items.map((i) => [i.kind, i.thumb]), [['video', null], ['gif', null]]);
  assert.strictEqual(runs[1].items[0].thumb, 't:frame1.png');
  assert.ok(ev.resolve('Docs/evidence/s2/b/clip.mp4'));
  assert.strictEqual(ev.resolve('Docs/evidence/s1/a/result.json'), null, 'only media is served');
});

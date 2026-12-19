'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCortexTrace } = require('../cortex-trace');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-trace-'));
const rows = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const clock = (start = Date.UTC(2026, 10, 2, 19, 42)) => {
  let t = start;
  return () => { t += 1000; return t; };
};

test('writes metadata, output, input and events as JSONL', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock(), meta: { appVersion: '2.4.5', platform: 'win32' } });
  trace.output('\u001b[32mhello');
  trace.input('a prompt');
  trace.event('engine', { engine: 'codex' });

  const info = trace.info();
  assert.strictEqual(info.enabled, true);
  assert.ok(info.file.startsWith(path.join(d, 'cortex-')));
  const r = rows(info.file);
  assert.strictEqual(r[0].kind, 'meta');
  assert.strictEqual(r[0].data.appVersion, '2.4.5');
  assert.deepStrictEqual(r.slice(1).map((x) => x.kind), ['output', 'input', 'event']);
  assert.strictEqual(r[1].data, '\u001b[32mhello');
  assert.deepStrictEqual(r[3].data, { name: 'engine', data: { engine: 'codex' } });
});

test('turning the toggle off stops writes and leaves the file intact; turning it on starts a new file', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock() });
  trace.output('one');
  const first = trace.info().file;
  const before = fs.readFileSync(first, 'utf8');
  trace.setEnabled(false);
  trace.output('must not be logged');
  assert.strictEqual(fs.readFileSync(first, 'utf8'), before);
  assert.strictEqual(trace.info().enabled, false);
  assert.strictEqual(trace.info().file, null);

  const on = trace.setEnabled(true);
  assert.strictEqual(on.enabled, true);
  assert.notStrictEqual(on.file, first);
  trace.output('two');
  assert.deepStrictEqual(rows(on.file).slice(1).map((x) => x.data), ['two']);
});

test('disabled at startup creates no log until enabled', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, enabled: false, now: clock() });
  assert.strictEqual(trace.info().file, null);
  trace.output('no');
  assert.deepStrictEqual(fs.readdirSync(d), []);
  const on = trace.setEnabled(true);
  assert.ok(on.file);
  trace.input('yes');
  assert.deepStrictEqual(rows(on.file).slice(1).map((x) => x.data), ['yes']);
});

test('does not record empty pane chunks', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock() });
  trace.output('');
  trace.output('x');
  trace.output(null);
  assert.deepStrictEqual(rows(trace.info().file).slice(1).map((x) => x.data), ['x']);
});

test('rotates at the byte cap without losing records', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock(), maxBytes: 220 });
  trace.output('a'.repeat(100));
  trace.output('b'.repeat(100));
  trace.output('c'.repeat(20));
  const files = fs.readdirSync(d).filter((f) => f.endsWith('.jsonl'));
  assert.ok(files.length > 1);
  const kinds = files.flatMap((f) => rows(path.join(d, f))).map((x) => x.kind);
  assert.ok(kinds.filter((k) => k === 'output').length >= 3);
});

test('a new session keeps only the newest keepFiles logs and never touches other files', () => {
  const d = dir();
  for (let i = 0; i < 5; i += 1) {
    const f = path.join(d, `cortex-old-${i}.jsonl`);
    fs.writeFileSync(f, '{}\n');
    fs.utimesSync(f, 1000 + i, 1000 + i);
  }
  fs.writeFileSync(path.join(d, 'exit.log'), 'keep');
  const trace = createCortexTrace({ dir: d, now: clock(), keepFiles: 2 });
  trace.output('x');
  const left = fs.readdirSync(d).sort();
  assert.ok(left.includes('exit.log'));
  assert.ok(left.includes('cortex-old-4.jsonl') && left.includes('cortex-old-3.jsonl'));
  assert.ok(!left.includes('cortex-old-2.jsonl'));
  assert.ok(left.includes(path.basename(trace.info().file)));
});

test('retention also caps total size, newest first', () => {
  const d = dir();
  for (let i = 0; i < 4; i += 1) {
    const f = path.join(d, `cortex-big-${i}.jsonl`);
    fs.writeFileSync(f, 'x'.repeat(100));
    fs.utimesSync(f, 1000 + i, 1000 + i);
  }
  const trace = createCortexTrace({ dir: d, now: clock(), keepFiles: 40, keepBytes: 250 });
  trace.output('y');
  const left = fs.readdirSync(d).sort();
  assert.ok(left.includes('cortex-big-3.jsonl') && left.includes('cortex-big-2.jsonl'));
  assert.ok(!left.includes('cortex-big-1.jsonl') && !left.includes('cortex-big-0.jsonl'));
});

test('sampled output keeps one tail per interval and leaves events complete', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { createCortexTrace } = require('../cortex-trace');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
  let clock = 1000;
  const trace = createCortexTrace({ dir, now: () => clock, outputSampleMs: 60000, outputTailChars: 5 });
  trace.output('abcdefgh');
  trace.output('ij');
  clock += 60000;
  trace.output('klm');
  trace.event('job', { id: 1 });
  const lines = fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.filter((l) => l.kind === 'output').map((l) => l.data), ['defgh', 'ijklm']);
  assert.strictEqual(lines.filter((l) => l.kind === 'event').length, 1);
});

test('skips terminal focus reports, which were 1,087 of the input records by 19 Dec', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock() });
  trace.input('\u001b[I');
  trace.input('\u001b[O');
  trace.input('a prompt');
  assert.deepStrictEqual(rows(trace.info().file).slice(1).map((x) => x.data), ['a prompt']);
});

test('close writes one summary line counting what the session recorded', () => {
  const d = dir();
  const trace = createCortexTrace({ dir: d, now: clock() });
  const file = trace.info().file;
  trace.input('one');
  trace.input('[cortex] job 1 done');
  trace.event('job', {});
  trace.event('job', {});
  trace.event('wake', {});
  trace.close();
  const last = rows(file).at(-1);
  assert.strictEqual(last.kind, 'event');
  assert.strictEqual(last.data.name, 'summary');
  assert.deepStrictEqual(last.data.data.inputs, 2);
  assert.deepStrictEqual(last.data.data.appLines, 1);
  assert.deepStrictEqual(last.data.data.events, { job: 2, wake: 1 });
  assert.ok(last.data.data.minutes >= 0);
  trace.close();
  assert.strictEqual(rows(file).filter((r) => r.data && r.data.name === 'summary').length, 1, 'a second close writes nothing');
});

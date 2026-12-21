'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeLogs } = require('../collectors/claude-logs');

const FIX = path.join(__dirname, 'fixtures', 'claude');

function copyFix() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-'));
  fs.cpSync(FIX, dir, { recursive: true });
  return dir;
}
function nextSnapshot(emitted, pred, ms = 5000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      const s = emitted.find(pred);
      if (s) return resolve(s);
      if (Date.now() - t0 > ms) return reject(new Error('timeout'));
      setTimeout(poll, 25);
    })();
  });
}
async function run(root, opts) {
  const emitted = [];
  const stop = await claudeLogs(root, opts).start((s) => emitted.push(s));
  return { emitted, stop };
}
const byId = (s) => Object.fromEntries(s.data.sessions.map((x) => [x.id, x]));

test('parses all fixtures into the shape', async () => {
  const { emitted, stop } = await run(FIX);
  try {
    const snap = await nextSnapshot(emitted, (s) => s.data.sessions && s.data.sessions.length === 4);
    assert.equal(snap.source, 'claude-logs');
    assert.equal(snap.health, 'ok');
    assert.equal(typeof snap.at, 'number');
    const m = byId(snap);
    assert.deepEqual(Object.keys(m['s-normal']).sort(),
      ['id', 'lastActivity', 'model', 'project', 'skills', 'subagents', 'tokens']);
    assert.equal(m['s-normal'].project, 'proj-a');
    assert.equal(m['s-normal'].model, 'claude-test-1');
    assert.equal(m['s-normal'].tokens, 20); // duplicate streamed message counted once
    assert.equal(m['s-normal'].lastActivity, Date.parse('2026-01-01T00:00:02.000Z'));
    assert.equal(m['s-sub'].subagents, 1);
    assert.equal(m['s-sub'].tokens, 40); // main 20 + subagent 20
    assert.deepEqual(m['s-skill'].skills, ['demo-skill']);
    assert.equal(m['s-normal'].subagents, 0);
  } finally { stop(); }
});

test('truncated last line skipped; no duplicates on re-parse; no message text', async () => {
  const a = await run(FIX);
  const b = await run(FIX);
  try {
    const s1 = await nextSnapshot(a.emitted, (s) => s.data.sessions && s.data.sessions.length === 4);
    const s2 = await nextSnapshot(b.emitted, (s) => s.data.sessions && s.data.sessions.length === 4);
    assert.equal(byId(s1)['s-trunc'].tokens, 20);
    assert.deepEqual(s1.data, s2.data);
    assert.equal(s1.data.sessions.filter((x) => x.id === 's-trunc').length, 1);
    const json = JSON.stringify(s1);
    assert.ok(!json.includes('SECRET'));
  } finally { a.stop(); b.stop(); }
});

test('append emits updated snapshot incrementally', async () => {
  const root = copyFix();
  const { emitted, stop } = await run(root, { pollMs: 200 });
  try {
    await nextSnapshot(emitted, (s) => s.data.sessions && s.data.sessions.length === 4);
    const f = path.join(root, 'proj-a', 's-normal.jsonl');
    const origRead = fs.promises.open;
    try {
    let maxStart = -1;
    fs.promises.open = async function (...a) {
      const fh = await origRead.apply(this, a);
      if (String(a[0]).endsWith('s-normal.jsonl')) {
        const r = fh.read.bind(fh);
        fh.read = (buf, off, len, pos) => { maxStart = Math.max(maxStart, pos); return r(buf, off, len, pos); };
      }
      return fh;
    };
    const size = fs.statSync(f).size;
    fs.appendFileSync(f, JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:01:00.000Z',
      message: { id: 'm77', model: 'claude-test-1', content: [], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n');
    const snap = await nextSnapshot(emitted, (s) => byId(s)['s-normal'] && byId(s)['s-normal'].tokens === 22);
    assert.equal(byId(snap)['s-normal'].lastActivity, Date.parse('2026-01-01T00:01:00.000Z'));
    assert.equal(maxStart, size, 'read must start at previous byte offset');
    } finally { fs.promises.open = origRead; }
  } finally { stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('completing a truncated line later is picked up', async () => {
  const root = copyFix();
  const { emitted, stop } = await run(root, { pollMs: 200 });
  try {
    await nextSnapshot(emitted, (s) => s.data.sessions && s.data.sessions.length === 4);
    fs.appendFileSync(path.join(root, 'proj-a', 's-trunc.jsonl'),
      'l-test-1","content":[],"usage":{"input_tokens":4,"output_tokens":1}}}\n');
    await nextSnapshot(emitted, (s) => byId(s)['s-trunc'] && byId(s)['s-trunc'].tokens === 25);
  } finally { stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('missing root yields no-data, no throw', async () => {
  const { emitted, stop } = await run(path.join(os.tmpdir(), 'does-not-exist-claude-logs'));
  stop();
  assert.equal(emitted.at(-1).health, 'no-data');
  assert.equal(emitted.at(-1).source, 'claude-logs');
});

test('chunked read matches one-shot, including a line straddling a chunk boundary', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-chunk-'));
  fs.mkdirSync(path.join(root, 'p'));
  const lines = [];
  for (let i = 0; i < 40; i++) {
    lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date(1767225600000 + i * 1000).toISOString(),
      message: { id: 'm' + i, model: 'claude-test-1', content: [{ type: 'text', text: 'xé'.repeat(i + 1) }],
        usage: { input_tokens: 1, output_tokens: 1 } } }));
  }
  fs.writeFileSync(path.join(root, 'p', 's-big.jsonl'), lines.join('\n') + '\n');
  const one = await run(root);
  const small = await run(root, { chunkBytes: 37 }); // not aligned to any line
  try {
    const a = await nextSnapshot(one.emitted, (s) => s.data.sessions && s.data.sessions.length === 1);
    const b = await nextSnapshot(small.emitted, (s) => s.data.sessions && s.data.sessions.length === 1);
    assert.equal(a.data.sessions[0].tokens, 80);
    assert.deepEqual(b.data.sessions, a.data.sessions);
  } finally { one.stop(); small.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

// 3.2.2: every launch re-read all transcripts (6.7 GB, 15 s on the author's machine).
test('a restart continues from the saved offsets and reads only new bytes', async () => {
  const root = copyFix();
  const cacheFile = path.join(root, '..', `${path.basename(root)}-cache.json`);
  const a = await run(root, { cacheFile });
  const before = a.emitted.at(-1).data;
  await a.stop();
  const f = path.join(root, 'proj-a', 's-normal.jsonl');
  const size = fs.statSync(f).size;
  fs.appendFileSync(f, JSON.stringify({ type: 'assistant', message: { id: 'm88', content: [], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n');
  const orig = fs.promises.open;
  const opened = [];
  let b;
  try {
    fs.promises.open = async function (...x) {
      const fh = await orig.apply(this, x);
      const r = fh.read.bind(fh);
      fh.read = (buf, off, len, pos) => { opened.push([path.basename(String(x[0])), pos]); return r(buf, off, len, pos); };
      return fh;
    };
    b = await run(root, { cacheFile });
  } finally { fs.promises.open = orig; }
  const after = b.emitted.at(-1).data;
  await b.stop();
  assert.deepEqual(opened.filter(([n]) => n !== 's-trunc.jsonl'), [['s-normal.jsonl', size]]);
  const by = (d) => Object.fromEntries(d.sessions.map((x) => [x.id, x]));
  assert.equal(by(after)['s-normal'].tokens, 22);
  assert.deepEqual({ ...by(after), 's-normal': 0 }, { ...by(before), 's-normal': 0 });
  assert.ok(!fs.readFileSync(cacheFile, 'utf8').includes('SECRET'));
  // A file that shrank, or a damaged cache, is read again from the start.
  fs.writeFileSync(f, JSON.stringify({ type: 'assistant', message: { id: 'z', content: [], usage: { input_tokens: 3, output_tokens: 0 } } }) + '\n');
  const c = await run(root, { cacheFile }); await c.stop();
  assert.equal(by(c.emitted.at(-1).data)['s-normal'].tokens, 3);
  fs.writeFileSync(cacheFile, '{broken');
  const d = await run(root, { cacheFile }); await d.stop();
  assert.equal(d.emitted.at(-1).data.sessions.length, 4);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(cacheFile, { force: true });
});

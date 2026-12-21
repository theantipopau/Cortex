'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCortexChat, parseTranscript, projectSlug } = require('../cortex-chat');

const line = (o) => JSON.stringify(o);
test('the transcript becomes text, tool cards with results, and app lines; job sessions are skipped', () => {
  assert.strictEqual(projectSlug(String.raw`E:\SampleProject`), 'E--SampleProject');
  const cortex = [
    line({ type: 'mode', mode: 'normal' }),
    line({ type: 'user', entrypoint: 'cli', timestamp: '2026-11-21T01:00:00Z', message: { content: '[cortex] job a1 done: ok' } }),
    line({ type: 'user', message: { content: 'please fix the reload' } }),
    line({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'On it.' }, { type: 'tool_use', id: 't1', name: 'mcp__cortex__delegate', input: { worker: 'freebuff', task: 'fix it' } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"jobId":"b2"}' }] }] } }),
    line({ type: 'user', isSidechain: true, message: { content: 'subagent chatter' } }),
  ].join('\n');
  const msgs = parseTranscript(cortex);
  assert.deepStrictEqual(msgs.map((m) => m.role), ['app', 'user', 'cortex', 'tool']);
  assert.strictEqual(msgs[3].name, 'delegate');
  assert.strictEqual(msgs[3].result, '{"jobId":"b2"}');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cortex.jsonl'), cortex);
  fs.writeFileSync(path.join(dir, 'job.jsonl'), line({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'TASK: x' } }));
  const t = Date.now() / 1000; fs.utimesSync(path.join(dir, 'job.jsonl'), t + 5, t + 5);
  const r = createCortexChat({ getProjectPath: () => 'E:/Game', home }).read();
  assert.strictEqual(r.file, 'cortex.jsonl', 'the newer job transcript is not Cortex');
  assert.strictEqual(r.messages.length, 4);
});

test('a growing transcript is read from where the last read stopped, and tool results still pair up', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's.jsonl');
  const first = [
    line({ type: 'user', entrypoint: 'cli', message: { content: 'hello' } }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.rs' } }] } }),
  ].join('\n');
  // The second write ends mid-line, as a transcript does while Claude is writing it.
  const result = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'fn main' }] } });
  fs.writeFileSync(file, `${first}\n${result.slice(0, 20)}`);
  let bytes = 0;
  const spy = { ...fs, readFileSync: (...a) => { const b = fs.readFileSync(...a); bytes += b.length; return b; }, readSync: (...a) => { const n = fs.readSync(...a); bytes += n; return n; } };
  const chat = createCortexChat({ getProjectPath: () => 'E:/Game', home, fs: spy });
  assert.strictEqual(chat.read().messages.length, 2);
  fs.appendFileSync(file, `${result.slice(20)}\n${line({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } })}\n`);
  const before = bytes;
  const r = chat.read();
  assert.deepStrictEqual(r.messages.map((m) => m.role), ['user', 'tool', 'cortex']);
  assert.strictEqual(r.messages[1].result, 'fn main');
  assert.ok(bytes - before < fs.statSync(file).size, `read ${bytes - before} bytes, not the whole file`);
});

test('a delegate call reads as worker (mode): task, for the job card', () => {
  const line = JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T07:00:00Z', message: { content: [{ type: 'tool_use', id: 'x1', name: 'mcp__cortex__delegate', input: { worker: 'freebuff', mode: 'edit', task: 'Fix the\nshadow lock' } }] } });
  const [m] = parseTranscript(line);
  assert.strictEqual(m.name, 'delegate');
  assert.strictEqual(m.label, 'freebuff (edit): Fix the shadow lock');
});

// 3.1.6 token trim: compaction comes sooner now, and its summary showed as a long message from the user.
test('a compaction summary becomes one app line, not a message from the user', () => {
  const long = `This session is being continued from a previous conversation. ${'Summary text. '.repeat(400)}`;
  const line = JSON.stringify({ type: 'user', isCompactSummary: true, timestamp: '2026-12-05T10:00:00.000Z', message: { role: 'user', content: long } });
  const out = parseTranscript(line);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].role, 'app');
  assert.strictEqual(out[0].kind, 'compact');
  assert.strictEqual(out[0].text, 'Context compacted');
  assert.ok(long.startsWith(out[0].summary));
  assert.ok(out[0].summary.length <= 4000 && out[0].summary.length > 3000);
  assert.strictEqual(out[0].at, Date.parse('2026-12-05T10:00:00.000Z'));
  const arr = JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: [{ type: 'text', text: 'Short summary.' }] } });
  assert.deepStrictEqual(parseTranscript(arr).map((m) => [m.role, m.kind, m.summary]), [['app', 'compact', 'Short summary.']]);
});

// 3.1.6 chat v2: the session menu lists Cortex's own earlier transcripts only, read-only.
test('earlier sessions: Cortex transcripts only (no worker, no sidechain-only), newest first, live one excluded', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  const cortex = (text, ts) => [
    line({ type: 'user', entrypoint: 'cli', timestamp: ts, message: { content: text } }),
    line({ type: 'assistant', entrypoint: 'cli', timestamp: ts, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }] } }),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'old.jsonl'), cortex('first plan', '2026-12-01T08:00:00Z'));
  fs.writeFileSync(path.join(dir, 'mid.jsonl'), cortex('second plan', '2026-12-02T08:00:00Z'));
  fs.writeFileSync(path.join(dir, 'haiku.jsonl'), [
    line({ type: 'user', entrypoint: 'cli', timestamp: '2026-12-03T08:00:00Z', message: { content: 'worker task' } }),
    line({ type: 'assistant', entrypoint: 'cli', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'side.jsonl'), line({ type: 'assistant', entrypoint: 'cli', isSidechain: true, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }] } }));
  fs.writeFileSync(path.join(dir, 'live.jsonl'), cortex('now', '2026-12-04T08:00:00Z'));
  const t = Date.now() / 1000;
  ['old', 'mid', 'haiku', 'side', 'live'].forEach((n, i) => fs.utimesSync(path.join(dir, `${n}.jsonl`), t + i, t + i));
  const chat = createCortexChat({ getProjectPath: () => 'E:/Game', home });
  const list = chat.listSessions();
  assert.deepStrictEqual(list.map((s) => s.file), ['mid.jsonl', 'old.jsonl']);
  assert.strictEqual(list[0].firstLine, 'second plan');
  assert.strictEqual(list[0].startedAt, Date.parse('2026-12-02T08:00:00Z'));
  assert.ok(list[0].lastAt > list[1].lastAt);
  assert.deepStrictEqual(chat.readSession('mid.jsonl').messages.map((m) => m.text), ['second plan', 'ok']);
  for (const bad of ['haiku.jsonl', 'live.jsonl', '../x.jsonl', path.join(dir, 'old.jsonl'), 'nope.jsonl']) {
    assert.ok(chat.readSession(bad).error, `${bad} is refused`);
  }
});

// 3.1.6 chat v2: tool rows keep just enough input for a small diff, never the whole edit.
test('tool calls keep a trimmed input: Edit 12 lines each plus counts, Write 12 lines, Bash command; results 20 lines', () => {
  const big = Array.from({ length: 500 }, (_, i) => `old ${i}`).join('\n');
  const out = Array.from({ length: 40 }, (_, i) => `out ${i}`).join('\n');
  const msgs = parseTranscript([
    line({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'E:/Game/plan.md', old_string: big, new_string: 'new 1\nnew 2' } },
      { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: 'E:/Game/a.rs', content: Array.from({ length: 30 }, (_, i) => `w ${i}`).join('\n') } },
      { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'cargo test', description: 'run tests' } },
      { type: 'tool_use', id: 'r', name: 'Read', input: { file_path: 'E:/Game/b.rs' } },
    ] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: out }] } }),
  ].join('\n'));
  const [e, w, b, r] = msgs;
  assert.strictEqual(e.input.path, 'E:/Game/plan.md');
  assert.strictEqual(e.input.old.length, 12);
  assert.strictEqual(e.input.oldMore, 488);
  assert.deepStrictEqual(e.input.new, ['new 1', 'new 2']);
  assert.strictEqual(e.input.newMore, 0);
  assert.strictEqual(w.input.content.length, 12);
  assert.strictEqual(w.input.contentMore, 18);
  assert.deepStrictEqual(b.input, { command: 'cargo test' });
  assert.deepStrictEqual(r.input, { path: 'E:/Game/b.rs' });
  assert.strictEqual(b.result.split('\n').length, 21, '20 lines and a count');
  assert.match(b.result, /\+20 more lines$/);
  assert.ok(JSON.stringify(msgs).length < 4000, 'the 500-line edit is not carried whole');
});

// 3.2.1: a long Cortex session passed 64 MB and the chat showed "transcript too large to show".
test('a transcript bigger than the cap still shows its newest messages', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  const old = Array.from({ length: 50 }, (_, i) => line({ type: 'user', message: { content: `old ${i} ${'x'.repeat(200)}` } }));
  const text = [line({ type: 'user', entrypoint: 'cli', message: { content: 'start' } }), ...old,
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'newest' }] } })].join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'big.jsonl'), text);
  const chat = createCortexChat({ getProjectPath: () => 'E:/Game', home, maxBytes: 2000 });
  const r = chat.read();
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.messages.at(-1).text, 'newest');
  assert.ok(r.messages.length < 20, 'only the tail was read');
  const s = chat.readSession; // earlier sessions take the same path
  assert.strictEqual(typeof s, 'function');
});

test('the chat prefers the CLI session named Cortex over a newer plain claude run in the folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cortex.jsonl'), [line({ type: 'agent-name', agentName: 'Cortex' }), line({ type: 'user', entrypoint: 'cli', message: { content: 'from cortex' } })].join('\n'));
  fs.writeFileSync(path.join(dir, 'mine.jsonl'), line({ type: 'user', entrypoint: 'cli', message: { content: 'my own claude' } }));
  const t = Date.now() / 1000; fs.utimesSync(path.join(dir, 'mine.jsonl'), t + 5, t + 5);
  const r = createCortexChat({ getProjectPath: () => 'E:/Game', home }).read();
  assert.strictEqual(r.file, 'cortex.jsonl');
});

// 3.2.2: tool calls had pushed every message out of the 200-message window.
test('tool calls do not push the conversation out, and a higher limit loads earlier messages', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  const rows = [line({ type: 'user', entrypoint: 'cli', message: { content: 'first question' } })];
  for (let i = 0; i < 900; i++) rows.push(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Read', input: { file_path: `f${i}` } }] } }));
  for (let i = 0; i < 250; i++) rows.push(line({ type: 'assistant', message: { content: [{ type: 'text', text: `say ${i}` }] } }));
  fs.writeFileSync(path.join(dir, 's.jsonl'), `${rows.join('\n')}\n`);
  const chat = createCortexChat({ getProjectPath: () => 'E:/Game', home });
  const a = chat.read({ limit: 200 });
  assert.strictEqual(a.messages.filter((m) => m.role !== 'tool').length, 200);
  assert.strictEqual(a.more, true);
  const b = chat.read({ limit: 400 });
  assert.strictEqual(b.messages[0].text, 'first question', 'the first message is shown although 900 tools follow it');
  assert.ok(b.messages.filter((m) => m.role === 'tool').length <= 600);
  assert.strictEqual(b.more, false);
});

test('a read with the last rev returns only new and changed messages', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const dir = path.join(home, '.claude', 'projects', projectSlug('E:/Game'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, `${[line({ type: 'user', entrypoint: 'cli', message: { content: 'hello' } }),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.rs' } }] } })].join('\n')}\n`);
  const chat = createCortexChat({ getProjectPath: () => 'E:/Game', home });
  const first = chat.read({ limit: 200 });
  assert.strictEqual(first.patch, false);
  assert.strictEqual(first.messages.length, 2);
  const idle = chat.read({ limit: 200, since: first.rev });
  assert.deepStrictEqual([idle.patch, idle.messages.length, idle.rev], [true, 0, first.rev]);
  fs.appendFileSync(file, `${line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'fn main' }] } })}\n${line({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } })}\n`);
  const next = chat.read({ limit: 200, since: first.rev });
  assert.strictEqual(next.patch, true);
  assert.deepStrictEqual(next.messages.map((m) => [m.id, m.role]), [[first.messages[1].id, 'tool'], [next.messages[1].id, 'cortex']]);
  assert.strictEqual(next.messages[0].result, 'fn main');
  assert.strictEqual(chat.read({ limit: 200, since: 'other:9' }).patch, false, 'an unknown rev gets everything');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chatModelFingerprint, createModelWitness } = require('../freebuff-chat');

// 30 Nov: Freebuff's chat log is the only record of the model a job ran.
test('chatModelFingerprint finds the job chat by its task file and fingerprints the model handle', (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-chat-'));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const chats = path.join(configDir, 'projects', 'Example', 'chats');
  const mk = (name, file, handle) => {
    const dir = path.join(chats, name); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chat-meta.json'), JSON.stringify({ firstPrompt: `Your whole task is in the file .cortex/job-tasks/${file} in this project.` }));
    fs.writeFileSync(path.join(dir, 'log.jsonl'), `{"msg":"x","data":{"model":"${handle}"}}\n`);
  };
  mk('2026-11-30T01-00-00.000Z', 'task-aaaa1111.md', 'fbm1.SAME');
  mk('2026-11-30T01-05-00.000Z', 'task-bbbb2222.md', 'fbm1.SAME');
  mk('2026-11-30T01-09-00.000Z', 'task-cccc3333.md', 'fbm1.OTHER');
  const fp = (f) => chatModelFingerprint({ cwd: 'D:/Example', taskFile: `D:/Example/.cortex/job-tasks/${f}`, configDir });
  assert.match(fp('task-aaaa1111.md'), /^[0-9a-f]{12}$/);
  assert.strictEqual(fp('task-aaaa1111.md'), fp('task-bbbb2222.md'));
  assert.notStrictEqual(fp('task-aaaa1111.md'), fp('task-cccc3333.md'));
  assert.strictEqual(fp('task-none.md'), null);
  assert.ok(!fp('task-aaaa1111.md').includes('SAME'));
});

test('createModelWitness flags one fingerprint seen under two requested models', () => {
  const w = createModelWitness();
  assert.strictEqual(w.check('abc', 'DeepSeek V4.1 Flash'), 'recorded');
  assert.strictEqual(w.check('abc', 'DeepSeek V4.1 Flash'), 'consistent');
  assert.strictEqual(w.check('abc', 'MiMo 2.6 Pro'), 'mismatch');
  assert.strictEqual(w.check(null, 'MiMo 2.6 Pro'), 'unknown');
});

test('chat tail lists each new tool call once, from the job\'s own chat', () => {
  const { createChatTail } = require('../freebuff-chat');
  const os = require('node:os');
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtail-'));
  try {
    const chats = path.join(cfg, 'projects', 'Proj', 'chats');
    const mine = path.join(chats, '2026-12-01T07-08-50.672Z');
    const other = path.join(chats, '2026-12-01T07-09-00.000Z');
    for (const d of [mine, other]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(mine, 'chat-meta.json'), JSON.stringify({ firstPrompt: 'Your whole task is in .cortex/job-tasks/task-abc.md' }));
    fs.writeFileSync(path.join(other, 'chat-meta.json'), JSON.stringify({ firstPrompt: 'task-zzz.md' }));
    const write = (blocks) => fs.writeFileSync(path.join(mine, 'chat-messages.json'), JSON.stringify([{ variant: 'ai', blocks }]));
    write([{ type: 'tool', toolName: 'read_files', input: { paths: ['a.md', 'b.md'] } }]);
    const tail = createChatTail({ cwd: 'X:/Proj', taskFile: '/x/.cortex/job-tasks/task-abc.md', configDir: cfg });
    assert.deepStrictEqual(tail.poll(), ['· read_files a.md, b.md']);
    write([{ type: 'tool', toolName: 'read_files', input: { paths: ['a.md', 'b.md'] } }, { type: 'text', text: 'hm' }, { type: 'tool', toolName: 'run_terminal_command', input: { command: 'cargo  test\n -q' } }]);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(mine, 'chat-messages.json'), later, later);
    assert.deepStrictEqual(tail.poll(), ['· run_terminal_command cargo test -q']);
    assert.deepStrictEqual(tail.poll(), []);
  } finally { fs.rmSync(cfg, { recursive: true, force: true }); }
});

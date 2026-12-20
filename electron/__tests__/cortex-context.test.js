'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readCortexContext, readCortexFloor } = require('../cortex-context');
const { commandPaths, protectedPaths, claudePowerArgs } = require('../powers');

test('reads the Cortex session, not a newer worker session', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(dir, { recursive: true });
  const usage = (n) => JSON.stringify({ message: { usage: { input_tokens: 1, cache_read_input_tokens: n, cache_creation_input_tokens: 2 } } });
  const cortex = path.join(dir, 'a.jsonl');
  fs.writeFileSync(cortex, `{"type":"agent-name","agentName":"Cortex"}\n${usage(100)}\n${usage(240000)}\n`);
  const worker = path.join(dir, 'b.jsonl');
  fs.writeFileSync(worker, `${usage(7)}\n`);
  fs.utimesSync(cortex, new Date(1000), new Date(1000));
  // 3.2.1: a Claude Desktop session titled "Cortex" in the same folder is not the Cortex pane.
  fs.writeFileSync(path.join(dir, 'desk.jsonl'), `{"type":"agent-name","agentName":"Cortex"}\n{"type":"user","entrypoint":"claude-desktop"}\n${usage(9)}\n`);
  assert.strictEqual(await readCortexContext('E:/Game', { home }), 240003);
  assert.strictEqual(await readCortexContext('F:/None', { home }), null);
  fs.rmSync(home, { recursive: true, force: true });
});

test('edit jobs cannot touch the allow-list, and shell edit jobs cannot touch listed scripts', () => {
  const list = ['Tools/Validation/build.cmd', String.raw`UnrealEditor-Cmd.exe E:GG.uproject -run=pythonscript -script=Tools/Unreal/check.py`, 'npm test'];
  assert.deepStrictEqual(commandPaths(list), ['Tools/Validation/build.cmd', 'Tools/Unreal/check.py']);
  assert.strictEqual(protectedPaths(list)[0], '.cortex/allowed-commands.json');
  const denied = (o) => { const a = claudePowerArgs(o); return a[a.indexOf('--disallowedTools') + 1].split(','); };
  const shell = denied({ mode: 'edit', powers: ['shell'], allowedCommands: list });
  for (const rule of ['Edit(.cortex/allowed-commands.json)', 'Edit(Tools/Validation/build.cmd)', 'Edit(Tools/Unreal/check.py)']) assert.ok(shell.includes(rule), rule);
  const plain = denied({ mode: 'edit' });
  assert.ok(plain.includes('Edit(.cortex/allowed-commands.json)'));
  assert.ok(!plain.some((r) => r.includes('build.cmd')));
  assert.ok(!denied({ mode: 'read', powers: ['shell'], allowedCommands: list }).some((r) => r.startsWith('Edit(.cortex')));
});

test('the meter counts each Cortex API call once and reads only new bytes', async () => {
  const { createCortexMeter } = require('../cortex-context');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-'));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's.jsonl');
  const line = (id, cr) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 1, cache_read_input_tokens: cr } } });
  fs.writeFileSync(file, `${JSON.stringify({ agentName: 'Cortex' })}\n${line('a', 100)}\n${line('a', 100)}\n${line('b', 200)}\n`);
  const m = createCortexMeter({ home });
  assert.deepStrictEqual(await m.read('E:/Game'), { calls: 2, cacheRead: 300, subagents: [] });
  fs.appendFileSync(file, `${line('c', 50)}\n`);
  assert.deepStrictEqual(await m.read('E:/Game'), { calls: 3, cacheRead: 350, subagents: [] });
});

test('the meter lists Cortex subagents from their meta files only', async () => {
  const { createCortexMeter } = require('../cortex-context');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-'));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(path.join(dir, 'abc', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'abc.jsonl'), `${JSON.stringify({ agentName: 'Cortex' })}\n`);
  fs.writeFileSync(path.join(dir, 'abc', 'subagents', 'agent-1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Weapon audit', finished: true }));
  fs.writeFileSync(path.join(dir, 'abc', 'subagents', 'agent-1.jsonl'), 'transcript is never read');
  const r = await createCortexMeter({ home }).read('E:/Game');
  assert.deepStrictEqual(r.subagents.map((a) => [a.id, a.type, a.description, a.finished]), [['agent-1', 'Explore', 'Weapon audit', true]]);
});

// 3.1.7 (R2): the floor is the first call after the last compaction. The summary call before the
// boundary carries the old, large context and must not count.
test('readCortexFloor is the first call after the last compaction, not the summary call', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(dir, { recursive: true });
  const usage = (n) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 0, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } });
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 18000 } });
  fs.writeFileSync(path.join(dir, 'a.jsonl'), `{"type":"agent-name","agentName":"Cortex"}
${usage(90000)}
${boundary}
${usage(60000)}
${usage(130000)}
${boundary}
${usage(108000)}
${usage(112000)}
`);
  assert.strictEqual(await readCortexFloor('E:/Game', { home }), 108000);
  fs.rmSync(home, { recursive: true, force: true });
});

test('readCortexFloor is null before any compaction and before the first call after one', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
  const dir = path.join(home, '.claude', 'projects', 'E--Game');
  fs.mkdirSync(dir, { recursive: true });
  const usage = (n) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 0, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } });
  const f = path.join(dir, 'a.jsonl');
  fs.writeFileSync(f, `{"type":"agent-name","agentName":"Cortex"}
${usage(90000)}
`);
  assert.strictEqual(await readCortexFloor('E:/Game', { home }), null);
  fs.appendFileSync(f, `${JSON.stringify({ type: 'system', subtype: 'compact_boundary' })}
`);
  assert.strictEqual(await readCortexFloor('E:/Game', { home }), null);
  assert.strictEqual(await readCortexFloor('F:/None', { home }), null);
  fs.rmSync(home, { recursive: true, force: true });
});

// 3.1.7 final review (I1): the context read finished before the 4 MB floor read, so the first tick after
// a start compacted against no floor. The floor is set before the context reading that triggers compaction.
test('refreshCortexContext sets the floor before the context reading', async () => {
  const { refreshCortexContext } = require('../cortex-context');
  const calls = [];
  const engine = { setContextFloor: (n) => calls.push(['floor', n]), setContextTokens: (n) => calls.push(['tokens', n]) };
  const readFloor = () => new Promise((r) => setTimeout(() => r(108000), 20));
  const readContext = async () => 127000;
  await refreshCortexContext('E:/Game', engine, { readFloor, readContext });
  assert.deepStrictEqual(calls, [['floor', 108000], ['tokens', 127000]]);
  calls.length = 0;
  await refreshCortexContext('E:/Game', engine, { readFloor: async () => { throw new Error('x'); }, readContext });
  assert.deepStrictEqual(calls, [['floor', null], ['tokens', 127000]]);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inventory, slugOf, GENERIC_ERROR } = require('../collectors/inventory.js');

const FX = path.join(__dirname, 'fixtures', 'inventory');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const PROJ = 'E:\\Proj One';

function makeRoots() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-'));
  const claudeHome = path.join(t, 'claude');
  w(path.join(claudeHome, 'skills', 'sk-a', 'SKILL.md'), '---\nname: sk-a\ndescription: Does A things\n---\nbody SENTINEL-SECRET-BODY');
  w(path.join(claudeHome, 'skills', 'sk-b', 'SKILL.md'), '---\nname: "sk-b"\n---\n');
  fs.mkdirSync(path.join(claudeHome, 'skills', 'sk-nofile'), { recursive: true });
  fs.mkdirSync(path.join(claudeHome, 'plugins'), { recursive: true });
  fs.copyFileSync(path.join(FX, 'installed_plugins.json'), path.join(claudeHome, 'plugins', 'installed_plugins.json'));
  const mem = path.join(claudeHome, 'projects', slugOf(PROJ), 'memory');
  w(path.join(mem, 'MEMORY.md'), 'index');
  w(path.join(mem, 'note_1.md'), 'hello');
  w(path.join(mem, 'skip.txt'), 'no');
  const freebuffRoot = path.join(t, 'fb');
  fs.mkdirSync(path.join(freebuffRoot, 'account-skills', 'acct'), { recursive: true });
  fs.copyFileSync(path.join(FX, 'freebuff-current.json'), path.join(freebuffRoot, 'account-skills', 'acct', 'current.json'));
  const antigravityRoot = path.join(t, 'ag');
  fs.mkdirSync(path.join(antigravityRoot, 'builtin', 'skills', 'ag-one'), { recursive: true });
  fs.mkdirSync(path.join(antigravityRoot, 'builtin', 'skills', 'ag-two'), { recursive: true });
  const geminiConfig = path.join(t, 'mcp_config.json');
  fs.copyFileSync(path.join(FX, 'mcp_config.json'), geminiConfig);
  // hermetic: never read the real ~/.freebuff/mcp.json
  return { claudeHome, freebuffRoot, antigravityRoot, geminiConfig, mem, t, freebuffMcpFile: path.join(t, 'fb-mcp.json') };
}

async function run(opts, ms = 50) {
  const snaps = [];
  const inv = inventory({ intervalMs: 20, ...opts });
  const stop = await inv.start((s) => snaps.push(s));
  await wait(ms);
  stop();
  return { snaps, inv };
}
const names = (a, tool) => a.filter((x) => x.tool === tool).map((x) => x.name).sort();

test('slug: project path to claude folder name', () => {
  assert.equal(slugOf('E:\\SampleProject'), 'E--SampleProject');
  assert.equal(slugOf('E:\\Home Assistant'), 'E--Home-Assistant');
});

test('lists claude skills with descriptions', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const d = snaps[0].data;
  assert.equal(snaps[0].source, 'inventory');
  assert.equal(snaps[0].health, 'ok');
  assert.deepEqual(names(d.skills, 'claude'), ['sk-a', 'sk-b', 'sk-nofile']);
  assert.equal(d.skills.find((s) => s.name === 'sk-a').description, 'Does A things');
  assert.ok(!JSON.stringify(snaps).includes('SENTINEL-SECRET'));
});

test('lists claude plugins', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  assert.deepEqual(snaps[0].data.plugins.filter((p) => p.tool === 'claude').map((p) => [p.name, p.kind]).sort(),
    [['plug-one@market', 'plugin'], ['plug-two@market', 'plugin']]);
});

test('lists antigravity skills and mcp server names, never their env or args', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const d = snaps[0].data;
  assert.deepEqual(names(d.skills, 'antigravity'), ['ag-one', 'ag-two']);
  assert.deepEqual(d.plugins.filter((p) => p.tool === 'antigravity').map((p) => [p.name, p.kind]).sort(),
    [['demo-server', 'mcp'], ['other-server', 'mcp']]);
  assert.ok(!JSON.stringify(snaps).includes('SENTINEL'));
});

test('freebuff skills from current.json', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const f = snaps[0].data.skills.filter((s) => s.tool === 'freebuff');
  assert.deepEqual(f.map((s) => s.name).sort(), ['fb-alpha', 'fb-beta']);
  assert.equal(f.find((s) => s.name === 'fb-alpha').description, 'Alpha skill');
  assert.ok(!JSON.stringify(snaps).includes('SENTINEL'));
});

test('missing tool folder goes into missing and others still list', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, antigravityRoot: path.join(r.t, 'nope'), geminiConfig: path.join(r.t, 'nope.json'), getProjectPath: () => null });
  const d = snaps[0].data;
  assert.deepEqual(d.missing, ['antigravity']);
  assert.deepEqual(names(d.skills, 'claude'), ['sk-a', 'sk-b', 'sk-nofile']);
  assert.equal(snaps[0].health, 'ok');
});

test('everything missing => no-data', async () => {
  const x = path.join(os.tmpdir(), 'inv-nope-xyz');
  const { snaps } = await run({ claudeHome: x, freebuffRoot: x, antigravityRoot: x, geminiConfig: x, getProjectPath: () => null });
  assert.equal(snaps[0].health, 'no-data');
  assert.deepEqual(snaps[0].data.missing.slice().sort(), ['antigravity', 'claude', 'freebuff']);
});

test("memory lists the loaded project's md files with sizes", { skip: process.platform !== 'win32' && 'Windows paths and tools only' }, async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => PROJ });
  const m = snaps[0].data.memory;
  assert.equal(m.project, 'Proj One');
  assert.deepEqual(m.files.map((f) => [f.name, f.bytes]).sort(), [['MEMORY.md', 5], ['note_1.md', 5]]);
  assert.ok(!JSON.stringify(snaps).includes('E:\\'));
});

test('memory follows the loaded project', async () => {
  const r = makeRoots();
  let p = null;
  const snaps = [];
  const stop = await inventory({ ...r, getProjectPath: () => p, intervalMs: 20 }).start((s) => snaps.push(s));
  assert.equal(snaps[0].data.memory.project, null);
  p = PROJ;
  await wait(80);
  stop();
  assert.equal(snaps[snaps.length - 1].data.memory.files.length, 2);
});

test('memory:read rejects names not in the list and path traversal', async () => {
  const r = makeRoots();
  w(path.join(r.claudeHome, 'secret.md'), 'TOP');
  const { inv } = await run({ ...r, getProjectPath: () => PROJ });
  assert.deepEqual(await inv.readMemory('note_1.md'), { text: 'hello', truncated: false });
  for (const bad of ['missing.md', '..\\secret.md', '../secret.md', 'a/b.md', 'a\\b.md', 'skip.txt', '', 5, null, 'note_1.md\0']) {
    assert.equal(await inv.readMemory(bad), null, String(bad));
  }
});

test('memory:read caps at 256 KB with truncated:true', async () => {
  const r = makeRoots();
  w(path.join(r.mem, 'big.md'), 'x'.repeat(300 * 1024));
  const { inv } = await run({ ...r, getProjectPath: () => PROJ });
  const o = await inv.readMemory('big.md');
  assert.equal(o.truncated, true);
  assert.equal(o.text.length, 256 * 1024);
});

test('stop() prevents further emits; throwing emit tolerated', async () => {
  const r = makeRoots();
  let n = 0;
  const stop = await inventory({ ...r, getProjectPath: () => null, intervalMs: 10 }).start(() => { n++; throw new Error('x'); });
  stop();
  const c = n;
  await wait(50);
  assert.equal(n, c);
});

test('never throws on a throwing getProjectPath', async () => {
  const r = makeRoots();
  const { snaps } = await run({ ...r, getProjectPath: () => { throw new Error('boom'); } });
  assert.ok(snaps.length >= 1);
  assert.equal(typeof GENERIC_ERROR, 'string');
});

test('missing ~/.claude/skills does not hide plugins', async () => {
  const r = makeRoots();
  fs.rmSync(path.join(r.claudeHome, 'skills'), { recursive: true, force: true });
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const d = snaps[0].data;
  assert.deepEqual(names(d.skills, 'claude'), []);
  assert.deepEqual(names(d.plugins, 'claude'), ['plug-one@market', 'plug-two@market']);
  assert.ok(!d.missing.includes('claude'));
});

test('symlinked skill folders are listed', async () => {
  const r = makeRoots();
  const target = path.join(r.t, 'elsewhere', 'sk-linked');
  w(path.join(target, 'SKILL.md'), '---\nname: sk-linked\n---\n');
  fs.symlinkSync(target, path.join(r.claudeHome, 'skills', 'sk-linked'), 'junction');
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  assert.ok(names(snaps[0].data.skills, 'claude').includes('sk-linked'));
});

test('oversized json (> 1 MiB) is not parsed', async () => {
  const r = makeRoots();
  w(path.join(r.claudeHome, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { big: [] }, pad: 'x'.repeat(1024 * 1024 + 1) }));
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  assert.deepEqual(names(snaps[0].data.plugins, 'claude'), []);
  assert.deepEqual(names(snaps[0].data.skills, 'claude'), ['sk-a', 'sk-b', 'sk-nofile']);
});

test('freebuff skills file larger than 1 MB still lists (real files are ~2.4 MB)', async () => {
  const r = makeRoots();
  const big = 'x'.repeat(50000);
  const skills = Array.from({ length: 50 }, (_, i) => ({ name: `fb-${i}`, description: 'd', instructions: big, files: [] }));
  w(path.join(r.freebuffRoot, 'account-skills', 'acct', 'current.json'), JSON.stringify({ revision: 1, settings: { skills } }));
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  assert.equal(snaps[0].data.skills.filter((s) => s.tool === 'freebuff').length, 50);
  assert.ok(!JSON.stringify(snaps).includes(big.slice(0, 100)), 'instructions are never emitted');
});

test('marks cortex-installed skills and skips .cortex-tmp dirs', async () => {
  const r = makeRoots();
  w(path.join(r.claudeHome, 'skills', 'sk-a', '.cortex-installed.json'), '{"source":"folder"}');
  w(path.join(r.claudeHome, 'skills', '.cortex-tmp-ab12cd34', 'SKILL.md'), '---\nname: half\n---');
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const d = snaps[0].data;
  assert.deepEqual(names(d.skills, 'claude'), ['sk-a', 'sk-b', 'sk-nofile']);
  assert.equal(d.skills.find((s) => s.name === 'sk-a').cortex, true);
  assert.equal(d.skills.find((s) => s.name === 'sk-b').cortex, undefined);
});

test('lists project mcp and freebuff connector names without env or args', async () => {
  const r = makeRoots();
  const proj = path.join(r.t, 'proj');
  w(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'npx', env: { GITHUB_TOKEN: 'ghp_leak' } }, fetch: { command: 'uvx' }, 'unreal-mcp': { url: 'http://127.0.0.1:1/mcp' } } }));
  w(path.join(proj, '.cortex', 'installed-mcp.json'), JSON.stringify({ servers: ['github'] }));
  w(r.freebuffMcpFile, JSON.stringify({ servers: { notion: { allowedTools: ['x'] }, off: { enabled: false } } }));
  const { snaps } = await run({ ...r, getProjectPath: () => proj });
  const d = snaps[0].data;
  assert.deepEqual(d.plugins.filter((p) => p.kind === 'mcp' && p.tool === 'claude').map((p) => [p.name, p.scope, !!p.cortex]), [['fetch', 'project', false], ['github', 'project', true]]);
  assert.deepEqual(d.plugins.filter((p) => p.tool === 'freebuff').map((p) => [p.name, p.kind]), [['notion', 'mcp']]);
  const text = JSON.stringify(snaps);
  assert.ok(!text.includes('ghp_leak'));
  assert.ok(!text.includes('npx'));
});

test('rescan emits a new skill immediately', async () => {
  const r = makeRoots();
  const inv = inventory({ intervalMs: 60000, ...r, getProjectPath: () => null });
  const snaps = [];
  const stop = await inv.start((s) => snaps.push(s));
  w(path.join(r.claudeHome, 'skills', 'fresh', 'SKILL.md'), '---\nname: fresh\n---');
  inv.rescan();
  stop();
  assert.ok(names(snaps.at(-1).data.skills, 'claude').includes('fresh'));
});

test('skills other tools installed (.agents, .codex, .copilot) list as "shared", first name wins, none is not missing', async () => {
  const r = makeRoots();
  w(path.join(r.t, '.agents', 'skills', 'ag-shared', 'SKILL.md'), '---\nname: ag-shared\ndescription: Shared skill\n---\nbody SENTINEL-SECRET-BODY');
  w(path.join(r.t, '.codex', 'skills', 'cx', 'SKILL.md'), '---\nname: cx\n---\n');
  w(path.join(r.t, '.copilot', 'skills', 'cx', 'SKILL.md'), '---\nname: cx\n---\n');
  const { snaps } = await run({ ...r, getProjectPath: () => null });
  const d = snaps[0].data;
  assert.deepEqual(names(d.skills, 'shared'), ['ag-shared', 'cx']);
  assert.equal(d.skills.find((s) => s.name === 'ag-shared').description, 'Shared skill');
  assert.ok(!d.missing.includes('shared'));
  assert.ok(!JSON.stringify(snaps).includes('SENTINEL'));
});

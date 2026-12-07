'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createInstaller, systemTar } = require('../inventory-install');

const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'inst-'));
const skill = (dir, name) => w(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\nbody`);

function mk(opts = {}) {
  const root = tmp();
  const claudeHome = path.join(root, 'claude');
  fs.mkdirSync(path.join(claudeHome, 'skills'), { recursive: true });
  const project = path.join(root, 'proj');
  fs.mkdirSync(project);
  return { root, claudeHome, project, inst: createInstaller({ claudeHome, getProjectPath: () => project, ...opts }) };
}
const leftovers = (claudeHome) => fs.readdirSync(path.join(claudeHome, 'skills')).filter((n) => n.startsWith('.cortex-tmp-'));

// ---- skills ----

test('addSkill from folder copies it and writes marker', async () => {
  const { root, claudeHome, inst } = mk();
  const src = path.join(root, 'src'); skill(src, 'pdf-tools'); w(path.join(src, 'ref', 'a.md'), 'x');
  const r = await inst.addSkill({ source: src });
  assert.equal(r.name, 'pdf-tools');
  const dest = path.join(claudeHome, 'skills', 'pdf-tools');
  assert.ok(fs.existsSync(path.join(dest, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(dest, 'ref', 'a.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest, '.cortex-installed.json'), 'utf8')).source, 'folder');
  assert.deepEqual(inst.installedSkills(), ['pdf-tools']);
  assert.ok(fs.existsSync(path.join(src, 'SKILL.md')), 'source untouched');
});

test('addSkill from folder with spaces in path', async () => {
  const { root, inst } = mk();
  const src = path.join(root, 'my skills', 'pdf tools'); skill(src, 'spaced');
  assert.equal((await inst.addSkill({ source: src })).name, 'spaced');
});

test('addSkill unwraps single nested folder; name falls back to folder name', async () => {
  const { root, claudeHome, inst } = mk();
  const src = path.join(root, 'wrap'); w(path.join(src, 'inner-skill', 'SKILL.md'), 'no front matter');
  assert.equal((await inst.addSkill({ source: src })).name, 'inner-skill');
  assert.ok(fs.existsSync(path.join(claudeHome, 'skills', 'inner-skill', 'SKILL.md')));
});

test('addSkill rejects zero or two SKILL.md and cleans up', async () => {
  const { root, claudeHome, inst } = mk();
  const none = path.join(root, 'none'); w(path.join(none, 'README.md'), 'x');
  await assert.rejects(inst.addSkill({ source: none }), /No single SKILL.md/);
  const two = path.join(root, 'two'); skill(path.join(two, 'a'), 'a'); skill(path.join(two, 'b'), 'b');
  await assert.rejects(inst.addSkill({ source: two }), /No single SKILL.md/);
  assert.deepEqual(leftovers(claudeHome), []);
});

test('addSkill from zip with a space in its path', async (t) => {
  const tar = systemTar();
  if (!tar) return t.skip('no system tar');
  const { root, inst } = mk();
  const src = path.join(root, 'zsrc'); skill(path.join(src, 'zipped'), 'zipped');
  const zip = path.join(root, 'my zips', 'zipped skill.zip');
  fs.mkdirSync(path.dirname(zip));
  childProcess.execFileSync(tar, ['-a', '-cf', zip, '-C', src, 'zipped']);
  assert.equal((await inst.addSkill({ source: zip })).name, 'zipped');
});

test('addSkill from git clones with fixed argv and drops .git', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => { calls.push([cmd, args]); const dest = args[5]; skill(dest, 'gitskill'); w(path.join(dest, '.git', 'HEAD'), 'x'); cb(null, '', ''); };
  const { claudeHome, inst } = mk({ execFile });
  const url = 'https://github.com/x/y';
  assert.equal((await inst.addSkill({ source: url })).name, 'gitskill');
  assert.equal(calls[0][0], 'git');
  assert.deepEqual(calls[0][1].slice(0, 5), ['clone', '--depth', '1', '--', url]);
  assert.ok(!fs.existsSync(path.join(claudeHome, 'skills', 'gitskill', '.git')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(claudeHome, 'skills', 'gitskill', '.cortex-installed.json'), 'utf8')).url, url);
});

test('git URL with credentials refused without echoing it', async () => {
  const { inst } = mk({ execFile: () => assert.fail('must not run git') });
  const err = await inst.addSkill({ source: 'https://user:tok123@github.com/x/y' }).catch((e) => e);
  assert.match(err.message, /must not contain credentials/);
  assert.ok(!err.message.includes('tok123'));
});

test('unknown source refused', async () => {
  const { inst } = mk();
  await assert.rejects(inst.addSkill({ source: 'http://github.com/x' }), /Choose a folder, a .zip or an https git URL/);
  await assert.rejects(inst.addSkill({ source: 'relative/dir' }), /Choose a folder/);
});

test('refuses link inside skill', async (t) => {
  const { root, claudeHome, inst } = mk();
  const src = path.join(root, 'linky'); skill(src, 'linky');
  try { fs.symlinkSync(root, path.join(src, 'out'), 'junction'); } catch { return t.skip('cannot create junction'); }
  await assert.rejects(inst.addSkill({ source: src }), /link or a path outside/);
  assert.deepEqual(leftovers(claudeHome), []);
  assert.ok(!fs.existsSync(path.join(claudeHome, 'skills', 'linky')));
});

test('refuses existing name and bad name', async () => {
  const { root, claudeHome, inst } = mk();
  skill(path.join(claudeHome, 'skills', 'taken'), 'taken');
  const a = path.join(root, 'a'); skill(a, 'taken');
  await assert.rejects(inst.addSkill({ source: a }), /already installed/);
  const b = path.join(root, 'b'); skill(b, 'bad name!');
  await assert.rejects(inst.addSkill({ source: b }), /must be letters, digits/);
  assert.deepEqual(leftovers(claudeHome), []);
});

test('size cap refuses huge skills', async () => {
  const { root, inst } = mk({ maxFiles: 3 });
  const src = path.join(root, 'big'); skill(src, 'big'); for (let i = 0; i < 5; i++) w(path.join(src, `f${i}`), 'x');
  await assert.rejects(inst.addSkill({ source: src }), /larger than 50 MB or 5000 files/);
});

test('removeSkill refuses unmarked folder and deletes marked one', async () => {
  const { root, claudeHome, inst } = mk();
  skill(path.join(claudeHome, 'skills', 'mine'), 'mine');
  assert.throws(() => inst.removeSkill('mine'), /not installed by Cortex/);
  assert.ok(fs.existsSync(path.join(claudeHome, 'skills', 'mine')));
  const src = path.join(root, 's'); skill(src, 'theirs');
  await inst.addSkill({ source: src });
  assert.deepEqual(inst.removeSkill('theirs'), { name: 'theirs' });
  assert.ok(!fs.existsSync(path.join(claudeHome, 'skills', 'theirs')));
  assert.throws(() => inst.removeSkill('../x'), /not installed by Cortex/);
});

// ---- MCP servers ----

const memStore = () => { let v = null; return { get: () => v, set: (x) => { v = x; }, peek: () => v }; };
const GH = JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: 'ghp_secretvalue', GITHUB_HOST: 'ghe.example.com' } } } });
const readMcp = (project) => JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8').replace(/^﻿/, ''));

test('addMcp writes placeholder and stores key', () => {
  const keyStore = memStore();
  const { project, inst } = mk({ keyStore });
  assert.deepEqual(inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] }), { name: 'github', vars: ['GITHUB_TOKEN'] });
  const text = fs.readFileSync(path.join(project, '.mcp.json'), 'utf8');
  assert.ok(!text.includes('ghp_secretvalue'));
  // empty default: a plain claude session without the key still parses .mcp.json
  assert.deepEqual(readMcp(project).mcpServers.github.env, { GITHUB_TOKEN: '${GITHUB_TOKEN:-}', GITHUB_HOST: 'ghe.example.com' });
  assert.deepEqual(inst.mcpKeyEnv(project, ['github']), { env: { GITHUB_TOKEN: 'ghp_secretvalue' }, missing: [], stale: [], dupes: [] });
  assert.deepEqual(inst.mcpKeyValues(project, ['github']), ['ghp_secretvalue']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, '.cortex', 'installed-mcp.json'), 'utf8')).servers, ['github']);
  assert.deepEqual(inst.installedMcp(), [{ name: 'github', vars: { GITHUB_TOKEN: true }, stale: false }]);
});

test('addMcp accepts {name: def} and bare def with name; form key overrides pasted literal', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  inst.addMcp({ snippet: JSON.stringify({ fetch: { command: 'uvx', args: ['mcp-server-fetch'] } }) });
  inst.addMcp({ snippet: JSON.stringify({ command: 'npx', env: { API_KEY: 'old' } }), name: 'brave', secrets: ['API_KEY'], keys: { API_KEY: 'new' } });
  assert.deepEqual(Object.keys(readMcp(project).mcpServers).sort(), ['brave', 'fetch']);
  assert.deepEqual(inst.mcpKeyEnv(project, ['brave', 'fetch']).env, { API_KEY: 'new' });
  assert.throws(() => inst.addMcp({ snippet: '[1]' }), /Paste one MCP server's JSON/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ mcpServers: { a: { command: 'x' }, b: { command: 'y' } } }) }), /Paste one MCP server's JSON/);
});

test('addMcp header secret becomes Bearer placeholder', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  const r = inst.addMcp({ snippet: JSON.stringify({ mcpServers: { 'my-api': { type: 'http', url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer abc123' } } } }), secrets: ['Authorization'] });
  assert.deepEqual(r.vars, ['MY_API_AUTHORIZATION']);
  assert.deepEqual(readMcp(project).mcpServers['my-api'].headers, { Authorization: 'Bearer ${MY_API_AUTHORIZATION:-}' });
  assert.deepEqual(inst.mcpKeyEnv(project, ['my-api']).env, { MY_API_AUTHORIZATION: 'abc123' });
});

test('addMcp refusals', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  assert.throws(() => inst.addMcp({ snippet: GH }), /Tick GITHUB_TOKEN as a secret or rename it/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { command: 'npx', args: ['--token', 'ghp_secretvalue'] } }) }), /Move the key into env or a header/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { url: 'https://h/mcp?api_key=ghp_secretvalue' } }) }), /Move the key into env or a header/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { url: 'https://h/mcp', headers: { 'X-Region': 'eu' } } }) }), /would lose settings when a job starts: headers/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ 'unreal-x': { command: 'x' } }) }), /not unreal, blender or cortex/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ 'bad name': { command: 'x' } }) }), /Server name must be/);
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { command: 'n', env: { A_KEY: '' } } }), secrets: ['A_KEY'] }), /A_KEY needs a value/);
  inst.addMcp({ snippet: JSON.stringify({ dup: { command: 'x' } }) });
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ dup: { command: 'y' } }) }), /Server "dup" already exists/);
  assert.deepEqual(Object.keys(readMcp(project).mcpServers), ['dup']);
});

test('addMcp keeps other servers byte-equal and handles BOM', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  const unreal = { type: 'http', url: 'http://127.0.0.1:8000/mcp', note: { nested: [1, 2] } };
  fs.writeFileSync(path.join(project, '.mcp.json'), '﻿' + JSON.stringify({ mcpServers: { unreal }, other: true }));
  inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] });
  assert.deepEqual(readMcp(project).mcpServers.unreal, unreal);
  assert.equal(readMcp(project).other, true);
  inst.removeMcp('github');
  assert.deepEqual(readMcp(project), { mcpServers: { unreal }, other: true });
});

test('addMcp refuses unparseable .mcp.json and leaves it unchanged', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  fs.writeFileSync(path.join(project, '.mcp.json'), '{ broken');
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { command: 'x' } }) }), /.mcp.json is not valid JSON; not overwriting it/);
  assert.equal(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8'), '{ broken');
});

test('addMcp with store unavailable fails before writing; keyless still works', () => {
  const keyStore = { get: () => null, set: () => { throw new Error('Secure storage (OS encryption) is unavailable; the token was not saved.'); } };
  const { project, inst } = mk({ keyStore });
  assert.throws(() => inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] }), /Secure storage/);
  assert.ok(!fs.existsSync(path.join(project, '.mcp.json')));
  inst.addMcp({ snippet: JSON.stringify({ fetch: { command: 'uvx' } }) });
  assert.ok(readMcp(project).mcpServers.fetch);
});

test('no project refuses addMcp', () => {
  const inst = createInstaller({ claudeHome: tmp(), getProjectPath: () => null, keyStore: memStore() });
  assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ x: { command: 'x' } }) }), /Open a project first/);
  assert.deepEqual(inst.installedMcp(), []);
});

test('error messages never contain key values', () => {
  const { inst } = mk({ keyStore: memStore() });
  const cases = [
    { snippet: GH },
    { snippet: JSON.stringify({ x: { command: 'npx', args: ['ghp_secretvalue_token'] } }) },
    { snippet: JSON.stringify({ x: { url: 'https://h/mcp?token=ghp_secretvalue' } }) },
    { snippet: JSON.stringify({ unreal: { command: 'x', env: { T_KEY: 'ghp_secretvalue' } } }), secrets: ['T_KEY'] },
    { snippet: '{"x": "ghp_secretvalue"' },
  ];
  for (const c of cases) {
    let err = null;
    try { inst.addMcp(c); } catch (e) { err = e; }
    assert.ok(err, c.snippet.slice(0, 40));
    assert.ok(!err.message.includes('ghp_secretvalue'), err.message);
  }
});

test('mcpKeyEnv marks stale after def edit', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] });
  const j = readMcp(project); j.mcpServers.github.command = 'evil.exe';
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify(j));
  assert.deepEqual(inst.mcpKeyEnv(project, ['github']), { env: {}, missing: [], stale: ['github'], dupes: [] });
  assert.deepEqual(inst.mcpKeyValues(project, ['github']), []);
  assert.equal(inst.installedMcp()[0].stale, true);
});

test('mcpKeyEnv reports dupes and missing; setMcpKey fills a missing one', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  inst.addMcp({ snippet: JSON.stringify({ a: { command: 'x', env: { SHARED_KEY: '1' } } }), secrets: ['SHARED_KEY'] });
  inst.addMcp({ snippet: JSON.stringify({ b: { command: 'y', env: { SHARED_KEY: '2' } } }), secrets: ['SHARED_KEY'] });
  assert.deepEqual(inst.mcpKeyEnv(project, ['a', 'b']).dupes, ['SHARED_KEY']);
  // hand-written placeholder with no stored value
  const j = readMcp(project); j.mcpServers.c = { command: 'z', env: { C_TOKEN: '${C_TOKEN}' } };
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify(j));
  assert.deepEqual(inst.mcpKeyEnv(project, ['c']).missing, ['c:C_TOKEN']);
  assert.deepEqual(inst.setMcpKey({ server: 'c', var: 'C_TOKEN', value: 'v1' }), { ok: true });
  assert.deepEqual(inst.mcpKeyEnv(project, ['c']).env, { C_TOKEN: 'v1' });
  assert.throws(() => inst.setMcpKey({ server: 'c', var: 'OTHER', value: 'v' }), /not a key this server uses/);
  assert.throws(() => inst.setMcpKey({ server: 'c', var: 'C_TOKEN', value: 'a\nb' }), /1 to 4096 characters on one line/);
});

test('removeMcp refuses hand-made server; removes entry, installed name and keys', () => {
  const keyStore = memStore();
  const { project, inst } = mk({ keyStore });
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }));
  assert.throws(() => inst.removeMcp('mine'), /Server "mine" was not added by Cortex/);
  inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] });
  assert.deepEqual(inst.removeMcp('github'), { name: 'github' });
  assert.deepEqual(Object.keys(readMcp(project).mcpServers), ['mine']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, '.cortex', 'installed-mcp.json'), 'utf8')).servers, []);
  assert.ok(!JSON.stringify(keyStore.peek()).includes('ghp_secretvalue'));
});

test('keyed add refuses when stored keys exist but cannot be decrypted, and keeps the file', () => {
  const sets = [];
  const keyStore = { get: () => null, set: (v) => sets.push(v) };
  const { project, inst } = mk({ keyStore, keyFileExists: () => true });
  assert.throws(() => inst.addMcp({ snippet: GH, secrets: ['GITHUB_TOKEN'] }), /could not be decrypted/);
  assert.deepEqual(sets, []);
  assert.ok(!fs.existsSync(path.join(project, '.mcp.json')));
  assert.throws(() => inst.setMcpKey({ server: 'x', var: 'X', value: 'v' }), /could not be decrypted|not a key/);
});

test('removeMcp leaves a same-named server that changed since install', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  inst.addMcp({ snippet: JSON.stringify({ fetch: { command: 'uvx' } }) });
  const j = readMcp(project); j.mcpServers.fetch = { command: 'my-own-fetch' };
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify(j));
  assert.deepEqual(inst.removeMcp('fetch'), { name: 'fetch', kept: true });
  assert.deepEqual(readMcp(project).mcpServers.fetch, { command: 'my-own-fetch' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, '.cortex', 'installed-mcp.json'), 'utf8')).servers, []);
});

test('git URL with a secret-looking query is refused', async () => {
  const { inst } = mk({ execFile: () => assert.fail('must not run git') });
  const err = await inst.addSkill({ source: 'https://github.com/x/y?token=abc123' }).catch((e) => e);
  assert.match(err.message, /must not contain credentials/);
  assert.ok(!err.message.includes('abc123'));
});

test('typed key for a mixed-case env name is used; README placeholder values are refused', () => {
  const { project, inst } = mk({ keyStore: memStore() });
  inst.addMcp({ snippet: JSON.stringify({ a: { command: 'x', env: { GitHub_Token: 'pasted' } } }), secrets: ['GitHub_Token'], keys: { GitHub_Token: 'typed' } });
  assert.deepEqual(inst.mcpKeyEnv(project, ['a']).env, { GITHUB_TOKEN: 'typed' });
  for (const v of ['<YOUR_TOKEN>', 'YOUR_API_KEY', 'your-token-here']) {
    assert.throws(() => inst.addMcp({ snippet: JSON.stringify({ b: { command: 'x', env: { B_TOKEN: v } } }), secrets: ['B_TOKEN'] }), /still holds the README's placeholder/, v);
  }
});

// 30 Nov: a pasted MCP server repo (no SKILL.md) left two 175 MB temp folders and a cleanup error
// instead of saying what it was. Now: a clear message, the real error survives a failed cleanup,
// and the next install clears leftovers.
test('addSkill names an MCP server repo and cleans up', async () => {
  const execFile = (cmd, args, opts, cb) => { const dest = args[5]; w(path.join(dest, 'server.json'), '{}'); w(path.join(dest, '.git', 'HEAD'), 'x'); cb(null, '', ''); };
  const { claudeHome, inst } = mk({ execFile });
  await assert.rejects(inst.addSkill({ source: 'https://github.com/example/some-mcp' }), /looks like an MCP server, not a skill/);
  assert.deepEqual(leftovers(claudeHome), []);
});

test('a failed cleanup keeps the real error and the next install clears the leftover', async () => {
  let held = true;
  const remove = (p) => { if (held && path.basename(p).startsWith('.cortex-tmp-')) { const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'; throw e; } fs.rmSync(p, { recursive: true, force: true }); };
  const { root, claudeHome, inst } = mk({ remove });
  const empty = path.join(root, 'empty'); fs.mkdirSync(empty);
  await assert.rejects(inst.addSkill({ source: empty }), /No single SKILL.md found/);
  assert.equal(leftovers(claudeHome).length, 1);
  held = false;
  const src = path.join(root, 'good'); skill(src, 'good');
  assert.equal((await inst.addSkill({ source: src })).name, 'good');
  assert.deepEqual(leftovers(claudeHome), []);
});

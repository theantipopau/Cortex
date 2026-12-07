'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFreebuffJobConfig, resolveFreebuffServers } = require('../freebuff-job');
const { createAdapters } = require('../job-adapters');

const CORTEX = { url: 'http://127.0.0.1:9999/mcp', token: 'token-for-test' };
const BLENDER = { command: 'blender-mcp', args: [] };
const UNREAL = { key: 'unreal-mcp', def: { type: 'http', url: 'http://127.0.0.1:30010/mcp' } };
const setupProject = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-job-project-'));
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agents', 'mcp.json'), JSON.stringify({ mcpServers: { cortex: { type: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer $CORTEX_MCP_TOKEN' } } } }));
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'unreal-mcp': UNREAL.def } }));
  return root;
};
const read = (job) => JSON.parse(fs.readFileSync(job.configPath, 'utf8')).mcpServers;

test('unreal job config contains Cortex plus only Unreal, with no unrelated connectors', () => {
  const project = setupProject();
  const before = fs.readFileSync(path.join(project, '.agents', 'mcp.json'), 'utf8');
  try {
    const job = createFreebuffJobConfig({ powers: ['unreal'], cwd: project, cortexMcp: CORTEX, findBlender: () => BLENDER, findUnreal: () => UNREAL });
    const servers = read(job);
    assert.deepStrictEqual(Object.keys(servers).sort(), ['cortex', 'unreal-mcp']);
    assert.deepStrictEqual(servers['unreal-mcp'], UNREAL.def);
    assert.deepStrictEqual(servers.cortex.headers, { Authorization: 'Bearer $CORTEX_MCP_TOKEN' });
    assert.ok(!fs.readFileSync(job.configPath, 'utf8').includes(CORTEX.token), 'the token is env-only');
    assert.strictEqual(fs.readFileSync(path.join(project, '.agents', 'mcp.json'), 'utf8'), before, 'project .agents is untouched');
    const home = job.home;
    job.cleanup();
    assert.ok(!fs.existsSync(home));
    job.cleanup(); // idempotent
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('blender and both-power jobs receive exactly their editor connectors; no editor power gets none', () => {
  const project = setupProject();
  try {
    const b = createFreebuffJobConfig({ powers: ['blender'], cwd: project, cortexMcp: CORTEX, findBlender: () => BLENDER, findUnreal: () => UNREAL });
    assert.deepStrictEqual(Object.keys(read(b)).sort(), ['blender', 'cortex']);
    b.cleanup();
    const both = createFreebuffJobConfig({ powers: ['blender', 'unreal'], cwd: project, cortexMcp: CORTEX, findBlender: () => BLENDER, findUnreal: () => UNREAL });
    assert.deepStrictEqual(Object.keys(read(both)).sort(), ['blender', 'cortex', 'unreal-mcp']);
    both.cleanup();
    const ordinary = createFreebuffJobConfig({ powers: ['shell'], cwd: project, cortexMcp: CORTEX, findBlender: () => BLENDER, findUnreal: () => UNREAL });
    assert.deepStrictEqual(Object.keys(read(ordinary)), ['cortex']);
    ordinary.cleanup();
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('missing requested connector fails before a config is handed over', () => {
  assert.throws(() => resolveFreebuffServers({ powers: ['unreal'], cwd: '/p', cortexMcp: CORTEX, findUnreal: () => null, findBlender: () => BLENDER }), /^Error: connector unavailable: unreal$/);
  assert.throws(() => resolveFreebuffServers({ powers: ['blender'], cwd: '/p', cortexMcp: CORTEX, findUnreal: () => UNREAL, findBlender: () => null }), /^Error: connector unavailable: blender$/);
  assert.throws(() => resolveFreebuffServers({ powers: [], cwd: '/p', cortexMcp: null }), /^Error: connector unavailable: cortex$/);
});

test('adapter preflight rejects a missing requested editor before the model starts', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-preflight-'));
  try {
    const ad = createAdapters({ cortexMcp: () => CORTEX });
    assert.throws(() => ad.freebuff.preflight({ powers: ['unreal'], cwd: project }), /connector unavailable: unreal/);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'unreal-mcp': UNREAL.def } }));
    assert.doesNotThrow(() => ad.freebuff.preflight({ powers: ['unreal'], cwd: project }));
    assert.throws(() => ad['claude-sonnet'].preflight({ powers: ['unreal'], cwd: path.join(project, 'missing') }), /connector unavailable: unreal/);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('adapter run receives the generated job config and cleans it after the turn', async () => {
  const project = setupProject();
  let seen = null;
  const client = {
    async callTool(req) {
      if (req.name === 'start_thread') return { structuredContent: { sessionId: 's', threadId: 't' } };
      if (req.name === 'run_turn') return { structuredContent: { state: 'done', result: { output: 'ok' } } };
      return {};
    },
    async close() {},
  };
  try {
    const ad = createAdapters({
      cortexMcp: () => CORTEX,
      freebuffClient: async (_cwd, _env, _platform, _resolve, opts) => {
        seen = { opts, config: JSON.parse(fs.readFileSync(path.join(opts.jobHome, '.agents', 'mcp.json'), 'utf8')).mcpServers };
        return client;
      },
    });
    const prepared = ad.freebuff.prepare({ powers: ['unreal'], cwd: project });
    const home = prepared.freebuffJob.home;
    const r = await ad.freebuff.run({ task: 'go', mode: 'read', cwd: project, powers: ['unreal'], signal: new AbortController().signal, onLine() {}, freebuffJob: prepared.freebuffJob });
    assert.strictEqual(r.result, 'ok');
    assert.strictEqual(seen.opts.cortexToken, CORTEX.token);
    assert.deepStrictEqual(Object.keys(seen.config).sort(), ['cortex', 'unreal-mcp']);
    assert.ok(!fs.existsSync(home), 'temporary home is removed when the job ends');
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

test('pruneFreebuffTemp removes only old Cortex Freebuff homes and shims', async () => {
  const fsx = require('node:fs'); const osx = require('node:os'); const px = require('node:path');
  const { pruneFreebuffTemp } = require('../freebuff-job');
  const tmp = fsx.mkdtempSync(px.join(osx.tmpdir(), 'fbprune-'));
  try {
    const mk = (name, dir) => { const f = px.join(tmp, name); if (dir) { fsx.mkdirSync(px.join(f, '.config', 'manicode'), { recursive: true }); fsx.writeFileSync(px.join(f, '.config', 'manicode', 'freebuff.exe'), 'x'); } else fsx.writeFileSync(f, 'x'); return f; };
    const old = mk('cortex-freebuff-job-AbC123', true);
    const shim = mk('cortex-freebuff-trust-123-0a1b2c3d.cmd', false);
    const fresh = mk('cortex-freebuff-job-Fresh1', true);
    const other = mk('cortex-freebuff-job-notmine-folder', true);
    const unrelated = mk('important.txt', false);
    const hour = 3600000;
    const later = Date.now() + 7 * hour;
    fsx.utimesSync(fresh, new Date(later), new Date(later));
    assert.strictEqual(await pruneFreebuffTemp({ tmpdir: tmp, now: () => later }), 2);
    assert.ok(!fsx.existsSync(old) && !fsx.existsSync(shim));
    assert.ok(fsx.existsSync(fresh) && fsx.existsSync(other) && fsx.existsSync(unrelated));
  } finally { fsx.rmSync(tmp, { recursive: true, force: true }); }
});

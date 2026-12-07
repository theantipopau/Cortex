'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { connectorCapabilities, resetConnectorCache, probeProcess, probeTcp } = require('../connectors');

const CORTEX = { url: 'http://127.0.0.1:9999/mcp', token: 'secret' };
const BLENDER = { command: 'blender-mcp', args: [] };
const UNREAL = { key: 'unreal-mcp', def: { type: 'http', url: 'http://127.0.0.1:30010/mcp' } };
const FREE = { state: 'configured', connectors: [{ key: 'u', configKey: 'unreal-mcp', source: 'C:/freebuff.json' }, { key: 'b', configKey: 'blender', source: 'C:/freebuff.json' }] };

test('the editor agent reports what its session gets, and editor offline is not worker unavailable', async () => {
  const c = await connectorCapabilities('claude-sonnet', {
    cwd: '/p', cortexMcp: CORTEX,
    findBlender: () => BLENDER, findUnreal: () => UNREAL,
    probeUnreal: async () => false, probeBlender: async () => true,
    cacheMs: 0,
  });
  assert.strictEqual(c.supportsUnreal, true);
  assert.strictEqual(c.unrealConnected, false);
  assert.strictEqual(c.blenderConnected, true);
  assert.deepStrictEqual(c.connectors.map((x) => [x.name, x.status]), [
    ['Unreal MCP', 'editor offline'], ['Blender MCP', 'ready'],
  ]);
});

test('missing editor registration is a configuration failure, and unsupported powers are absent', async () => {
  const c = await connectorCapabilities('claude-sonnet', {
    cwd: '/p', cortexMcp: CORTEX,
    findBlender: () => null, findUnreal: () => null,
    probeUnreal: async () => false, probeBlender: async () => false,
    cacheMs: 0,
  });
  assert.deepStrictEqual(c.connectors.map((x) => [x.name, x.status]), [
    ['Unreal MCP', 'not configured'], ['Blender MCP', 'not configured'],
  ]);
  const codex = await connectorCapabilities('codex', { cortexMcp: CORTEX, cacheMs: 0 });
  assert.strictEqual(codex.supportsUnreal, false);
  assert.strictEqual(codex.unrealConnected, null);
  assert.deepStrictEqual(codex.connectors, []);
});

test('cortex configuration failure is reported for freebuff rather than advertised globally', async () => {
  const c = await connectorCapabilities('freebuff', { cortexMcp: null, findFreebuff: () => FREE, findUnreal: () => UNREAL, findBlender: () => BLENDER, probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0 });
  assert.strictEqual(c.connectors.find((x) => x.name === 'Cortex job MCP').status, 'configuration failure');
});

test('Freebuff gets no editor connectors, even when its own config approves them', async () => {
  const c = await connectorCapabilities('freebuff', {
    cwd: '/p', cortexMcp: CORTEX, findFreebuff: () => FREE,
    findUnreal: () => UNREAL, findBlender: () => BLENDER,
    probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0,
  });
  assert.strictEqual(c.supportsUnreal, false);
  assert.strictEqual(c.supportsBlender, false);
  assert.deepStrictEqual(c.connectors.map((x) => [x.name, x.status]), [['Cortex job MCP', 'ready']]);
});

test('recovered definitions expose the source warning, and conflicting definitions fail closed', async () => {
  const warning = 'Recovered connector definitions from a malformed Claude config: C:/claude.json. Claude Desktop may not load this file.';
  const configured = await connectorCapabilities('claude-sonnet', {
    cwd: '/p',
    findUnreal: () => ({ state: 'configured', ...UNREAL }),
    findBlender: () => ({ state: 'configured', def: BLENDER, warning }),
    probeUnreal: async () => false, probeBlender: async () => false, cacheMs: 0,
  });
  assert.strictEqual(configured.connectors[1].status, 'editor offline');
  assert.strictEqual(configured.connectors[1].sourceWarning, warning);
  assert.strictEqual(configured.connectors[1].registration, 'configured');

  const conflicting = await connectorCapabilities('claude-sonnet', {
    cwd: '/p',
    findUnreal: () => ({ state: 'ambiguous', reason: 'two Unreal definitions' }),
    findBlender: () => ({ state: 'ambiguous', reason: 'two Blender definitions' }),
    probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0,
  });
  assert.deepStrictEqual(conflicting.connectors.map((x) => [x.status, x.reason]), [
    ['configuration failure', 'two Unreal definitions'], ['configuration failure', 'two Blender definitions'],
  ]);
});

test('editor offline stays distinct from an invalid registration', async () => {
  const offline = await connectorCapabilities('claude-sonnet', {
    cwd: '/p', findUnreal: () => ({ state: 'configured', ...UNREAL }), findBlender: () => ({ state: 'configured', def: BLENDER }),
    probeUnreal: async () => false, probeBlender: async () => false, cacheMs: 0,
  });
  assert.deepStrictEqual(offline.connectors.map((x) => x.status), ['editor offline', 'editor offline']);
  const invalid = await connectorCapabilities('claude-sonnet', {
    cwd: '/p', findUnreal: () => ({ state: 'invalid', reason: 'bad unreal' }), findBlender: () => ({ state: 'invalid', reason: 'bad blender' }),
    probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0,
  });
  assert.deepStrictEqual(invalid.connectors.map((x) => [x.status, x.reason]), [
    ['configuration failure', 'bad unreal'], ['configuration failure', 'bad blender'],
  ]);
});

test('default registration readers preserve an invalid project or Claude config', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'connectors-'));
  fs.writeFileSync(path.join(d, '.mcp.json'), '{ bad');
  const c = await connectorCapabilities('claude-sonnet', {
    cwd: d, findBlender: () => ({ files: [] }), probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0,
  });
  assert.strictEqual(c.connectors.find((x) => x.name === 'Unreal MCP').status, 'configuration failure');
  assert.match(c.connectors.find((x) => x.name === 'Unreal MCP').reason, /Invalid \.mcp\.json/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('resetConnectorCache forces a fresh registration read', async () => {
  resetConnectorCache();
  let reads = 0;
  let registration = BLENDER;
  let at = 1000;
  const options = {
    cwd: '/cache-reset-test',
    findBlender: () => { reads += 1; return registration; },
    probeBlender: async () => false,
    now: () => at,
  };
  try {
    const first = await connectorCapabilities('claude-sonnet', options);
    assert.strictEqual(first.connectors.find((x) => x.name === 'Blender MCP').status, 'editor offline');
    await connectorCapabilities('claude-sonnet', options);
    assert.strictEqual(reads, 1);
    registration = null;
    resetConnectorCache();
    const second = await connectorCapabilities('claude-sonnet', options);
    assert.strictEqual(reads, 2);
    assert.strictEqual(second.connectors.find((x) => x.name === 'Blender MCP').status, 'not configured');
  } finally {
    resetConnectorCache();
  }
});

test('tcp probe distinguishes closed and reachable loopback endpoints', async () => {
  assert.strictEqual(await probeTcp('http://127.0.0.1:1/mcp', { timeoutMs: 100 }), false);
  assert.strictEqual(await probeTcp('not a url'), null);
});

test('Windows process probe uses one tasklist listing and distinguishes running from closed', async () => {
  const run = (stdout, err = null) => new Promise((resolve) => {
    const calls = [];
    probeProcess(['blender.exe', 'blender'], {
      platform: 'win32', timeoutMs: 500,
      execFile: (cmd, args, opts, cb) => { calls.push([cmd, args]); cb(err, stdout); },
    }).then((value) => resolve({ value, calls }));
  });
  const running = await run('Blender.exe 1234 Console 1 100 K\r\n');
  assert.deepStrictEqual(running.calls[0], ['tasklist', ['/NH']]);
  assert.strictEqual(running.value, true);
  assert.strictEqual((await run('Code.exe 1 Console 1 100 K\r\n')).value, false);
  // A bundled MCP helper is not the editor process.
  assert.strictEqual((await run('mcp-for-blender.exe 5678 Console 1 100 K\r\n')).value, false);
  assert.strictEqual((await run('', new Error('tasklist failed'))).value, null);
});

test('project mcp servers are listed for claude-sonnet and claude-haiku only, with key status', async () => {
  const base = { cwd: '/p', cortexMcp: CORTEX, findBlender: () => BLENDER, findUnreal: () => UNREAL, probeUnreal: async () => true, probeBlender: async () => true, cacheMs: 0,
    listMcp: () => ['fetch', 'github', 'jira'],
    mcpStatus: () => [{ name: 'github', vars: { GITHUB_TOKEN: false }, stale: false }, { name: 'jira', vars: { JIRA_TOKEN: true }, stale: true }] };
  for (const w of ['claude-sonnet', 'claude-haiku']) {
    const c = await connectorCapabilities(w, base);
    const rows = c.connectors.filter((x) => x.power && x.power.startsWith('mcp:'));
    assert.deepStrictEqual(rows.map((x) => [x.name, x.power, x.status]), [
      ['fetch', 'mcp:fetch', 'configured'], ['github', 'mcp:github', 'missing key'], ['jira', 'mcp:jira', 'configuration failure'],
    ], w);
    assert.match(rows[2].reason, /re-add it in Plugins/);
  }
  for (const w of ['copilot', 'freebuff', 'codex']) {
    const c = await connectorCapabilities(w, base);
    assert.ok(!c.connectors.some((x) => x.power && x.power.startsWith('mcp:')), w);
  }
});

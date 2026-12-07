'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readFreebuffConnectors } = require('../job-adapters');

const write = (obj) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-conn-')), 'mcp.json');
  fs.writeFileSync(f, JSON.stringify(obj));
  return f;
};

test('reads enabled connector names and allowed tool names only', () => {
  const f = write({ servers: {
    h1: { configKey: 'unreal-mcp', enabled: true, allowedTools: ['get_addon_status'], approvedManifest: [{ description: 'TOPSECRET description' }], credentialBindings: { TOKEN: 'TOPSECRET' } },
    h2: { configKey: 'capture_image', enabled: false, allowedTools: ['capture_image'] },
  } });
  const out = readFreebuffConnectors({ file: f });
  assert.deepStrictEqual(out, [{ name: 'unreal-mcp', tools: ['get_addon_status'] }]);
  assert.ok(!JSON.stringify(out).includes('TOPSECRET'));
});

test('missing or broken config never throws', () => {
  assert.deepStrictEqual(readFreebuffConnectors({ file: path.join(os.tmpdir(), 'nope-freebuff.json') }), []);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-conn-'));
  const bad = path.join(d, 'mcp.json');
  fs.writeFileSync(bad, '{nope');
  assert.deepStrictEqual(readFreebuffConnectors({ file: bad }), []);
});

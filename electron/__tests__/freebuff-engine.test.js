'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareFreebuffEngine } = require('../freebuff-engine');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fb-engine-'));
const settings = (dir, value = { freebuffModel: 'mimo/mimo-v2.5', theme: 'DEFAULT' }) => {
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
};

test('adds the Cortex HTTP server with an env placeholder, and restores both files', () => {
  const dir = tmp();
  const settingsFile = settings(dir);
  const cleanup = prepareFreebuffEngine({
    projectPath: dir,
    mcp: { url: 'http://127.0.0.1:4567/mcp', token: 'SECRET-TOKEN' },
    settingsFile,
  });

  const mcpFile = path.join(dir, '.agents', 'mcp.json');
  const config = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  assert.deepStrictEqual(config.mcpServers.cortex, {
    type: 'http',
    url: 'http://127.0.0.1:4567/mcp',
    headers: { Authorization: 'Bearer $CORTEX_MCP_TOKEN' },
  });
  assert.ok(!JSON.stringify(config).includes('SECRET-TOKEN'));
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).freebuffModel, 'deepseek/deepseek-v4-flash');

  cleanup();
  assert.strictEqual(fs.existsSync(mcpFile), false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), { freebuffModel: 'mimo/mimo-v2.5', theme: 'DEFAULT' });
});

test('preserves other MCP servers and restores the exact original bytes', () => {
  const dir = tmp();
  const agents = path.join(dir, '.agents');
  fs.mkdirSync(agents);
  const mcpFile = path.join(agents, 'mcp.json');
  const original = '{\n  "mcpServers": { "other": { "command": "other.exe" } },\n  "keep": true\n}\n';
  fs.writeFileSync(mcpFile, original);
  const settingsFile = settings(dir, { freebuffModel: 'z-ai/glm-5.3-flash' });

  const cleanup = prepareFreebuffEngine({ projectPath: dir, mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' }, settingsFile });
  const config = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  assert.strictEqual(config.mcpServers.other.command, 'other.exe');
  assert.strictEqual(config.mcpServers.cortex.type, 'http');
  assert.strictEqual(config.keep, true);

  cleanup();
  assert.strictEqual(fs.readFileSync(mcpFile, 'utf8'), original);
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).freebuffModel, 'z-ai/glm-5.3-flash');
});

test('refuses an invalid project mcp.json without touching it', () => {
  const dir = tmp();
  const agents = path.join(dir, '.agents');
  fs.mkdirSync(agents);
  const mcpFile = path.join(agents, 'mcp.json');
  fs.writeFileSync(mcpFile, '{ not json');
  const settingsFile = settings(dir, { freebuffModel: 'mimo/mimo-v2.5' });

  assert.throws(() => prepareFreebuffEngine({ projectPath: dir, mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' }, settingsFile }), /not valid JSON/);
  assert.strictEqual(fs.readFileSync(mcpFile, 'utf8'), '{ not json');
  assert.strictEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).freebuffModel, 'mimo/mimo-v2.5');
});

test('requires the Cortex MCP server and writes nothing without it', () => {
  const dir = tmp();
  assert.throws(() => prepareFreebuffEngine({ projectPath: dir }), /Cortex MCP/);
  assert.strictEqual(fs.existsSync(path.join(dir, '.agents')), false);
});

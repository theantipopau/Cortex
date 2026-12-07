'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { holdFreebuffModel } = require('./freebuff-settings');

const MODEL = 'DeepSeek V4.1 Flash';
const AGENTS = '.agents';
const MCP = 'mcp.json';

const read = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
};

function restore(file, before) {
  if (before === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, before, { mode: 0o600 });
}

/**
 * Freebuff reads .agents/mcp.json once at startup. Add Cortex there for this
 * session, using an env placeholder for the bearer token so the token never
 * touches the project. Returns a cleanup that restores both files.
 */
function prepareFreebuffEngine({ projectPath, mcp, model = MODEL, settingsFile } = {}) {
  if (!projectPath) throw new Error('no project loaded');
  if (!mcp || typeof mcp.url !== 'string' || !mcp.url || typeof mcp.token !== 'string' || !mcp.token) {
    throw new Error('Freebuff Cortex needs the Cortex MCP server');
  }

  const dir = path.join(projectPath, AGENTS);
  const file = path.join(dir, MCP);
  const before = read(file);
  const dirExisted = fs.existsSync(dir);
  let json = {};
  if (before !== null) {
    try { json = JSON.parse(before); } catch { throw new Error('Freebuff .agents/mcp.json is not valid JSON; not changing it'); }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Freebuff .agents/mcp.json is not a JSON object; not changing it');
    if (json.mcpServers != null && (typeof json.mcpServers !== 'object' || Array.isArray(json.mcpServers))) {
      throw new Error('Freebuff .agents/mcp.json mcpServers is not an object; not changing it');
    }
  }

  const servers = json.mcpServers || {};
  const config = {
    ...json,
    mcpServers: {
      ...servers,
      cortex: {
        type: 'http',
        url: mcp.url,
        headers: { Authorization: 'Bearer $CORTEX_MCP_TOKEN' },
      },
    },
  };

  let modelCleanup = null;
  let wrote = false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    wrote = true;
    modelCleanup = holdFreebuffModel(model, { file: settingsFile });
  } catch (e) {
    if (wrote) { try { restore(file, before); } catch { /* best effort */ } }
    if (!dirExisted) { try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* best effort */ } }
    throw e;
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    try { restore(file, before); } catch { /* best effort */ }
    if (!dirExisted) { try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* best effort */ } }
    try { if (modelCleanup) modelCleanup(); } catch { /* best effort */ }
  };
}

module.exports = { MODEL, prepareFreebuffEngine };

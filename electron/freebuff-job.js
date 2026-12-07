'use strict';
const fsDefault = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findBlenderMcp, findUnrealMcp } = require('./powers');

const CORTEX_TOKEN = '$CORTEX_MCP_TOKEN';

const unavailable = (connector) => new Error(`connector unavailable: ${connector}`);

/**
 * The exact MCP servers a delegated Freebuff job is allowed to see. Cortex is
 * always present; editor servers exist only for the powers on this job.
 */
function resolveFreebuffServers({ powers = [], cwd, cortexMcp, findBlender = findBlenderMcp, findUnreal = findUnrealMcp }) {
  if (!cortexMcp || typeof cortexMcp.url !== 'string' || !cortexMcp.url || typeof cortexMcp.token !== 'string' || !cortexMcp.token) {
    throw unavailable('cortex');
  }
  const servers = {
    cortex: { type: 'http', url: cortexMcp.url, headers: { Authorization: `Bearer ${CORTEX_TOKEN}` } },
  };
  if (powers.includes('blender')) {
    const def = findBlender();
    if (!def) throw unavailable('blender');
    servers.blender = def;
  }
  if (powers.includes('unreal')) {
    const found = findUnreal(cwd);
    if (!found || !found.key || !found.def) throw unavailable('unreal');
    servers[found.key] = found.def;
  }
  return servers;
}

/**
 * Create a throw-away HOME containing only this job's .agents/mcp.json. The
 * Freebuff CLI reads home-level agents; a per-job shim points USERPROFILE here
 * while FREEBUFF_CONFIG_DIR keeps auth and chat history in the real config.
 */
function createFreebuffJobConfig({
  powers = [], cwd, cortexMcp, findBlender = findBlenderMcp, findUnreal = findUnrealMcp,
  fs = fsDefault, tmpdir = os.tmpdir(), homeDir = os.homedir(), configDir = null,
} = {}) {
  const servers = resolveFreebuffServers({ powers, cwd, cortexMcp, findBlender, findUnreal });
  const home = fs.mkdtempSync(path.join(tmpdir, 'cortex-freebuff-job-'));
  const agents = path.join(home, '.agents');
  const configPath = path.join(agents, 'mcp.json');
  const cleanup = (() => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
    };
  })();
  try {
    fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, { mode: 0o600 });
    const written = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!written || !written.mcpServers || !written.mcpServers.cortex) throw unavailable('cortex');
    if (powers.includes('blender') && !written.mcpServers.blender) throw unavailable('blender');
    if (powers.includes('unreal') && !Object.keys(written.mcpServers).some((k) => /unreal/i.test(k))) throw unavailable('unreal');
    const configured = configDir || process.env.FREEBUFF_CONFIG_DIR || path.join(homeDir, '.config', 'manicode');
    return {
      home,
      configPath,
      servers,
      configDir: path.resolve(configured),
      cleanup,
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/**
 * Removes Cortex's own Freebuff job homes and trust shims left in the temp folder. A home whose CLI was
 * still running when the job ended could not be deleted then (Windows keeps the binary locked).
 * Only names Cortex creates, only older than maxAgeMs, so a running job's home is never touched.
 */
async function pruneFreebuffTemp({ fs = fsDefault, tmpdir = os.tmpdir(), now = Date.now, maxAgeMs = 6 * 3600000 } = {}) {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(tmpdir); } catch { return 0; }
  for (const name of names) {
    if (!/^cortex-freebuff-job-[A-Za-z0-9]{6}$/.test(name) && !/^cortex-freebuff-trust-\d+-[0-9a-f]{8}\.cmd$/.test(name)) continue;
    const full = path.join(tmpdir, name);
    try {
      if (now() - fs.statSync(full).mtimeMs < maxAgeMs) continue;
      await fs.promises.rm(full, { recursive: true, force: true });
      removed++;
    } catch { /* locked or gone: next start */ }
  }
  return removed;
}

module.exports = { createFreebuffJobConfig, resolveFreebuffServers, pruneFreebuffTemp, unavailable, CORTEX_TOKEN };

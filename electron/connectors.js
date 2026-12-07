'use strict';
const childProcess = require('node:child_process');
const net = require('node:net');
const { workerPowers, findBlenderRegistration, findUnrealRegistration, listProjectMcp, MCP_POWER_WORKERS } = require('./powers');

const CACHE_MS = 5000;
const PROBE_MS = 350;
const cache = new Map();

const connector = (name, power, status, reason, registration = null, sourceWarning = null) =>
  ({ name, power, status, ...(reason ? { reason } : {}), ...(registration ? { registration } : {}), ...(sourceWarning ? { sourceWarning } : {}) });

function normalizeRegistration(value, kind) {
  if (!value) return { state: 'missing', reason: kind === 'unreal' ? 'No loopback Unreal MCP server in .mcp.json' : 'No Blender MCP server in the Claude config' };
  if (typeof value === 'object' && typeof value.state === 'string') return value;
  if (kind === 'unreal' && value.def) return { state: 'configured', ...value };
  return { state: 'configured', def: value };
}

function configuredStatus(reg, connected, reason) {
  if (reg.state === 'missing') return 'not configured';
  if (reg.state === 'invalid' || reg.state === 'ambiguous') return 'configuration failure';
  if (connected === true) return 'ready';
  if (connected === false) return 'editor offline';
  return 'unknown';
}

/** TCP reachability for the loopback Unreal MCP server. */
function probeTcp(url, { timeoutMs = PROBE_MS, createConnection = net.createConnection } = {}) {
  let target;
  try { target = new URL(url); } catch { return Promise.resolve(null); }
  if (!/^https?:$/.test(target.protocol) || !target.hostname || !target.port) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; try { socket.destroy(); } catch { /* closed */ } resolve(v); };
    let socket;
    try { socket = createConnection({ host: target.hostname, port: Number(target.port) }); } catch { return resolve(null); }
    socket.setTimeout?.(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(null));
    socket.once('error', (e) => done(e && (e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') ? false : null));
  });
}

/** Is the local editor process running? Unknown when the process query is unavailable. */
function probeProcess(names, { platform = process.platform, execFile = childProcess.execFile, timeoutMs = 1000 } = {}) {
  const list = [...new Set(names.map((n) => String(n).toLowerCase()))];
  if (!list.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), timeoutMs);
    if (timer && timer.unref) timer.unref();
    if (platform === 'win32') {
      try {
        // One unfiltered listing avoids AND-ed /FI filters (which can never
        // match two image names) and keeps the process check predictable.
        execFile('tasklist', ['/NH'], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
          clearTimeout(timer);
          if (err) return finish(null);
          // Compare image names, not the whole listing: Blender ships an
          // MCP helper called mcp-for-blender.exe, which is not the editor.
          const images = String(stdout || '').toLowerCase().split(/\r?\n/)
            .map((line) => line.trim().split(/\s+/)[0])
            .filter(Boolean);
          finish(images.some((name) => list.includes(name)));
        });
      } catch { clearTimeout(timer); finish(null); }
      return;
    }
    try {
      execFile('pgrep', ['-x', list.join('|')], { timeout: timeoutMs }, (err, stdout) => {
        clearTimeout(timer);
        if (err) return finish(err.code === 1 ? false : null);
        finish(!!String(stdout || '').trim());
      });
    } catch { clearTimeout(timer); finish(null); }
  });
}

function powerLabel(power) {
  return power === 'unreal' ? 'Unreal' : power === 'blender' ? 'Blender' : power.charAt(0).toUpperCase() + power.slice(1);
}

/**
 * What this worker is capable of receiving, and whether each connector is
 * actually reachable right now. This is worker-scoped on purpose: a Freebuff
 * session receives only the connectors for the powers on its job, never the
 * connectors Cortex itself happens to have open.
 */
async function connectorCapabilities(worker, {
  cwd = null, cortexMcp = null,
  findBlender = findBlenderRegistration, findUnreal = findUnrealRegistration,
  probeUnreal = probeTcp, probeBlender = probeProcess,
  now = Date.now, cacheMs = CACHE_MS,
  listMcp = listProjectMcp, mcpStatus = () => [],
} = {}) {
  const powers = workerPowers(worker);
  const supportsUnreal = powers.includes('unreal');
  const supportsBlender = powers.includes('blender');
  const projectMcp = MCP_POWER_WORKERS.includes(worker) ? safeFind(listMcp, cwd) || [] : [];
  const key = `${worker}|${cwd || ''}|${cortexMcp && cortexMcp.url ? cortexMcp.url : ''}|mcp${projectMcp.join(',')}`;
  const at = now();
  const hit = cache.get(key);
  if (hit && at - hit.at < cacheMs) return { ...hit.value, connectors: hit.value.connectors.map((c) => ({ ...c })) };

  let unreal = { state: 'missing', reason: 'This worker does not support Unreal' };
  let blender = { state: 'missing', reason: 'This worker does not support Blender' };
  if (supportsUnreal) unreal = normalizeRegistration(safeFind(findUnreal, cwd), 'unreal');
  if (supportsBlender) blender = normalizeRegistration(safeFind(findBlender), 'blender');

  const unrealDef = unreal.state === 'configured' ? unreal.def : null;
  const canProbeBlender = blender.state === 'configured';

  const [unrealConnected, blenderRunning] = await Promise.all([
    unrealDef && unrealDef.url ? probeUnreal(unrealDef.url) : Promise.resolve(null),
    canProbeBlender ? probeBlender(['blender.exe', 'blender']) : Promise.resolve(null),
  ]);

  const connectors = [];
  if (supportsUnreal) {
    const status = configuredStatus(unreal, unrealConnected);
    const reason = unreal.state === 'missing' || unreal.state === 'invalid' || unreal.state === 'ambiguous'
      ? unreal.reason
      : !unrealDef
        ? 'Registered in the project; open a project with a loopback Unreal server to verify'
        : status === 'editor offline'
          ? 'UnrealEditor is not running or the loopback server is closed'
          : status === 'unknown'
            ? 'Editor reachability could not be verified'
            : undefined;
    connectors.push(connector('Unreal MCP', 'unreal', status, reason, unreal.state, unreal.warning || null));
  }
  if (supportsBlender) {
    const status = configuredStatus(blender, blenderRunning);
    const reason = blender.state === 'missing' || blender.state === 'invalid' || blender.state === 'ambiguous'
      ? blender.reason
      : status === 'editor offline'
        ? 'Blender is not running'
        : status === 'unknown'
          ? 'Blender process status could not be verified'
          : undefined;
    connectors.push(connector('Blender MCP', 'blender', status, reason, blender.state, blender.warning || null));
  }
  // Project .mcp.json servers a Claude worker can take as mcp:<name>. Not probed: a command
  // server would have to be started. Status only says whether its stored key is usable.
  if (projectMcp.length) {
    const st = safeFind(mcpStatus) || [];
    for (const name of projectMcp) {
      const s = st.find((x) => x && x.name === name);
      if (s && s.stale) connectors.push(connector(name, `mcp:${name}`, 'configuration failure', 'Changed since install; re-add it in Plugins'));
      else if (s && Object.values(s.vars || {}).some((v) => !v)) connectors.push(connector(name, `mcp:${name}`, 'missing key', 'Set its key in Plugins'));
      else connectors.push(connector(name, `mcp:${name}`, 'configured'));
    }
  }
  // Only Freebuff receives the Cortex job server; Claude's per-job config is
  // intentionally editor-only.
  if (worker === 'freebuff') {
    connectors.push(cortexMcp && cortexMcp.url && cortexMcp.token
      ? connector('Cortex job MCP', null, 'ready')
      : connector('Cortex job MCP', null, 'configuration failure', 'Cortex MCP server is not available'));
  }

  const value = {
    supportsUnreal,
    supportsBlender,
    unrealConnected: supportsUnreal ? (unrealConnected === true ? true : unrealConnected === false ? false : null) : null,
    blenderConnected: supportsBlender ? (blenderRunning === true ? true : blenderRunning === false ? false : null) : null,
    connectors,
  };
  if (cacheMs > 0) cache.set(key, { at, value });
  return value;
}

function safeFind(fn, ...args) {
  try { return fn(...args); } catch { return null; }
}

function resetConnectorCache() { cache.clear(); }

module.exports = {
  connectorCapabilities, resetConnectorCache, probeTcp, probeProcess, powerLabel,
  CONNECTOR_LABELS: { unreal: 'Unreal MCP', blender: 'Blender MCP', cortex: 'Cortex job MCP' },
};

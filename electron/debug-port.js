'use strict';

const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-address', 'inspect', 'inspect-brk'];

function parsePort(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

/**
 * Remote debugging is opt-in and loopback-only. Never leave an external
 * debugging switch enabled when the opt-in is absent or invalid.
 */
function configureDebugPort(app, env = process.env) {
  const port = parsePort(env.OVERLAY_DEBUG_PORT);
  for (const name of DEBUG_SWITCHES) {
    try { if (app.commandLine.hasSwitch(name)) app.commandLine.removeSwitch(name); } catch { /* older Electron */ }
  }
  if (!port) return null;
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', String(port));
  return port;
}

module.exports = { configureDebugPort, parsePort, DEBUG_SWITCHES };
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const BATCH = /\.(?:cmd|bat)$/i;
const isBatch = (command) => typeof command === 'string' && BATCH.test(command);

/** Windows CommandLineToArgvW-style quoting; every argument is quoted. */
function quoteArg(value) {
  const s = String(value == null ? '' : value);
  if (s === '') return '""';
  let out = '"';
  let slashes = 0;
  for (const ch of s) {
    if (ch === '\\') { slashes += 1; continue; }
    if (ch === '"') { out += `${'\\'.repeat(slashes * 2 + 1)}"`; slashes = 0; continue; }
    out += `${'\\'.repeat(slashes)}${ch}`;
    slashes = 0;
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

const commandLine = (command, args = []) => [quoteArg(command), ...args.map(quoteArg)].join(' ');

function findOnPath(name, env = process.env, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH || env.Path || '').split(sep).filter(Boolean)) {
    const full = path.join(dir, name);
    try { if (fs.statSync(full).isFile()) return full; } catch { /* keep looking */ }
  }
  return null;
}

/** A bare Windows command is resolved on PATH, preferring the real executable. */
function resolvePath(command, env = process.env, platform = process.platform) {
  if (platform !== 'win32' || !command || path.win32.isAbsolute(command) || /[\\/]/.test(command)) return command;
  for (const ext of ['.exe', '.com', '.cmd', '.bat']) {
    const found = findOnPath(command + ext, env, platform);
    if (found) return found;
  }
  return command;
}

/**
 * npm's .cmd shims launch "<node>" "<script>" %*. Parse that fixed shape so
 * the real node executable and JS file are used instead of cmd.exe.
 */
function npmShimTarget(command, { exists = fs.existsSync, env = process.env, nodePath = null } = {}) {
  let text;
  try { text = fs.readFileSync(command, 'utf8').slice(0, 16384); } catch { return null; }
  if (!/node_modules/i.test(text)) return null;
  const m = /"(?:%dp0%|%~dp0)[\\/]([^"\r\n]+?\.(?:js|cjs|mjs))"/i.exec(text);
  if (!m) return null;
  const script = path.win32.resolve(path.win32.dirname(command), m[1]);
  if (!exists(script)) return null;
  const node = nodePath || (() => {
    const sibling = path.join(path.dirname(command), 'node.exe');
    return exists(sibling) ? sibling : findOnPath('node.exe', env, 'win32');
  })();
  return node ? { command: node, args: [script] } : null;
}

/**
 * The one safe launch decision. A .cmd/.bat path never goes to spawn/execFile
 * directly: prefer an adjacent real executable, then an npm shim's node+script,
 * otherwise use cmd.exe with one quoted, fixed command line.
 */
function launchSpec(command, args = [], {
  platform = process.platform, exists = fs.existsSync, env = process.env, comspec = process.env.ComSpec || 'cmd.exe', nodePath = null,
} = {}) {
  const list = Array.from(args || [], String);
  const resolved = resolvePath(command, env, platform);
  if (platform !== 'win32' || !isBatch(resolved)) return { command: resolved, args: list, viaShell: false };
  const adjacent = resolved.replace(BATCH, '.exe');
  if (exists(adjacent)) return { command: adjacent, args: list, viaShell: false };
  const shim = npmShimTarget(resolved, { exists, env, nodePath });
  if (shim) return { command: shim.command, args: [...shim.args, ...list], viaShell: false };
  return {
    command: comspec,
    args: ['/d', '/s', '/c', commandLine(resolved, list)],
    viaShell: true,
    windowsVerbatimArguments: true,
  };
}

module.exports = { launchSpec, quoteArg, commandLine, npmShimTarget, resolvePath, isBatch };

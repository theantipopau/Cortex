'use strict';
const childProcess = require('node:child_process');

// An app opened from the macOS Dock or a Linux menu does not get the PATH a terminal has, so
// claude, codex and npm-installed CLIs look missing. Ask the user's login shell once at start.
// Windows apps inherit the full PATH already.
const MARK = '__CORTEX_PATH__';

function loginShellPath({ platform = process.platform, env = process.env, execFileSync = childProcess.execFileSync, timeoutMs = 5000 } = {}) {
  if (platform === 'win32') return null;
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  try {
    // -i and -l load the files that set PATH (.zshrc, .bash_profile, nvm). The markers skip anything they print.
    const out = String(execFileSync(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], env }));
    const m = out.match(new RegExp(`${MARK}(.*?)${MARK}`, 's'));
    return m && m[1].trim() ? m[1].trim() : null;
  } catch { return null; }
}

/** The login shell's PATH first, then anything only the app had, without repeats. Returns the PATH it set, or null. */
function fixPath(opts = {}) {
  const env = opts.env || process.env;
  const shellPath = loginShellPath({ ...opts, env });
  if (!shellPath) return null;
  const seen = new Set();
  env.PATH = [...shellPath.split(':'), ...String(env.PATH || '').split(':')].filter((d) => d && !seen.has(d) && seen.add(d)).join(':');
  return env.PATH;
}

module.exports = { fixPath, loginShellPath };

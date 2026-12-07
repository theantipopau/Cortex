'use strict';
const childProcess = require('node:child_process');
const fs = require('node:fs');

// 3.1.7: Settings > Phone says whether Tailscale is installed and serves the phone port, with the
// address to open. On 6 Dec the phone server ran but the PC had no Tailscale, and nothing said why the
// phone could not connect. Read-only: runs `tailscale serve status --json`, never changes a setting.
const WIN_EXE = 'C:\\Program Files\\Tailscale\\tailscale.exe';

/** The https address whose handler proxies to this port on loopback, or null. */
function servedUrl(config, port) {
  const web = config && typeof config.Web === 'object' && config.Web ? config.Web : {};
  const local = new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost):${Number(port)}/?$`);
  for (const [hostPort, site] of Object.entries(web)) {
    const handlers = site && typeof site.Handlers === 'object' && site.Handlers ? Object.values(site.Handlers) : [];
    if (handlers.some((h) => h && typeof h.Proxy === 'string' && local.test(h.Proxy))) return `https://${hostPort.replace(/:443$/, '')}`;
  }
  return null;
}

function tailscaleCheck({ port, execFile = childProcess.execFile, exists = fs.existsSync, platform = process.platform } = {}) {
  const run = (cmd) => new Promise((resolve) => {
    try {
      execFile(cmd, ['serve', 'status', '--json'], { timeout: 5000, windowsHide: true }, (err, stdout) => resolve({ err, out: String(stdout || '') }));
    } catch (err) { resolve({ err, out: '' }); }
  });
  return (async () => {
    let r = await run('tailscale');
    if (r.err && r.err.code === 'ENOENT' && platform === 'win32' && exists(WIN_EXE)) r = await run(WIN_EXE);
    if (r.err && r.err.code === 'ENOENT') return { installed: false, serving: false, url: null };
    if (r.err) return { installed: true, serving: false, url: null, error: 'Tailscale is installed but not running or not signed in' };
    let config = null;
    try { config = r.out.trim() ? JSON.parse(r.out) : null; } catch { config = null; }
    const url = servedUrl(config, port);
    return { installed: true, serving: !!url, url };
  })();
}

module.exports = { tailscaleCheck, servedUrl };

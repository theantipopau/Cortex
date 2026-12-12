'use strict';
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

// Freebuff balance (freebucks) from the same read-only call the Freebuff CLI makes: GET /api/v1/freebuff/session.
// It does not start a session. Alex approved reading the CLI's login token for this (2026-11-02).
// The token is read from Windows Credential Manager (the CLI stores it there), held only for the request,
// never logged, emitted or stored.
const URL_SESSION = 'https://www.codebuff.com/api/v1/freebuff/session';
const EVERY_MS = 15 * 60 * 1000;

const CRED_PS = `
$sig = @'
using System; using System.Runtime.InteropServices;
public static class CortexCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct CRED { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int BlobSize; public IntPtr Blob; public int Persist; public int AttrCount; public IntPtr Attrs; public string Alias; public string User; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredReadW(string t, int type, int flags, out IntPtr c);
  [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr c);
  public static string Read(string t) { IntPtr p; if (!CredReadW(t, 1, 0, out p)) return ""; try { var c = (CRED)Marshal.PtrToStructure(p, typeof(CRED)); var b = new byte[c.BlobSize]; Marshal.Copy(c.Blob, b, 0, c.BlobSize); return Convert.ToBase64String(b); } finally { CredFree(p); } }
}
'@
Add-Type -TypeDefinition $sig
[Console]::Out.Write([CortexCred]::Read($env:CORTEX_CRED_TARGET))`;

function readFreebuffToken({ execFile = childProcess.execFile, home = os.homedir(), platform = process.platform } = {}) {
  // The token sits in Windows Credential Manager; elsewhere the balance is simply not shown.
  if (platform !== 'win32') return Promise.resolve(null);
  const target = `freebuff-cli/${path.join(home, '.config', 'manicode', 'credentials.json')}`;
  const encoded = Buffer.from(CRED_PS, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 20000, windowsHide: true, env: { ...process.env, CORTEX_CRED_TARGET: target } }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const raw = Buffer.from(String(stdout).trim(), 'base64');
        const tok = (raw.includes(0) ? raw.toString('utf16le') : raw.toString('utf8')).trim();
        resolve(tok || null);
      });
  });
}

// session response -> usage window (shape matches parseFreebuffUsage so the gauge and quota code read it unchanged)
function toWindows(j, modelName = (id) => id) {
  const d = j && j.freebucks && j.freebucks.daily;
  if (!d || !Number.isFinite(d.limit) || !Number.isFinite(d.spent)) return null;
  const w = {
    label: 'Freebuff · daily freebucks', percentUsed: d.limit > 0 ? Math.min(100, (d.spent / d.limit) * 100) : null,
    used: d.spent, limit: d.limit, unit: 'FB', resetsAt: d.resetAt || null,
  };
  const wallet = j.freebucks.wallet && j.freebucks.wallet.balance;
  const notes = [Number.isFinite(wallet) && `wallet ${wallet} FB`];
  if (j.status === 'active' && j.model) { w.model = modelName(j.model); notes.push(w.model); }
  const note = notes.filter(Boolean).join(' · ');
  if (note) w.note = note;
  if (j.freebucks.prices && typeof j.freebucks.prices === 'object') w.prices = j.freebucks.prices; // freebucks per hour, by model id
  return [w];
}

function createFreebuffUsage({ emit, fetch = globalThis.fetch, readToken = readFreebuffToken, modelName, now = Date.now, timers = { setTimeout, clearTimeout }, source = 'freebuff-balance' }) {
  let timer = null; let stopped = false;
  async function runOnce() {
    const token = await readToken();
    if (!token) return null;
    let j;
    try {
      const r = await fetch(URL_SESSION, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
      if (!r.ok) return null;
      j = await r.json();
    } catch { return null; }
    const windows = toWindows(j, modelName);
    if (windows) {
      const at = now();
      emit('snapshot', { source, health: 'ok', at, data: { windows, capturedAt: new Date(at).toISOString() } });
    }
    return windows;
  }
  return {
    runOnce,
    start() {
      if (stopped) return;
      void runOnce(); // warm the cache before the window loads; replay sends it
      const tick = (ms) => { timer = timers.setTimeout(() => { if (!stopped) { void runOnce(); tick(EVERY_MS); } }, ms); };
      tick(EVERY_MS);
    },
    stop() { stopped = true; timers.clearTimeout(timer); },
  };
}

module.exports = { createFreebuffUsage, readFreebuffToken, toWindows };

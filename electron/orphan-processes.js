'use strict';
const childProcess = require('node:child_process');

const WORKER_EXE = /^(freebuff|claude|codex|agy)(\.exe)?$/i;

/** Report worker CLIs whose parent process is no longer in the process table. */
function findOrphans(processes = []) {
  const rows = (Array.isArray(processes) ? processes : []).filter((p) => p && Number.isInteger(p.pid));
  const alive = new Set(rows.map((p) => p.pid));
  return rows
    .filter((p) => WORKER_EXE.test(String(p.name || '').replace(/^.*[\\/]/, '')))
    .filter((p) => Number.isInteger(p.parentPid) && p.parentPid > 0 && !alive.has(p.parentPid))
    .map((p) => ({
      pid: p.pid,
      parentPid: p.parentPid,
      name: String(p.name || ''),
      command: typeof p.command === 'string' ? p.command.slice(0, 500) : '',
    }));
}

function listWindowsProcesses(execFileSync = childProcess.execFileSync) {
  const script = [
    '$ErrorActionPreference="SilentlyContinue"',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress',
  ].join('; ');
  const raw = String(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024,
  }) || '').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((p) => ({
    pid: Number(p.ProcessId),
    parentPid: Number(p.ParentProcessId),
    name: String(p.Name || ''),
    command: String(p.CommandLine || ''),
  })).filter((p) => Number.isInteger(p.pid));
}

function scanOrphans({
  platform = process.platform, execFileSync = childProcess.execFileSync, listProcesses = null,
} = {}) {
  if (platform !== 'win32') return [];
  try {
    const processes = listProcesses ? listProcesses() : listWindowsProcesses(execFileSync);
    return findOrphans(processes);
  } catch {
    return [];
  }
}

module.exports = { findOrphans, listWindowsProcesses, scanOrphans, WORKER_EXE };

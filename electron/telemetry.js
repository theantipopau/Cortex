'use strict';

/**
 * Real Cortex/system telemetry for the desktop shell.
 *
 * The collector samples once every five seconds, never overlaps samples, and
 * sends one compact snapshot to the renderer. The only persistent state is the
 * in-memory ring buffer used by Resource Flow and Wall Display sparklines.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const SAMPLE_INTERVAL_MS = 5000;
const HISTORY_INTERVAL_MS = 5000;
const HISTORY_MAX_SAMPLES = Math.ceil((30 * 60 * 1000) / HISTORY_INTERVAL_MS); // 360
const PROBE_TIMEOUT_MS = 1800;

const WINDOWS_PROBE = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | Select-Object ProcessId,ParentProcessId,WorkingSetSize)
$engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Select-Object Name,UtilizationPercentage)
$memory = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Select-Object Name,DedicatedUsage,SharedUsage)
$video = @(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,DriverDate,VideoProcessor)
$registry = @()
Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  if ($p.DriverDesc) {
    $registry += [pscustomobject]@{
      Name = $p.DriverDesc
      MemorySize = $p.'HardwareInformation.qwMemorySize'
      DriverVersion = $p.DriverVersion
      DriverDate = $p.DriverDate
    }
  }
}
[pscustomobject]@{ processes = $processes; engines = $engines; memory = $memory; video = $video; registry = $registry } | ConvertTo-Json -Compress -Depth 5
`;

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function metric(value, reason = null) {
  const n = finite(value);
  return { value: n, reason: n === null ? reason || 'Not available.' : null };
}

function bytes(value) {
  const n = finite(value);
  return n === null || n < 0 ? metric(null, 'Not available.') : metric(n);
}

function list(value) {
  if (Array.isArray(value)) return value;
  return value === null || value === undefined ? [] : [value];
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function timesOf(cpu) {
  return (cpu && (cpu.times || cpu)) || {};
}

function cpuTimes(cpus = os.cpus()) {
  return (Array.isArray(cpus) ? cpus : []).map((cpu) => {
    const t = timesOf(cpu);
    return {
      user: finite(t.user) || 0,
      nice: finite(t.nice) || 0,
      sys: finite(t.sys) || 0,
      idle: finite(t.idle) || 0,
      irq: finite(t.irq) || 0,
    };
  });
}

/** Busy percentage from two cumulative os.cpus() samples. */
function cpuBusyPercent(previous, current) {
  if (!Array.isArray(previous) || !Array.isArray(current) || !previous.length || previous.length !== current.length) return null;
  let busy = 0;
  let total = 0;
  for (let i = 0; i < previous.length; i++) {
    const p = timesOf(previous[i]);
    const c = timesOf(current[i]);
    const delta = (key) => Math.max(0, (finite(c[key]) || 0) - (finite(p[key]) || 0));
    const idle = delta('idle');
    const all = delta('user') + delta('nice') + delta('sys') + delta('irq') + idle;
    if (all <= 0) continue;
    busy += all - idle;
    total += all;
  }
  if (total <= 0) return null;
  return clamp((busy / total) * 100, 0, 100);
}

function memoryFromOs(totalBytes, freeBytes) {
  const total = finite(totalBytes);
  const free = finite(freeBytes);
  if (total === null || free === null || total <= 0) {
    return { usedBytes: null, totalBytes: total, reason: 'The operating system did not report physical memory.' };
  }
  return { usedBytes: clamp(total - free, 0, total), totalBytes: total, reason: null };
}

/** Disk bytes from Node's fs.statfs; bavail is free to the current user. */
function diskFromStatfs(stat, { drive = null } = {}) {
  const bsize = finite(stat && (stat.bsize ?? stat.frsize));
  const blocks = finite(stat && stat.blocks);
  const available = finite(stat && (stat.bavail ?? stat.bfree));
  const total = bsize !== null && blocks !== null ? bsize * blocks : null;
  const free = bsize !== null && available !== null ? bsize * available : null;
  if (total === null || free === null || total <= 0) {
    return { freeBytes: null, totalBytes: total, drive, reason: 'The filesystem did not report free and total space.' };
  }
  return { freeBytes: clamp(free, 0, total), totalBytes: total, drive, reason: null };
}

function processRow(row) {
  if (!row || typeof row !== 'object') return null;
  const pid = finite(Number(row.pid ?? row.ProcessId ?? row.pid));
  const ppid = finite(Number(row.ppid ?? row.ParentProcessId ?? row.ppid));
  let rss = finite(Number(row.rssBytes ?? row.WorkingSetSize ?? row.WorkingSet ?? row.rss));
  if (rss === null && finite(Number(row.rss)) !== null) rss = Number(row.rss) * 1024;
  if (pid === null || ppid === null || rss === null) return null;
  return { pid, ppid, rssBytes: Math.max(0, rss) };
}

/** Sum the working set and count descendants of the Cortex main process. */
function aggregateProcessTree(rows, rootPid) {
  const root = finite(Number(rootPid));
  if (root === null) return { treeRssBytes: null, childCount: null, reason: 'Cortex process id is unavailable.' };
  const byPid = new Map();
  const byParent = new Map();
  for (const raw of list(rows)) {
    const row = processRow(raw);
    if (!row || byPid.has(row.pid)) continue;
    byPid.set(row.pid, row);
    if (!byParent.has(row.ppid)) byParent.set(row.ppid, []);
    byParent.get(row.ppid).push(row);
  }
  const self = byPid.get(root);
  if (!self) return { treeRssBytes: null, childCount: null, reason: 'Cortex was not present in the process table.' };
  const seen = new Set([root]);
  const stack = [root];
  let childRss = 0;
  let childCount = 0;
  while (stack.length) {
    const parent = stack.pop();
    for (const child of byParent.get(parent) || []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      childCount += 1;
      childRss += child.rssBytes;
      stack.push(child.pid);
    }
  }
  return { treeRssBytes: self.rssBytes + childRss, childCount, reason: null };
}

function parseProcessTable(text, platform = process.platform) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (platform === 'win32') {
      const [pid, ppid, workingSet] = line.trim().split(',').map(Number);
      if (Number.isFinite(pid) && Number.isFinite(ppid) && Number.isFinite(workingSet)) out.push({ pid, ppid, WorkingSetSize: workingSet });
    } else {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
      if (match) out.push({ pid: Number(match[1]), ppid: Number(match[2]), rssBytes: Number(match[3]) * 1024 });
    }
  }
  return out;
}

function parseGpuInstance(name) {
  const text = String(name || '');
  const luid = text.match(/luid_0x([0-9A-Fa-f]+)_0x([0-9A-Fa-f]+)/);
  const phys = text.match(/phys_(\d+)/);
  const engine = text.match(/eng_(\d+)/);
  const type = text.match(/engtype_([^\s_]+(?: [^\s_]+)?)/);
  return {
    key: luid ? `luid_0x${luid[1].toLowerCase()}_0x${luid[2].toLowerCase()}${phys ? `_phys_${phys[1]}` : ''}` : null,
    engine: engine ? Number(engine[1]) : null,
    engtype: type ? type[1] : null,
  };
}

function dedupeBy(counters, valueOf) {
  const rows = new Map();
  for (const raw of list(counters)) {
    if (!raw || typeof raw !== 'object') continue;
    const name = typeof raw.Name === 'string' ? raw.Name : typeof raw.name === 'string' ? raw.name : '';
    if (!name) continue;
    const value = valueOf(raw);
    if (value === null || value === undefined) continue;
    rows.set(name, Math.max(rows.get(name) ?? 0, value));
  }
  return rows;
}

/** Sum distinct engine instances, never double-counting a repeated counter name. */
function aggregateGpuEngineCounters(counters, { adapterKey = null } = {}) {
  const rows = dedupeBy(counters, (row) => finite(Number(row.UtilizationPercentage ?? row.utilization)));
  const selected = new Map();
  for (const [name, value] of rows) {
    const parsed = parseGpuInstance(name);
    if (adapterKey && parsed.key !== adapterKey) continue;
    selected.set(name, value);
  }
  if (!selected.size) return { utilization: null, engineCount: 0, reason: 'Windows GPU Engine counters are unavailable.' };
  let total = 0;
  for (const value of selected.values()) total += value;
  return { utilization: clamp(total, 0, 100), engineCount: selected.size, reason: null };
}

/** Pick the adapter doing the work and return its dedicated/shared usage. */
function aggregateGpuMemory(counters, { adapterKey = null } = {}) {
  const dedicated = dedupeBy(counters, (row) => finite(Number(row.DedicatedUsage ?? row.dedicated)));
  const shared = dedupeBy(counters, (row) => finite(Number(row.SharedUsage ?? row.shared)));
  const names = new Set([...dedicated.keys(), ...shared.keys()]);
  const rows = [...names].map((name) => {
    const parsed = parseGpuInstance(name);
    return {
      name,
      key: parsed.key,
      dedicated: dedicated.get(name) ?? 0,
      shared: shared.get(name) ?? 0,
    };
  }).filter((row) => (adapterKey ? row.key === adapterKey : true));
  const winner = rows.sort((a, b) => b.dedicated - a.dedicated)[0];
  if (!winner) return { adapterKey: null, dedicatedUsed: null, sharedUsed: null, reason: 'Windows GPU Adapter Memory counters are unavailable.' };
  return {
    adapterKey: winner.key,
    dedicatedUsed: winner.dedicated,
    sharedUsed: winner.shared,
    reason: null,
  };
}

function sameAdapter(left, right) {
  if (!left || !right) return false;
  const clean = (s) => String(s).toLowerCase().replace(/\(tm\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const a = clean(left);
  const b = clean(right);
  return !!a && !!b && (a.includes(b) || b.includes(a) || a.split(' ').filter((x) => x.length > 2).some((x) => b.split(' ').includes(x)));
}

function chooseVideo(video, gpuName) {
  const rows = list(video).filter((v) => v && typeof v === 'object');
  if (!rows.length) return null;
  return rows.find((v) => sameAdapter(v.Name, gpuName))
    || rows.sort((a, b) => (Number(b.AdapterRAM) || 0) - (Number(a.AdapterRAM) || 0))[0];
}

function chooseRegistry(registry, videoName) {
  const rows = list(registry).filter((r) => r && typeof r === 'object');
  return rows.find((r) => sameAdapter(r.Name, videoName)) || null;
}

function parseWindowsProbe(text) {
  const data = JSON.parse(String(text || '{}').trim() || '{}');
  return {
    processes: list(data.processes),
    engines: list(data.engines),
    memory: list(data.memory),
    video: list(data.video),
    registry: list(data.registry),
  };
}

function gpuUnavailable(reason, identity = {}) {
  return {
    adapter: identity.adapter ?? null,
    vendor: identity.vendor ?? null,
    driver: identity.driver ?? null,
    hardwareAcceleration: identity.hardwareAcceleration ?? null,
    hardwareAccelerationReason: identity.hardwareAcceleration === null || identity.hardwareAcceleration === undefined ? identity.reason || 'Hardware acceleration status is unavailable.' : null,
    utilization: metric(null, reason),
    dedicatedUsed: bytes(null),
    dedicatedTotal: bytes(null),
    sharedUsed: bytes(null),
    health: 'unavailable',
    reason,
  };
}

function gpuFromWindowsProbe(probe, identity = {}) {
  const memory = aggregateGpuMemory(probe.memory);
  const engine = aggregateGpuEngineCounters(probe.engines, { adapterKey: memory.adapterKey });
  const video = chooseVideo(probe.video, identity.adapter);
  const registry = chooseRegistry(probe.registry, video?.Name || identity.adapter);
  const total = finite(Number(registry?.MemorySize))
    ?? (finite(Number(video?.AdapterRAM)) && Number(video.AdapterRAM) > 0 ? Number(video.AdapterRAM) : null);
  const reason = engine.reason || memory.reason || (!probe.memory.length ? 'Windows GPU Adapter Memory counters are unavailable.' : null);
  const health = engine.utilization !== null && memory.dedicatedUsed !== null ? 'live' : reason ? 'unavailable' : 'partial';
  return {
    adapter: identity.adapter || video?.Name || null,
    vendor: identity.vendor ?? null,
    driver: identity.driver || video?.DriverVersion || registry?.DriverVersion || null,
    hardwareAcceleration: identity.hardwareAcceleration ?? null,
    hardwareAccelerationReason: identity.hardwareAcceleration === null || identity.hardwareAcceleration === undefined ? identity.reason || 'Hardware acceleration status is unavailable.' : null,
    utilization: metric(engine.utilization, engine.reason),
    dedicatedUsed: metric(memory.dedicatedUsed, memory.reason),
    dedicatedTotal: metric(total, total === null ? 'Windows did not expose dedicated VRAM capacity.' : null),
    sharedUsed: metric(memory.sharedUsed, memory.reason),
    health,
    reason: reason || null,
  };
}

function createTelemetryHistory({ maxSamples = HISTORY_MAX_SAMPLES, intervalMs = HISTORY_INTERVAL_MS } = {}) {
  const samples = [];
  return {
    push(sample) {
      if (!sample || !Number.isFinite(sample.at)) return;
      samples.push({
        at: sample.at,
        cpu: finite(sample.cpu),
        ram: finite(sample.ram),
        gpu: finite(sample.gpu),
        vram: finite(sample.vram),
        diskFreePct: finite(sample.diskFreePct),
      });
      while (samples.length > maxSamples) samples.shift();
    },
    snapshot() {
      return {
        intervalMs,
        maxSamples,
        at: samples.map((s) => s.at),
        cpu: samples.map((s) => s.cpu),
        ram: samples.map((s) => s.ram),
        gpu: samples.map((s) => s.gpu),
        vram: samples.map((s) => s.vram),
        diskFreePct: samples.map((s) => s.diskFreePct),
      };
    },
    get size() { return samples.length; },
    clear() { samples.length = 0; },
  };
}

function execFileAsync(execFileFn, command, args, options) {
  return new Promise((resolve, reject) => {
    execFileFn(command, args, options, (error, stdout, stderr) => {
      if (error) {
        const reason = error.killed || error.signal ? 'probe timed out' : (String(stderr || '').trim().split(/\r?\n/).pop() || error.message || 'probe failed');
        const wrapped = new Error(reason);
        wrapped.cause = error;
        reject(wrapped);
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function withTimeout(promise, ms, reason) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(reason)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function readElectronGpuIdentity(app) {
  if (!app || typeof app.getGPUInfo !== 'function') {
    return Promise.resolve({ adapter: null, vendor: null, driver: null, hardwareAcceleration: null, reason: 'Electron GPU information is unavailable.' });
  }
  return withTimeout(app.getGPUInfo('basic'), 1200, 'Electron GPU information timed out.').then((info) => {
    const devices = list(info && info.gpuDevice).filter(Boolean);
    const active = devices.find((d) => d.active) || devices[0] || null;
    let hardwareAcceleration = null;
    let reason = null;
    try {
      const features = typeof app.getGPUFeatureStatus === 'function' ? app.getGPUFeatureStatus() : null;
      const compositing = features && features.gpu_compositing;
      if (typeof compositing === 'string') {
        hardwareAcceleration = compositing === 'enabled';
        reason = `gpu_compositing: ${compositing}`;
      }
    } catch { /* feature status is optional */ }
    const driver = active && (active.driverVersion || active.driverDate)
      ? [active.driverVersion, active.driverDate].filter(Boolean).join(' · ')
      : null;
    return {
      adapter: active && (active.deviceString || active.vendorString) ? String(active.deviceString || active.vendorString) : null,
      vendor: active && active.vendorString ? String(active.vendorString) : null,
      driver,
      hardwareAcceleration,
      reason: active ? reason : 'Electron did not report a GPU adapter.',
    };
  }).catch((error) => ({
    adapter: null, vendor: null, driver: null, hardwareAcceleration: null,
    reason: error && error.message ? String(error.message) : 'Electron GPU information is unavailable.',
  }));
}

function createTelemetryCollector({
  app,
  projectPath = () => null,
  send = () => {},
  platform = process.platform,
  osModule = os,
  fsModule = fs,
  processObj = process,
  execFileFn = execFile,
  sampleIntervalMs = SAMPLE_INTERVAL_MS,
  history = createTelemetryHistory(),
  now = () => Date.now(),
  getGpuIdentity = null,
  getAppMetrics = null,
  getProcessMemoryInfo = null,
  statfs = null,
} = {}) {
  let timer = null;
  let running = false;
  let stopped = false;
  let last = null;
  let previousCpu = cpuTimes(osModule.cpus());
  const gpuIdentity = getGpuIdentity
    ? Promise.resolve().then(getGpuIdentity)
    : readElectronGpuIdentity(app);

  const statfsFn = statfs || (fsModule && fsModule.promises && fsModule.promises.statfs ? fsModule.promises.statfs.bind(fsModule.promises) : null);

  async function probeWindows() {
    if (platform !== 'win32') return null;
    const stdout = await execFileAsync(
      execFileFn,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROBE],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    return parseWindowsProbe(stdout);
  }

  async function probeProcessTable() {
    if (platform === 'win32') return null;
    const stdout = await execFileAsync(
      execFileFn,
      'ps',
      ['-axo', 'pid=,ppid=,rss='],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
    );
    return parseProcessTable(stdout, platform);
  }

  async function collectSystem() {
    const currentCpu = cpuTimes(osModule.cpus());
    const cpu = cpuBusyPercent(previousCpu, currentCpu);
    previousCpu = currentCpu;
    const memory = memoryFromOs(osModule.totalmem(), osModule.freemem());
    let disk = { freeBytes: null, totalBytes: null, drive: null, reason: 'No project is loaded.' };
    const root = projectPath();
    if (root) {
      const drive = path.parse(root).root || root;
      if (!statfsFn) {
        disk = { freeBytes: null, totalBytes: null, drive, reason: 'Disk statistics are unavailable in this runtime.' };
      } else {
        try {
          disk = diskFromStatfs(await statfsFn(drive), { drive });
        } catch (error) {
          disk = { freeBytes: null, totalBytes: null, drive, reason: error && error.message ? String(error.message) : 'Disk statistics failed.' };
        }
      }
    }
    return {
      cpu: metric(cpu, cpu === null ? 'Waiting for the second CPU sample.' : null),
      memory,
      disk,
    };
  }

  async function collectElectronMetrics() {
    let metrics = [];
    let metricsReason = null;
    try {
      metrics = typeof getAppMetrics === 'function' ? getAppMetrics() : (app && typeof app.getAppMetrics === 'function' ? app.getAppMetrics() : []);
      if (!Array.isArray(metrics)) metrics = [];
    } catch (error) {
      metricsReason = error && error.message ? String(error.message) : 'Electron process metrics are unavailable.';
    }
    const renderers = metrics.filter((m) => /tab|renderer/i.test(String(m && m.type || '')));
    const rendererRam = renderers.reduce((sum, m) => sum + (Number(m && m.memory && m.memory.workingSetSize) || 0) * 1024, 0);
    const rendererCpu = renderers.reduce((sum, m) => sum + (Number(m && m.cpu && m.cpu.percentCPUUsage) || 0), 0);
    let mainCpu = null;
    let mainReason = null;
    try {
      const usage = processObj && typeof processObj.getCPUUsage === 'function' ? processObj.getCPUUsage() : null;
      mainCpu = finite(usage && usage.percentCPUUsage);
    } catch (error) {
      mainReason = error && error.message ? String(error.message) : 'Process CPU is unavailable.';
    }
    let mainRss = null;
    try {
      const info = typeof getProcessMemoryInfo === 'function'
        ? await getProcessMemoryInfo()
        : (processObj && typeof processObj.getProcessMemoryInfo === 'function' ? await processObj.getProcessMemoryInfo() : null);
      mainRss = finite(info && info.residentSet) === null ? null : Number(info.residentSet) * 1024;
    } catch { /* the process table fallback below can still provide RAM */ }
    const otherRss = metrics.reduce((sum, m) => sum + (Number(m && m.memory && m.memory.workingSetSize) || 0) * 1024, 0);
    return {
      mainCpu: metric(mainCpu, mainReason || (mainCpu === null ? 'Process CPU is unavailable.' : null)),
      rendererCpu: metric(rendererCpu, renderers.length ? null : 'No renderer process is visible in Electron metrics.'),
      rendererRam: metric(rendererRam, renderers.length ? null : 'No renderer process is visible in Electron metrics.'),
      mainRss,
      fallbackTreeRam: mainRss === null && !otherRss ? null : (mainRss || 0) + otherRss,
      fallbackChildCount: metrics.filter((m) => Number(m && m.pid) !== Number(processObj && processObj.pid)).length,
      metricsReason,
    };
  }

  async function collectGpu(probe, probeReason = null) {
    let identity;
    try {
      identity = await gpuIdentity;
    } catch (error) {
      identity = { adapter: null, vendor: null, driver: null, hardwareAcceleration: null, reason: error && error.message ? String(error.message) : 'GPU identity is unavailable.' };
    }
    if (platform !== 'win32') return gpuUnavailable('Live GPU counters are only available on Windows.', identity);
    if (!probe) return gpuUnavailable(probeReason || 'Windows GPU counters could not be read.', identity);
    return gpuFromWindowsProbe(probe, identity);
  }

  async function collectProcessTree(probe) {
    try {
      const rows = platform === 'win32' ? (probe && probe.processes) : await probeProcessTable();
      return aggregateProcessTree(rows, processObj && processObj.pid);
    } catch (error) {
      return { treeRssBytes: null, childCount: null, reason: error && error.message ? String(error.message) : 'Process table is unavailable.' };
    }
  }

  async function sampleNow() {
    if (running) return last;
    running = true;
    const at = now();
    try {
      const system = await collectSystem();
      const electron = await collectElectronMetrics();
      let probe = null;
      let probeReason = null;
      if (platform === 'win32') {
        try { probe = await probeWindows(); } catch (error) { probeReason = error && error.message ? String(error.message) : 'Windows probe failed.'; }
      }
      const tree = await collectProcessTree(probe);
      const gpu = await collectGpu(probe, probeReason);
      const treeRam = tree.treeRssBytes;
      const childCount = tree.childCount;
      const processTreeReason = tree.reason || (probeReason && platform === 'win32' ? probeReason : null);
      const snapshot = {
        at,
        intervalMs: sampleIntervalMs,
        system,
        cortex: {
          mainCpu: electron.mainCpu,
          rendererCpu: electron.rendererCpu,
          treeRam: bytes(treeRam === null ? electron.fallbackTreeRam : treeRam),
          rendererRam: electron.rendererRam,
          childProcesses: metric(childCount === null ? electron.fallbackChildCount : childCount, childCount === null ? processTreeReason || electron.metricsReason || 'Process table is unavailable.' : null),
          uptimeSec: metric(typeof processObj.uptime === 'function' ? processObj.uptime() : null, 'Process uptime is unavailable.'),
        },
        gpu,
        history: null,
      };
      if (treeRam === null && electron.fallbackTreeRam !== null) snapshot.cortex.treeRam.reason = processTreeReason || 'Process table unavailable; Electron processes only.';
      const ramPct = system.memory.usedBytes !== null && system.memory.totalBytes
        ? (system.memory.usedBytes / system.memory.totalBytes) * 100
        : null;
      const vramPct = gpu.dedicatedUsed.value !== null && gpu.dedicatedTotal.value
        ? (gpu.dedicatedUsed.value / gpu.dedicatedTotal.value) * 100
        : null;
      const diskPct = system.disk.freeBytes !== null && system.disk.totalBytes
        ? (system.disk.freeBytes / system.disk.totalBytes) * 100
        : null;
      history.push({
        at,
        cpu: system.cpu.value,
        ram: ramPct,
        gpu: gpu.utilization.value,
        vram: vramPct,
        diskFreePct: diskPct,
      });
      snapshot.history = history.snapshot();
      last = snapshot;
      send('telemetry:update', snapshot);
      return snapshot;
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer || stopped) return;
    const tick = async () => {
      timer = null;
      try { await sampleNow(); } catch { /* a failed sample must not stop later samples */ }
      if (!stopped) timer = setTimeout(tick, sampleIntervalMs);
    };
    timer = setTimeout(tick, 0);
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return {
    start,
    stop,
    sampleNow,
    snapshot: () => last,
    sendCurrent: () => { if (last) send('telemetry:update', last); },
    history,
  };
}

module.exports = {
  SAMPLE_INTERVAL_MS,
  HISTORY_INTERVAL_MS,
  HISTORY_MAX_SAMPLES,
  PROBE_TIMEOUT_MS,
  WINDOWS_PROBE,
  cpuTimes,
  cpuBusyPercent,
  memoryFromOs,
  diskFromStatfs,
  parseProcessTable,
  aggregateProcessTree,
  parseGpuInstance,
  aggregateGpuEngineCounters,
  aggregateGpuMemory,
  parseWindowsProbe,
  gpuFromWindowsProbe,
  gpuUnavailable,
  createTelemetryHistory,
  readElectronGpuIdentity,
  createTelemetryCollector,
};

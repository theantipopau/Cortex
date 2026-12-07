'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  cpuBusyPercent,
  memoryFromOs,
  diskFromStatfs,
  aggregateProcessTree,
  parseGpuInstance,
  aggregateGpuEngineCounters,
  aggregateGpuMemory,
  gpuFromWindowsProbe,
  gpuUnavailable,
  createTelemetryHistory,
  HISTORY_MAX_SAMPLES,
  parseWindowsProbe,
  createTelemetryCollector,
} = require('../telemetry');

const cpus = (user, sys, idle) => [{ times: { user, nice: 0, sys, idle, irq: 0 } }];

test('CPU delta ignores the idle share and returns a bounded busy percentage', () => {
  assert.strictEqual(cpuBusyPercent(cpus(100, 50, 1000), cpus(120, 60, 1020)), 60);
  assert.strictEqual(cpuBusyPercent(cpus(100, 50, 1000), cpus(100, 50, 1000)), null);
  assert.strictEqual(cpuBusyPercent(cpus(0, 0, 0), cpus(0, 1, 0)), 100);
  assert.strictEqual(cpuBusyPercent([], cpus(0, 0, 0)), null);
});

test('RAM is used physical memory, never a fabricated total', () => {
  assert.deepStrictEqual(memoryFromOs(32_000_000_000, 8_000_000_000), {
    usedBytes: 24_000_000_000, totalBytes: 32_000_000_000, reason: null,
  });
  assert.strictEqual(memoryFromOs(0, 0).usedBytes, null);
});

test('disk calculation uses bavail and the filesystem block size', () => {
  const disk = diskFromStatfs({ bsize: 4096, blocks: 1000, bavail: 250 }, { drive: 'F:\\' });
  assert.strictEqual(disk.totalBytes, 4_096_000);
  assert.strictEqual(disk.freeBytes, 1_024_000);
  assert.strictEqual(disk.drive, 'F:\\');
  assert.strictEqual(disk.reason, null);
  assert.strictEqual(diskFromStatfs({ bsize: 0, blocks: 0, bavail: 0 }).freeBytes, null);
});

test('process-tree RAM and child count include every descendant exactly once', () => {
  const rows = [
    { pid: 10, ppid: 1, WorkingSetSize: 100 },
    { pid: 11, ppid: 10, WorkingSetSize: 20 },
    { pid: 12, ppid: 11, WorkingSetSize: 30 },
    { pid: 13, ppid: 12, WorkingSetSize: 40 },
    { pid: 14, ppid: 13, WorkingSetSize: 50 },
  ];
  assert.deepStrictEqual(aggregateProcessTree(rows, 10), { treeRssBytes: 240, childCount: 4, reason: null });
  assert.strictEqual(aggregateProcessTree(rows, 99).treeRssBytes, null);
});

test('duplicate GPU engine counters are deduped before summing, and capped at 100', () => {
  const counters = [
    { Name: 'pid_1_luid_0x00000000_0x00010A22_phys_0_eng_0_engtype_3D', UtilizationPercentage: 30 },
    { Name: 'pid_1_luid_0x00000000_0x00010A22_phys_0_eng_0_engtype_3D', UtilizationPercentage: 30 },
    { Name: 'pid_2_luid_0x00000000_0x00010A22_phys_0_eng_1_engtype_Copy', UtilizationPercentage: 20 },
    { Name: 'pid_3_luid_0x00000000_0x00012AFE_phys_0_eng_0_engtype_3D', UtilizationPercentage: 90 },
  ];
  assert.deepStrictEqual(aggregateGpuEngineCounters(counters, { adapterKey: 'luid_0x00000000_0x00010a22_phys_0' }), {
    utilization: 50, engineCount: 2, reason: null,
  });
  assert.strictEqual(aggregateGpuEngineCounters(counters).utilization, 100);
  assert.strictEqual(aggregateGpuEngineCounters([]).utilization, null);
});

test('GPU memory picks the busiest adapter and keeps its dedicated/shared values separate', () => {
  const rows = [
    { Name: 'luid_0x00000000_0x00012AFE_phys_0', DedicatedUsage: 100, SharedUsage: 50 },
    { Name: 'luid_0x00000000_0x00010A22_phys_0', DedicatedUsage: 900, SharedUsage: 70 },
    { Name: 'luid_0x00000000_0x00010A22_phys_0', DedicatedUsage: 900, SharedUsage: 70 },
  ];
  assert.deepStrictEqual(aggregateGpuMemory(rows), {
    adapterKey: 'luid_0x00000000_0x00010a22_phys_0',
    dedicatedUsed: 900,
    sharedUsed: 70,
    reason: null,
  });
});

test('Windows probe parsing accepts one row or an array and builds live GPU readings', () => {
  const probe = parseWindowsProbe(JSON.stringify({
    processes: [{ ProcessId: 1, ParentProcessId: 0, WorkingSetSize: 10 }],
    engines: [{ Name: 'pid_1_luid_0x00000000_0x00010A22_phys_0_eng_0_engtype_3D', UtilizationPercentage: 35 }],
    memory: [{ Name: 'luid_0x00000000_0x00010A22_phys_0', DedicatedUsage: 500, SharedUsage: 20 }],
    video: [{ Name: 'AMD Radeon RX 9070 XT', AdapterRAM: 4293918720, DriverVersion: '32.0.32015.7029' }],
    registry: [{ Name: 'AMD Radeon RX 9070 XT', MemorySize: 17163091968 }],
  }));
  assert.strictEqual(probe.processes.length, 1);
  const gpu = gpuFromWindowsProbe(probe, { adapter: 'AMD Radeon RX 9070 XT', vendor: 'AMD', driver: '32.0.32015.7029', hardwareAcceleration: true });
  assert.strictEqual(gpu.health, 'live');
  assert.strictEqual(gpu.utilization.value, 35);
  assert.strictEqual(gpu.dedicatedUsed.value, 500);
  assert.strictEqual(gpu.dedicatedTotal.value, 17163091968);
  assert.strictEqual(gpu.sharedUsed.value, 20);
  assert.strictEqual(gpu.adapter, 'AMD Radeon RX 9070 XT');
});

test('GPU fallback reports Unavailable with a reason and never invents zeros', () => {
  const gpu = gpuUnavailable('Windows counters are missing.', { adapter: 'AMD Radeon RX 9070 XT' });
  assert.strictEqual(gpu.health, 'unavailable');
  assert.strictEqual(gpu.utilization.value, null);
  assert.strictEqual(gpu.utilization.reason, 'Windows counters are missing.');
  assert.strictEqual(gpu.dedicatedUsed.value, null);
  assert.strictEqual(gpu.adapter, 'AMD Radeon RX 9070 XT');
});

test('session telemetry history is capped at 30 minutes of five-second samples', () => {
  assert.strictEqual(HISTORY_MAX_SAMPLES, 360);
  const history = createTelemetryHistory();
  for (let i = 0; i < 400; i++) history.push({ at: i * 5000, cpu: i, ram: 1, gpu: 2, vram: 3, diskFreePct: 4 });
  assert.strictEqual(history.size, 360);
  assert.strictEqual(history.snapshot().at.length, 360);
  assert.strictEqual(history.snapshot().at[0], 40 * 5000);
});

test('the Windows collector probes once per snapshot and reuses it for processes and GPU', async () => {
  let probes = 0;
  const probe = {
    processes: [{ ProcessId: 1, ParentProcessId: 0, WorkingSetSize: 10 }],
    engines: [{ Name: 'pid_1_luid_0x00000000_0x00010A22_phys_0_eng_0_engtype_3D', UtilizationPercentage: 20 }],
    memory: [{ Name: 'luid_0x00000000_0x00010A22_phys_0', DedicatedUsage: 100, SharedUsage: 10 }],
    video: [{ Name: 'AMD Radeon RX 9070 XT', AdapterRAM: 1024, DriverVersion: '32.0.32015.7029' }],
    registry: [{ Name: 'AMD Radeon RX 9070 XT', MemorySize: 2048 }],
  };
  const collector = createTelemetryCollector({
    platform: 'win32', app: null, projectPath: () => null, send: () => {},
    getGpuIdentity: async () => ({ adapter: 'AMD Radeon RX 9070 XT', vendor: 'AMD', driver: '32.0.32015.7029', hardwareAcceleration: true, reason: null }),
    getAppMetrics: () => [], getProcessMemoryInfo: async () => ({ residentSet: 1024 }),
    osModule: { cpus: () => [{ times: { user: 1, nice: 0, sys: 0, idle: 1, irq: 0 } }], totalmem: () => 8, freemem: () => 4 },
    execFileFn: (_cmd, _args, _opts, cb) => { probes += 1; cb(null, JSON.stringify(probe), ''); },
    now: () => 1,
  });
  const snapshot = await collector.sampleNow();
  collector.stop();
  assert.strictEqual(probes, 1);
  assert.strictEqual(snapshot.gpu.health, 'live');
  assert.strictEqual(snapshot.gpu.utilization.value, 20);
});

test('GPU instance parser keeps the adapter key stable for duplicate counters', () => {
  assert.deepStrictEqual(parseGpuInstance('pid_1_luid_0x00000000_0x00010A22_phys_0_eng_3_engtype_Compute 0'), {
    key: 'luid_0x00000000_0x00010a22_phys_0', engine: 3, engtype: 'Compute 0',
  });
});

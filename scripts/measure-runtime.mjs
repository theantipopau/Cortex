#!/usr/bin/env node
/**
 * Measures the idle renderer CPU cost of the dashboard with real telemetry
 * snapshots arriving every five seconds, plus the main-process collector's
 * wall time for one Windows sample. Writes docs/audit/telemetry-idle-cpu.json
 * and exits non-zero when the steady-state renderer average reaches 5 percent.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const require = createRequire(import.meta.url);
const { createTelemetryCollector } = require('../electron/telemetry.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const overlay = path.resolve(__dirname, '..');
const client = path.join(overlay, 'client');
const outDir = path.join(overlay, '..', 'docs', 'audit');
const reportPath = path.join(outDir, 'telemetry-idle-cpu.json');
const PORT = 5198;
const URL = `http://127.0.0.1:${PORT}/screenshot.html`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let vite = null;

async function waitForServer(url) {
  for (let i = 0; i < 120; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* not ready */ }
    await wait(250);
  }
  throw new Error(`Vite did not start at ${url}`);
}

async function stopVite() {
  if (!vite) return;
  try { vite.kill(); } catch { /* best effort */ }
  vite = null;
}

async function run() {
  await fs.mkdir(outDir, { recursive: true });
  const viteBin = path.join(client, 'node_modules', 'vite', 'bin', 'vite.js');
  vite = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: client, stdio: 'ignore' });
  await waitForServer(`${URL}?state=idle`);
  await app.whenReady();

  // One real collector sample: identity, CPU/RAM/disk and the Windows GPU probe.
  const collector = createTelemetryCollector({ app, projectPath: () => overlay, send: () => {} });
  const collectorStarted = Date.now();
  const snapshot = await collector.sampleNow();
  const collectorSampleMs = Date.now() - collectorStarted;
  collector.stop();

  const win = new BrowserWindow({
    width: 1366, height: 768, useContentSize: true, show: false, frame: false,
    webPreferences: { backgroundThrottling: false },
  });
  await win.loadURL(`${URL}?state=two-jobs&live=1`);
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))');
  const pid = win.webContents.getOSProcessId();
  app.getAppMetrics(); // prime Electron's per-call CPU deltas
  await wait(6000);

  const samples = [];
  for (let i = 0; i < 6; i++) {
    await wait(5000);
    const metrics = app.getAppMetrics().filter((m) => m.pid === pid);
    const cpuPercent = metrics.reduce((sum, m) => sum + (Number(m.cpu && m.cpu.percentCPUUsage) || 0), 0);
    const workingSetMb = metrics.reduce((sum, m) => sum + (Number(m.memory && m.memory.workingSetSize) || 0), 0) / 1024;
    samples.push({
      at: new Date().toISOString(),
      cpuPercent: Math.round(cpuPercent * 1000) / 1000,
      workingSetMb: Math.round(workingSetMb),
    });
    console.log(`sample ${i + 1}: renderer CPU ${samples[i].cpuPercent.toFixed(2)}% · ${samples[i].workingSetMb} MB`);
  }

  const steady = samples.slice(1);
  const averageCpuPercent = steady.reduce((sum, s) => sum + s.cpuPercent, 0) / steady.length;
  const maxCpuPercent = Math.max(...steady.map((s) => s.cpuPercent));
  const report = {
    method: 'Electron BrowserWindow, production dashboard fixture, telemetry snapshot every 5s, renderer process only',
    viewport: '1366x768',
    pid,
    collectorSampleMs,
    collectorIntervalMs: snapshot && snapshot.intervalMs,
    collectorGpu: snapshot && {
      adapter: snapshot.gpu.adapter,
      driver: snapshot.gpu.driver,
      utilization: snapshot.gpu.utilization,
      dedicatedUsed: snapshot.gpu.dedicatedUsed,
      dedicatedTotal: snapshot.gpu.dedicatedTotal,
      sharedUsed: snapshot.gpu.sharedUsed,
      health: snapshot.gpu.health,
      reason: snapshot.gpu.reason,
    },
    samples,
    averageCpuPercent: Math.round(averageCpuPercent * 1000) / 1000,
    maxCpuPercent: Math.round(maxCpuPercent * 1000) / 1000,
    belowFivePercent: maxCpuPercent < 5,
    note: 'Steady-state samples exclude the first five-second interval after the six-second warm-up.',
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nrenderer idle CPU: average ${report.averageCpuPercent.toFixed(2)}% · max ${report.maxCpuPercent.toFixed(2)}% (limit 5%)`);
  console.log(`collector sample: ${collectorSampleMs} ms · GPU ${snapshot && snapshot.gpu.adapter} ${snapshot && snapshot.gpu.health}`);
  console.log(`Wrote ${reportPath}`);

  win.destroy();
  await stopVite();
  app.exit(report.belowFivePercent ? 0 : 1);
}

app.on('window-all-closed', () => {});
run().catch(async (error) => { console.error(error); await stopVite(); app.exit(1); });

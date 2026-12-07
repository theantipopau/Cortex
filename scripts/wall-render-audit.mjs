#!/usr/bin/env node
/**
 * Real BrowserWindow audit for the read-only wall display. It captures the
 * required empty/dense/exhausted/missing states at 1920x1080 and 3840x2160,
 * plus the CSS viewport equivalents of 3840x2160 at 150% and 200% scaling.
 * It fails on page scrolling, clipping, undersized primary text or missing
 * labels, so the wall cannot pass by rendering a blank frame.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const overlay = path.resolve(__dirname, "..");
const client = path.join(overlay, "client");
const outDir = path.join(overlay, "..", "docs", "audit");
const reportPath = path.join(outDir, "wall-render-audit.json");
const PORT = 5200;
const URL = `http://127.0.0.1:${PORT}/wall-audit.html`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STATES = ["idle", "dense", "tasks", "exhausted", "missing"];
const SIZES = [
  { width: 1920, height: 1080, label: "1920x1080-100", dpi: "100%" },
  { width: 3840, height: 2160, label: "3840x2160-100", dpi: "100%" },
  { width: 2560, height: 1440, label: "3840x2160-150", dpi: "150% (2560 CSS px)" },
  { width: 1920, height: 1080, label: "3840x2160-200", dpi: "200% (1920 CSS px)" },
];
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

function auditPage({ state, width, height, label, dpi, scale }) {
  const text = (el) => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const visible = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
  };
  const shell = document.querySelector(".wall-shell");
  const shellBox = shell ? box(shell) : null;
  const clips = [];
  const containers = [".wall-top", ".wall-main", ".wall-centre", ".wall-rail", ".wall-bottom", ".wall-timeline", ".wall-plan-panel", ".wall-telemetry", ".wall-brain", ".wall-kpis", ".wall-connectors"];
  for (const selector of containers) {
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el)) continue;
      const style = getComputedStyle(el);
      const reachable = /(auto|scroll)/.test(style.overflowY) || /(auto|scroll)/.test(style.overflow);
      if (!reachable && el.scrollHeight > el.clientHeight + 1) clips.push({ selector, kind: "scroll-height", clientHeight: el.clientHeight, scrollHeight: el.scrollHeight });
      if (!reachable && el.scrollWidth > el.clientWidth + 1) clips.push({ selector, kind: "scroll-width", clientWidth: el.clientWidth, scrollWidth: el.scrollWidth });
    }
  }
  const primarySelectors = [".wall-kpi-value", ".wall-job-head strong", ".wall-activity li > span", ".wall-plan li", ".wall-plan-current strong", ".wall-task-counts > span", ".wall-task-current strong", ".wall-task-title", ".wall-empty strong", ".wall-metric-head strong", ".wall-panel-head h2", ".wall-attention-head strong"];
  const primary = [...document.querySelectorAll(primarySelectors.join(","))]
    .filter((el) => visible(el) && text(el))
    .map((el) => ({ text: text(el).slice(0, 80), fontSize: parseFloat(getComputedStyle(el).fontSize) || 0, box: box(el) }));
  const key = [".wall-kpi", ".wall-gauge", ".wall-job", ".wall-attention-list li", ".wall-gantt-row", ".wall-metric", ".wall-connector"];
  const viewportOverflow = [...document.querySelectorAll(key.join(","))]
    .filter((el) => visible(el))
    .filter((el) => { const r = box(el); return r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1; })
    .map((el) => ({ cls: el.className, text: text(el).slice(0, 80) }));
  const core = document.querySelector(".brain-core-ring");
  const canvas = document.querySelector(".brain-canvas-wrap");
  const coreBox = core ? box(core) : null;
  const canvasBox = canvas ? box(canvas) : null;
  const brainInside = !coreBox || !canvasBox || (coreBox.left >= canvasBox.left - 1 && coreBox.right <= canvasBox.right + 1 && coreBox.top >= canvasBox.top - 1 && coreBox.bottom <= canvasBox.bottom + 1);
  const page = document.documentElement;
  const bodyText = document.body.innerText.replace(/\s+/g, " ");
  const taskPanelEl = document.querySelector(".wall-tasks");
  const taskText = taskPanelEl ? taskPanelEl.innerText.replace(/\s+/g, " ") : "";
  const taskPanel = {
    open: !!taskPanelEl,
    counts: taskPanelEl ? taskPanelEl.querySelectorAll(".wall-task-counts > span").length : 0,
    groups: taskPanelEl ? taskPanelEl.querySelectorAll(".wall-task-group").length : 0,
    text: taskText.slice(0, 1600),
  };
  return {
    state, width, height, label, dpi, scale,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    shell: shellBox,
    pageScroll: !!shell && shell.scrollHeight > shell.clientHeight + 1,
    pageScrollX: !!shell && shell.scrollWidth > shell.clientWidth + 1,
    documentScroll: { width: page.scrollWidth, height: page.scrollHeight },
    clips,
    primary,
    primaryMin: primary.length ? Math.min(...primary.map((p) => p.fontSize)) : 0,
    viewportOverflow,
    brainInside,
    brainNodes: document.querySelectorAll(".brain-compact").length,
    brainCanvas: canvasBox,
    activeJobs: document.querySelectorAll(".wall-job").length,
    activityRows: document.querySelectorAll(".wall-activity li").length,
    attentionRows: document.querySelectorAll(".wall-attention-list li").length,
    timelineRows: document.querySelectorAll(".wall-gantt-row").length,
    taskPanel,
    oldTimelineJobVisible: bodyText.includes("Old job outside the two-hour window"),
    text: {
      noActive: bodyText.includes("No active jobs"),
      noPlan: bodyText.includes("No plan loaded"),
      noUsage: bodyText.includes("No recorded usage"),
      unavailable: bodyText.includes("Metric unavailable"),
      offline: bodyText.includes("editor offline"),
      telemetryLabel: bodyText.includes("last 30 minutes"),
      timelineLabel: bodyText.includes("Last 2 hours"),
      readonly: bodyText.includes("READ ONLY"),
    },
  };
}

async function capture(run) {
  const win = new BrowserWindow({
    width: Math.min(run.width, 1920), height: Math.min(run.height, 1080), useContentSize: true,
    show: false, frame: false, webPreferences: { backgroundThrottling: false },
  });
  try {
    win.setContentSize(run.width, run.height);
    await win.loadURL(`${URL}?state=${run.state}&scale=${run.scale}&noanim=1`);
    await win.webContents.executeJavaScript("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))");
    await wait(300);
    const result = await win.webContents.executeJavaScript(`(${auditPage.toString()})(${JSON.stringify(run)})`);
    const image = await win.capturePage();
    const pngSize = image.getSize();
    const name = `wall-audit-${run.state}-${run.label}.png`;
    await fs.writeFile(path.join(outDir, name), image.toPNG());
    result.png = path.join("docs", "audit", name);
    result.pngSize = pngSize;
    const bad = [];
    if (result.pageScroll || result.pageScrollX) bad.push("page-scroll");
    result.clips.forEach((clip) => bad.push(`${clip.selector}:${clip.kind}`));
    result.viewportOverflow.forEach((item) => bad.push(`viewport:${item.cls}`));
    if (!result.brainInside) bad.push("brain-core-outside-canvas");
    if (result.brainNodes < 5) bad.push("brain-nodes-missing");
    if (run.state === "dense" && (result.activeJobs !== 2 || result.activityRows !== 30 || result.attentionRows !== 5 || result.timelineRows < 1)) bad.push("dense-counts");
    if (run.state === "dense" && result.oldTimelineJobVisible) bad.push("three-hour-job-in-timeline");
    if (run.state === "dense" && !result.text.offline) bad.push("offline-connector-missing");
    if (run.state === "missing" && (!result.text.noActive || !result.text.noPlan || !result.text.noUsage)) bad.push("empty-state");
    if (run.state === "tasks" && !result.taskPanel.open) bad.push("task-panel-missing");
    if (run.state === "tasks" && result.taskPanel.counts < 4) bad.push("task-counts-missing");
    if (run.state === "tasks" && !/of \d+ tasks complete/i.test(result.taskPanel.text)) bad.push("task-total-label");
    if (run.state === "tasks" && !/waiting on the release checklist/i.test(result.taskPanel.text)) bad.push("task-blocker-missing");
    if (run.state === "tasks" && /percent|% of tasks|% complete/i.test(result.taskPanel.text)) bad.push("task-percentage");
    if (!result.text.readonly) bad.push("readonly-label");
    if (!result.text.telemetryLabel) bad.push("telemetry-window-label");
    if (!result.text.timelineLabel) bad.push("timeline-window-label");
    if (run.width >= 3840 && result.primaryMin < 18) bad.push(`primary<18:${result.primaryMin.toFixed(1)}`);
    if (result.primaryMin < 14) bad.push(`primary<14:${result.primaryMin.toFixed(1)}`);
    result.bad = bad;
    return result;
  } finally {
    win.destroy();
  }
}

async function run() {
  await fs.mkdir(outDir, { recursive: true });
  const viteBin = path.join(client, "node_modules", "vite", "bin", "vite.js");
  vite = spawn(process.execPath, [viteBin, "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], { cwd: client, stdio: "ignore" });
  await waitForServer(`${URL}?state=idle&noanim=1`);
  await app.whenReady();
  const runs = [];
  for (const state of STATES) for (const size of SIZES) runs.push({ state, ...size, scale: 1 });
  runs.push({ state: "dense", width: 1920, height: 1080, label: "1920x1080-text-150", dpi: "100%", scale: 1.5 });
  const results = [];
  for (const run of runs) {
    const result = await capture(run);
    results.push(result);
    console.log(`${result.state} ${result.label}: primary=${result.primaryMin.toFixed(1)}px jobs=${result.activeJobs} activity=${result.activityRows} attention=${result.attentionRows} timeline=${result.timelineRows} tasks=${result.taskPanel.counts}${result.taskPanel.open ? "" : " closed"} png=${result.pngSize.width}x${result.pngSize.height} ${result.bad.length ? "FAIL " + result.bad.join(",") : "PASS"}`);
  }
  const counts = {};
  for (const result of results) for (const failure of result.bad) counts[failure] = (counts[failure] || 0) + 1;
  await fs.writeFile(reportPath, JSON.stringify({ generatedAt: new Date().toISOString(), runs: results, counts }, null, 2));
  console.log(`\nWrote ${reportPath}`);
  console.log("FAILURE COUNTS", counts);
  const failed = Object.values(counts).some((n) => n > 0);
  await stopVite();
  app.exit(failed ? 1 : 0);
}

app.on("window-all-closed", () => {});
run().catch(async (error) => { console.error(error); await stopVite(); app.exit(1); });

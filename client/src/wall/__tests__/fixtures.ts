import type { Snapshot } from "../../overlay/types";
import type { AttentionWallSnapshot, EngineInfo, Job, TelemetrySnapshot, WorkerInfo } from "../../workspace/api";
import type { WallState, WallTask, WallTasks } from "../wall-types";

export const NOW = Date.parse("2026-11-05T12:00:00.000Z");
const GB = 1024 ** 3;

export const workers: WorkerInfo[] = [
  { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, powers: ["shell", "blender"], connectors: [{ name: "Blender", power: "blender", status: "ready" }] },
  { id: "codex", label: "Codex", enabled: true, powers: ["shell", "unreal"], connectors: [{ name: "Unreal", power: "unreal", status: "editor offline", reason: "editor closed" }] },
  { id: "freebuff", label: "Freebuff", enabled: true, powers: ["shell", "image"] },
];

const snaps: Record<string, Snapshot> = {
  "claude-pane-usage": {
    source: "claude-pane-usage", health: "ok", at: NOW,
    data: { windows: [{ label: "Claude · session (5-hour)", percentUsed: 35 }, { label: "Claude · week (all models)", percentUsed: 62 }] },
  },
  "codex-usage": { source: "codex-usage", health: "ok", at: NOW, data: { windows: [{ label: "Codex · week", percentUsed: 55 }] } },
};

export const telemetry: TelemetrySnapshot = {
  at: NOW, intervalMs: 5000,
  system: {
    cpu: { value: 24.6, reason: null },
    memory: { usedBytes: 19.6 * GB, totalBytes: 32 * GB, reason: null },
    disk: { freeBytes: 666 * GB, totalBytes: 2996 * GB, drive: "F:\\", reason: null },
  },
  cortex: {
    mainCpu: { value: 1, reason: null }, rendererCpu: { value: 0.6, reason: null },
    treeRam: { value: 800, reason: null }, rendererRam: { value: 260, reason: null },
    childProcesses: { value: 4, reason: null }, uptimeSec: { value: 3600, reason: null },
  },
  gpu: {
    adapter: "AMD Radeon RX 9070 XT", vendor: "AMD", driver: "32.0", hardwareAcceleration: true, hardwareAccelerationReason: null,
    utilization: { value: 38, reason: null }, dedicatedUsed: { value: 3.2 * GB, reason: null },
    dedicatedTotal: { value: 16 * GB, reason: null }, sharedUsed: { value: 0, reason: null }, health: "live", reason: null,
  },
  history: {
    intervalMs: 5000, maxSamples: 360, at: Array.from({ length: 20 }, (_, i) => NOW - (19 - i) * 5000),
    cpu: Array.from({ length: 20 }, (_, i) => 20 + Math.sin(i) * 5),
    ram: Array.from({ length: 20 }, (_, i) => 60 + Math.sin(i) * 2),
    gpu: Array.from({ length: 20 }, (_, i) => 35 + Math.cos(i) * 8),
    vram: Array.from({ length: 20 }, (_, i) => 20 + Math.cos(i) * 1),
    diskFreePct: Array.from({ length: 20 }, () => 22),
  },
};

const job = (over: Partial<Job> & Pick<Job, "id" | "state" | "startedAt">): Job => ({
  worker: "codex", task: "Review the API contract", mode: "read", lastLine: "", unrestricted: false, ...over,
});

export const attention = (over: Partial<AttentionWallSnapshot> = {}): AttentionWallSnapshot => ({
  revision: 7, generatedAt: NOW, readOnly: true,
  counts: { active: 1, acknowledged: 0, resolved: 0 },
  items: [{
    id: "a1", kind: "worker", category: "connectivity", severity: "degraded",
    title: "Unreal editor is offline", detail: "The worker can still run shell jobs. Reopen the editor to restore the connector.",
    sourceId: "codex", detectedAt: NOW - 60_000, updatedAt: NOW - 60_000,
  }],
  ...over,
});

export function wallState(over: Partial<WallState> = {}): WallState {
  const state: WallState = {
    revision: 4, generatedAt: NOW,
    project: { project: { id: "cortex", name: "SampleProject" }, panes: [{ paneId: "p1", workerId: "claude", label: "Cortex", kind: "advisor", state: "running" }] },
    engine: { engine: "claude", auto: true, suggest: null, startup: "ready" } satisfies EngineInfo,
    workers, jobs: [], delegates: [], snaps, telemetry, plan: null, attention: attention(), tasks: null, run: null,
    revisions: { state: 4, attention: 7, telemetryAt: NOW },
    ...over,
  };
  return state;
}

export const wallTasks = (over: Partial<WallTasks> = {}): WallTasks => {
  const tasks: WallTask[] = [
    { id: "tsk_running1", title: "Wire the wall task projection", status: "running", worker: "codex", reason: "codex is running", nextAction: "Wait for the worker, then review the result.", linkedJobCount: 1 },
    { id: "tsk_running2", title: "Capture the desktop and wall audit", status: "running", worker: "claude-sonnet", reason: "claude-sonnet is running", nextAction: "Wait for the worker, then review the result.", linkedJobCount: 1 },
    { id: "tsk_blocked", title: "Ship the release handoff", status: "blocked", worker: null, reason: "Waiting on the release checklist", nextAction: "Finish the prerequisite task first.", linkedJobCount: 0 },
    { id: "tsk_review", title: "Review the desktop board and evidence", status: "awaiting_review", worker: "codex", reason: "Result ready for review", nextAction: "Review the evidence and accept or request changes.", linkedJobCount: 2 },
    { id: "tsk_ready", title: "Document plan.md compatibility", status: "ready", worker: null, reason: "Ready to delegate", nextAction: "Delegate a job when this step is next.", linkedJobCount: 0 },
    { id: "tsk_done1", title: "Validate the task schema", status: "completed", worker: "codex", reason: "Result accepted", nextAction: "No action needed.", linkedJobCount: 1 },
    { id: "tsk_done2", title: "Add dependency guards", status: "completed", worker: "freebuff", reason: "Result accepted", nextAction: "No action needed.", linkedJobCount: 1 },
    { id: "tsk_done3", title: "Write the review drawer", status: "completed", worker: "claude-sonnet", reason: "Result accepted", nextAction: "No action needed.", linkedJobCount: 2 },
  ];
  return {
    readOnly: true,
    counts: { ready: 1, running: 2, blocked: 1, awaiting_review: 1, completed: 3, total: 8 },
    current: tasks.find((task) => task.status === "running") ?? null,
    active: tasks.filter((task) => task.status === "running"),
    blocked: tasks.filter((task) => task.status === "blocked"),
    awaitingReview: tasks.filter((task) => task.status === "awaiting_review"),
    tasks,
    ...over,
  };
};

export const denseJobs: Job[] = [
  ...Array.from({ length: 36 }, (_, i) => job({
    id: `done-${i}`, state: i % 9 === 0 ? "error" : "done", startedAt: NOW - (i + 1) * 60_000,
    endedAt: NOW - (i + 1) * 60_000 + 30_000, worker: i % 2 ? "codex" : "freebuff",
    task: i === 2 ? "A very long task title that must remain readable on the wall without hiding the state or the worker" : `Review migration notes ${i}`,
  })),
  job({
    id: "running-1", state: "running", startedAt: NOW - 242_000, worker: "codex",
    task: "A very long task title that must remain readable on the wall without hiding the state or the worker",
    mode: "edit", powers: ["unreal"], files: ["src/workspace/dashboard/WallDisplay.tsx", "electron/wall-state.js", "docs/wall-display-current.md"],
    reason: "Wall projection and lifecycle",
  }),
  job({ id: "queued-1", state: "queued", startedAt: NOW - 15_000, worker: "freebuff", task: "Prepare the nightly fixture report" }),
  job({ id: "old-1", state: "done", startedAt: NOW - 3 * 60 * 60 * 1000, endedAt: NOW - 3 * 60 * 60 * 1000 + 1000, task: "Old job outside the two-hour window" }),
];

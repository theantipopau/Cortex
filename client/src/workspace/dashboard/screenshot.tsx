import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
// Same stylesheets, same order, as the app (Workspace.tsx): without workspace.css the Jobs list rendered unstyled here only.
import "../../brand.css";
import "../../overlay/overlay.css";
import type { Job, OverlayApi, SetupState, TaskJobSummary, TaskSnapshot, TaskView, TelemetrySnapshot, WorkerInfo } from "../api";
import type { Snapshot } from "../../overlay/types";
import { workerAvailability } from "../../../../shared/worker-state.mjs";
import { Dashboard } from "./Dashboard";
import "../workspace.css";
import { ENGINE_ORDER, quotaFor } from "./model";
import { SettingsDialog } from "../Settings";
import { FirstRun } from "../FirstRun";
import { CortexWordmark } from "../CortexMark";

const now = Date.now();
// 3.1.6 chat v2: `?chat=v2` shows a long conversation with a compaction, tool rows and the meter (visual check only).
const chatV2 = new URLSearchParams(location.search).get("chat") === "v2";
const project = { id: "cortex", name: "SampleProject", path: chatV2 ? String.raw`F:\AI_app` : "F:\AI_app" };
const workers: WorkerInfo[] = [
  { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, strengths: ["Solid implementation"], model: "sonnet", powers: ["blender", "unreal", "shell", "capture", "image"] },
  { id: "claude-haiku", label: "Claude Haiku", enabled: true, strengths: ["Mechanical edits"], model: "haiku", powers: ["blender", "unreal", "shell", "capture", "image"] },
  { id: "antigravity", label: "Antigravity", enabled: true, strengths: ["Gemini Flash, cheap bulk"], model: "gemini", powers: ["capture", "image"] },
  { id: "local-llm", label: "Local LLM", enabled: false, strengths: ["Local, private"], powers: ["capture", "image"] },
  { id: "codex", label: "Codex", enabled: true, strengths: ["Backend", "General coding"], model: "gpt-5.6-terra", powers: ["shell", "capture", "image"] },
  { id: "copilot", label: "GitHub Copilot", enabled: true, strengths: ["PR review", "Tests"], model: "auto", powers: ["capture", "image"] },
  { id: "groq", label: "Groq", enabled: true, strengths: ["Read-only review", "Fast reasoning"], model: "openai/gpt-oss-120b", apiOnly: true, powers: [] },
  { id: "zai", label: "Z.AI (GLM 4.7 Flash)", enabled: true, strengths: ["Long-context review", "Free read-only"], model: "glm-4.7-flash", apiOnly: true, powers: [] },
  { id: "alibaba", label: "Alibaba Qwen", enabled: false, strengths: ["Qwen, free quota"], model: "qwen3.8-flash", apiOnly: true, powers: [] },
  { id: "freebuff", label: "Freebuff", enabled: true, strengths: ["DeepSeek V4.1 Flash, cheap bulk"], powers: ["unreal", "blender", "capture", "image"] },
];
const recoveredWarning = "Recovered connector definitions from a malformed Claude config: C:/Users/alice/AppData/Local/Claude-Data/demo/claude_desktop_config.json. Claude Desktop may not load this file; Cortex did not rewrite it.";
const connectorWorkers: WorkerInfo[] = workers.map((w) => ["claude-sonnet", "claude-haiku", "freebuff"].includes(w.id)
  ? { ...w, connectors: [
      { name: "Unreal MCP", power: "unreal", status: "editor offline", reason: "UnrealEditor is not running or the loopback server is closed" },
      { name: "Blender MCP", power: "blender", status: "editor offline", reason: "Blender is not running", sourceWarning: recoveredWarning },
    ] }
  : w);
const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "idle";
const panel = params.get("panel");
const truthState = state === "attention-truth";
const exhausted = state === "exhausted" || truthState;
if (params.get("noanim") === "1") {
  // Hidden audit windows freeze CSS animations on their first frame; settle them before first paint.
  const style = document.createElement("style");
  style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; }";
  document.head.appendChild(style);
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const HISTORY_LENGTH = 360;
const historyAt = Array.from({ length: HISTORY_LENGTH }, (_, i) => now - (HISTORY_LENGTH - 1 - i) * 5000);
const wave = (base: number, amplitude: number, offset = 0) =>
  Array.from({ length: HISTORY_LENGTH }, (_, i) => Math.round((base + Math.sin((i + offset) / 7) * amplitude) * 10) / 10);
const telemetry: TelemetrySnapshot = {
  at: now, intervalMs: 5000,
  system: {
    cpu: { value: 24.6, reason: null },
    memory: { usedBytes: 19.6 * GB, totalBytes: 32 * GB, reason: null },
    disk: { freeBytes: 666.7 * GB, totalBytes: 2996 * GB, drive: "F:\\", reason: null },
  },
  cortex: {
    mainCpu: { value: 0.9, reason: null },
    rendererCpu: { value: 0.6, reason: null },
    treeRam: { value: 812 * MB, reason: null },
    rendererRam: { value: 268 * MB, reason: null },
    childProcesses: { value: 6, reason: null },
    uptimeSec: { value: 5400, reason: null },
  },
  gpu: {
    adapter: "AMD Radeon RX 9070 XT", vendor: "AMD", driver: "32.0.32015.7029",
    hardwareAcceleration: true, hardwareAccelerationReason: null,
    utilization: { value: 38, reason: null },
    dedicatedUsed: { value: 3.2 * GB, reason: null },
    dedicatedTotal: { value: 16 * GB, reason: null },
    sharedUsed: { value: 342 * MB, reason: null },
    health: "live", reason: null,
  },
  history: {
    intervalMs: 5000, maxSamples: HISTORY_LENGTH, at: historyAt,
    cpu: wave(22, 9), ram: wave(61, 2), gpu: wave(35, 12), vram: wave(20, 1), diskFreePct: wave(22.2, 0.02),
  },
};
const reportJobs: Job[] = [
  { id: "r1", worker: "claude-sonnet", task: "Review the API contract and edge cases", mode: "read", state: "done", startedAt: now - 5_400_000, endedAt: now - 5_040_000, lastLine: "Reviewed the API contract", unrestricted: false, model: "sonnet", usage: { inputTokens: 18420, outputTokens: 2210 }, attempt: 1 },
  { id: "r2", worker: "claude-sonnet", task: "Check the new journal report against fixtures", mode: "edit", state: "done", startedAt: now - 8_100_000, endedAt: now - 7_770_000, lastLine: "Updated the report test", unrestricted: false, model: "sonnet", usage: { inputTokens: 20810, outputTokens: 3180 }, shellReview: { unlisted: [] }, attempt: 2 },
  { id: "r3", worker: "codex", task: "Implement the dashboard read model", mode: "edit", state: "done", startedAt: now - 11_400_000, endedAt: now - 10_920_000, lastLine: "Implemented the read model", unrestricted: false, model: "gpt-5.6-terra", usage: { inputTokens: 14600, outputTokens: 4020 }, shellReview: { unlisted: ["git push"] }, attempt: 1 },
  { id: "r4", worker: "freebuff", task: "Investigate the empty turn report", mode: "read", state: "no_output", startedAt: now - 6_600_000, endedAt: now - 6_420_000, lastLine: "No assistant output", unrestricted: false, model: "DeepSeek V4.1 Flash", usageStatus: "unavailable", attempt: 1 },
  { id: "r5", worker: "copilot", task: "Review the migration notes", mode: "read", state: "done", startedAt: now - 9_000_000, endedAt: now - 8_760_000, lastLine: "Review complete", unrestricted: false, usage: { inputTokens: 7600, outputTokens: 840, totalNanoAiu: 4_250_000_000 }, attempt: 1 },
  { id: "r6", worker: "groq", task: "Summarise the long report", mode: "read", state: "error", startedAt: now - 13_200_000, endedAt: now - 13_140_000, lastLine: "Rate limited", unrestricted: false, model: "openai/gpt-oss-120b", error: "rate limited", attempt: 1 },
  { id: "r7", worker: "freebuff", task: "Check stale fan-out notes", mode: "edit", state: "no_changes", startedAt: now - 15_600_000, endedAt: now - 15_360_000, lastLine: "No files changed", unrestricted: false, model: "DeepSeek V4.1 Flash", usageStatus: "unavailable", attempt: 1 },
];
const attentionJobs: Job[] = Array.from({ length: state === "attention-many" ? 12 : 1 }, (_, i) => ({
  id: `attn-${i}`, worker: i % 2 ? "codex" : "freebuff",
  task: state === "attention-long" ? `Read the long provider report ${i}` : `Review the migration notes ${i}`,
  mode: "read", state: "no_output", startedAt: now - 660_000, endedAt: now - 420_000,
  lastLine: state === "attention-long"
    ? "The provider returned no assistant output after a very long diagnostic trace: registration failed while loading the connector manifest from the configured workspace path, then the upstream request timed out before any tool call was recorded."
    : "The turn finished without assistant text or a tool call.",
  unrestricted: false, model: i % 2 ? "gpt-5.6-terra" : "DeepSeek V4.1 Flash", attempt: 1,
}));
const jobs: Job[] = state.startsWith("attention-")
  ? truthState ? [] : attentionJobs
  : state === "idle" || state === "freebuff" || state === "exhausted"
  ? []
  : state === "reports"
    ? reportJobs
  : state === "blender"
    ? [{ id: "b100", worker: "codex", task: "Update the level lighting and export the scene", mode: "edit", state: "running", startedAt: now - 184_000, lastLine: "Applying Blender changes…", unrestricted: false, powers: ["blender"], files: ["scenes/main.blend"], reason: "Blender scene pass", model: "gpt-5.6-terra" }]
    : [
      { id: "a100", worker: "claude-sonnet", task: "Review the API contract and edge cases", mode: "read", state: "running", startedAt: now - 242_000, lastLine: "Reading src/api.ts", unrestricted: false, files: ["src/api.ts"], reason: "Schema and edge-case review", model: "sonnet" },
      { id: "b200", worker: "codex", task: "Implement the dashboard read model", mode: "edit", state: "running", startedAt: now - 96_000, lastLine: "Editing workspace files", unrestricted: false, powers: ["blender"], files: ["src/a.ts", "src/b.ts"], reason: "Backend model and Blender check", model: "gpt-5.6-terra" },
    ];
const taskJob = (over: Partial<TaskJobSummary> & Pick<TaskJobSummary, "id" | "worker" | "state">): TaskJobSummary => ({
  mode: "edit", startedAt: now - 900_000, endedAt: now - 600_000, ...over,
});
const task = (over: Partial<TaskView> & Pick<TaskView, "id" | "title" | "status">): TaskView => ({
  projectId: "cortex", description: "", acceptanceCriteria: [], dependencyIds: [], dependencies: [],
  linkedJobIds: [], linkedJobCount: 0, jobs: [], latestJob: null, activeJob: null, worker: null,
  reason: "", nextAction: "", blockedBy: [], warnings: [],
  review: { state: "pending", evidence: [], createdAt: now - 4 * 3_600_000 },
  resultReadAt: null, archived: false, createdAt: now - 4 * 3_600_000, updatedAt: now - 300_000, ...over,
});
const completedTask = (i: number): TaskView => task({
  id: `tsk_completed${i}`, title: ["Validate the task schema", "Write the review drawer", "Add dependency guards", "Capture the acceptance audit"][i] ?? `Completed outcome ${i}`,
  status: "completed", worker: i % 2 ? "freebuff" : "codex", linkedJobCount: 1,
  resultReadAt: now - (i + 2) * 300_000,
  review: { state: "accepted", acceptedAt: now - (i + 1) * 300_000, reviewedBy: "Alex", note: "Checked the recorded evidence.", evidence: [], createdAt: now - 4 * 3_600_000 },
  reason: "Result accepted", nextAction: "No action needed.", createdAt: now - (i + 6) * 3_600_000, updatedAt: now - (i + 1) * 300_000,
});
const reviewLatest = taskJob({
  id: "a100", worker: "codex", state: "done", attempt: 2, model: "gpt-5.6-terra",
  summary: "Implemented the Tasks/Jobs panel and added the review drawer tests. I ran the client suite.",
  changedFiles: ["src/workspace/dashboard/TasksJobs.tsx", "src/workspace/dashboard/TasksJobs.test.tsx", "src/workspace/dashboard/dashboard.css"],
  changedFilesError: false,
  validators: [{ name: "npm run typecheck", state: "passed", exitCode: 0 }, { name: "npm test", state: "passed", exitCode: 0 }],
});
const taskFixture: TaskSnapshot = {
  summary: { ready: 1, running: 1, blocked: 1, awaiting_review: 1, completed: 4, total: 8, archived: 0 },
  recent: [],
  tasks: [
    task({ id: "tsk_ready", title: "Document plan.md compatibility", status: "ready", acceptanceCriteria: ["Docs explain that task records are authoritative", "No bidirectional sync is added"], description: "Record how task state relates to the read-only plan.md context.", reason: "Ready to delegate", nextAction: "Delegate a job when this step is next.", planStep: "Phase 3 — documentation" }),
    task({ id: "tsk_running", title: "Wire the wall task projection", status: "running", worker: "codex", linkedJobCount: 1, activeJob: taskJob({ id: "a101", worker: "codex", state: "running", endedAt: undefined, summary: undefined }), reason: "codex is running", nextAction: "Wait for the worker, then review the result." }),
    task({ id: "tsk_blocked", title: "Ship the release handoff", status: "blocked", worker: null, linkedJobCount: 0, dependencyIds: ["tsk_ready"], dependencies: [{ id: "tsk_ready", title: "Document plan.md compatibility", status: "ready" }], blockedBy: [{ id: "tsk_ready", title: "Document plan.md compatibility" }], reason: "Waiting on Document plan.md compatibility", nextAction: "Finish the prerequisite task first." }),
    task({
      id: "tsk_review", title: "Review the desktop board and evidence", status: "awaiting_review", worker: "codex",
      description: "The board should stay calm at 520 px while every review decision remains explicit.",
      acceptanceCriteria: ["Tasks and Jobs tabs share one drawer", "Warnings are visible before acceptance", "Opening a result does not accept the task"],
      linkedJobIds: ["a099", "a100"], linkedJobCount: 2,
      jobs: [taskJob({ id: "a099", worker: "codex", state: "error", attempt: 1, error: "First attempt ended before writing output" }), reviewLatest],
      latestJob: reviewLatest, resultReadAt: now - 120_000, reason: "Result ready for review",
      nextAction: "Review the evidence and accept or request changes.", updatedAt: now - 120_000, planStep: "Phase 2 — desktop board",
      warnings: [
        { code: "validator_note", severity: "action", title: "Attribution is limited to the shared worktree", detail: "A worktree delta does not prove which worker wrote a file." },
        { code: "no_acceptance_criteria", severity: "info", title: "No acceptance criteria recorded", detail: "Acceptance needs a short completion note." },
      ],
      review: { state: "pending", evidence: [], createdAt: now - 4 * 3_600_000 },
    }),
    completedTask(0), completedTask(1), completedTask(2), completedTask(3),
  ],
};
const windows = (label: string, percentUsed: number, extra: Record<string, unknown> = {}) => ({ label, percentUsed, resetsAt: null, ...extra });
const snaps: Record<string, Snapshot> = {
  "claude-pane-usage": { source: "claude-pane-usage", health: "ok", at: now, data: { windows: [windows("Claude · session (5-hour)", 35), windows("Claude · week (all models)", exhausted ? 100 : 80)] } },
  "antigravity-usage": { source: "antigravity-usage", health: "ok", at: now, data: { windows: [windows("Antigravity · Gemini (weekly)", 22)] } },
  "codex-usage": truthState
    ? { source: "codex-usage", health: "ok", at: now, data: { windows: [windows("Codex · month", 99)], capturedAt: new Date(now - 16 * 3_600_000).toISOString() } }
    : { source: "codex-usage", health: "ok", at: now, data: { windows: [windows("Codex · week", 55)] } },
  "copilot-usage": { source: "copilot-usage", health: "ok", at: now, data: { windows: [windows("Copilot · month", 40)] } },
  "groq-usage": { source: "groq-usage", health: "ok", at: now, data: { windows: [windows("Groq · tokens this minute", 40, { used: 4800, limit: 8000, unit: "tok" })] } },
  "zai-usage": { source: "zai-usage", health: "ok", at: now, data: { windows: [windows("Z.AI · requests today", 30, { used: 15, limit: 50, unit: "req" })] } },
  "alibaba-usage": { source: "alibaba-usage", health: "ok", at: now, data: { windows: [windows("Alibaba · requests today", 8, { used: 8, limit: 100, unit: "req" })] } },
  "freebuff-usage": { source: "freebuff-usage", health: "ok", at: now, data: { windows: [windows("Freebuff · plan hours", 77, { used: 77, limit: 100, unit: "h" })] } },
  "home-assistant": { source: "home-assistant", health: "ok", at: now, data: { status: "connected" } },
};
function chatV2Messages() {
  const t0 = Date.now() - 3 * 3_600_000;
  const root = String.raw`F:\AI_app`;
  const at = (min: number) => t0 + min * 60_000;
  const edit = (file: string, old: string[], nu: string[], more = 0) => ({ role: "tool", name: "Edit", label: `${root}\\${file}`, result: "ok", error: false, at: null, input: { path: `${root}\\${file}`, old, oldMore: more, new: nu, newMore: 0 } });
  const read = (file: string) => ({ role: "tool", name: "Read", label: `${root}\\${file}`, result: "…", error: false, at: null, input: { path: `${root}\\${file}` } });
  const bash = (command: string, result: string) => ({ role: "tool", name: "Bash", label: command, result, error: false, at: null, input: { command } });
  const early = Array.from({ length: 8 }, (_, i) => [
    { role: "user", text: `Step ${i + 1}: check the shadow pass timings on the RX 9070 XT and tell me what moved.`, at: at(i * 6) },
    read(`crates\\example-gpu\\src\\shadow.rs`), bash("cargo bench -p example-gpu shadow", "shadow_pass  time: [3.91 ms 3.94 ms 3.97 ms]\nchange: -4.2%"),
    { role: "cortex", text: `Shadow pass ${i + 1}: **3.94 ms**, down 4.2% from the last run. See https://example.com/bench/${i + 1} for the run.`, at: at(i * 6 + 3) },
  ]).flat();
  return [
    ...early,
    { role: "app", kind: "compact", text: "Context compacted", summary: "Goal: raise fps on the RX 9070 XT build.\nDone: shadow pass profiled 8 times; the cascade split moved to the GPU.\nNow: the lock in shadow.rs stalls the upload thread.", at: at(60) },
    { role: "user", text: "Fix the shadow lock next, then run the tests.", at: at(62) },
    edit("crates\\example-gpu\\src\\shadow.rs", ["let guard = self.lock.lock().unwrap();", "upload(&guard, cascades);", "drop(guard);"], ["let cascades = self.snapshot();", "upload_async(cascades);"], 9),
    edit(".cortex\\plan.md", ["- [ ] Fix the shadow lock"], ["- [x] Fix the shadow lock"]),
    read("crates\\example-gpu\\src\\upload.rs"), read("crates\\example-gpu\\src\\lib.rs"),
    bash("cargo test -p example-gpu", "running 48 tests\ntest result: ok. 48 passed; 0 failed"),
    { role: "cortex", text: "The lock is gone: `crates/example-gpu/src/shadow.rs` now snapshots the cascades and uploads them without holding it.\n\n- **Tests:** 48 passed.\n- **Frame time:** 0.6 ms lower in the bench.\n\nNext I'd profile the upload thread again.", at: at(70) },
  ];
}

const api = {
  planRead: async () => "- [x] Inspect current renderer\n- [ ] Rebuild dashboard shell\n- [ ] Verify Brain states",
  cliStatus: async () => [
    { id: "claude", installed: "2.1.3", latest: "2.1.3", updatable: true, updateAvailable: false },
    { id: "codex", installed: "0.5.1", latest: "0.5.1", updatable: true, updateAvailable: false },
    { id: "freebuff", installed: "1.2.0", latest: "1.2.0", updatable: true, updateAvailable: false },
  ],
  runStatus: async () => null,
  chatRead: async () => ({ file: "fixture.jsonl", messages: [
    { role: "user", text: "let's continue. we are making our copy for the 9070xt. spend a bit of time looking for inspirations across other repos. then continue working on our build", at: Date.now() - 120000 },
    { role: "tool", name: "delegate", label: "claude-sonnet (read): Review the API contract and edge cases in C:\\Users\\alice\\.config\\freebuff-desktop\\local-projects\\0b4a7d6a\\Example\\crates\\example-gpu\\src\\shadow.rs", result: '{"jobId":"a100","state":"queued"}', error: false, at: null },
    { role: "tool", name: "delegate", label: "codex (edit): Implement the dashboard read model", result: '{"jobId":"b200","state":"queued"}', error: false, at: null },
    { role: "tool", name: "delegate", label: "zai (edit): Patch the launcher", result: "zai is read-only: use mode read, or pick another worker for edits", error: true, at: null },
    { role: "cortex", text: "I've started three jobs.\n\n- **Fork launchers (job 166e827a, Freebuff):** listing what other community copies changed in their launchers.\n- **Frame-rate fix:** when the game first writes to a 64 KB block of memory, the emulator copies the whole block.\n\n```\nC:/Users/alice/.config/freebuff-desktop/local-projects/0b4a7d6a-6ccf-435b-a257-d8123b670463/Example/crates/example-gpu/src/shadow.rs:4431\n```", at: Date.now() - 60000 },
  ] }),
  ...(chatV2 ? { chatRead: async () => ({ file: "fixture.jsonl", messages: chatV2Messages() }), chatSessions: async () => [
    { file: "a.jsonl", startedAt: Date.now() - 86_400_000, lastAt: Date.now() - 80_000_000, firstLine: "plan the shadow pass for the RX 9070 XT build" },
    { file: "b.jsonl", startedAt: Date.now() - 2 * 86_400_000, lastAt: Date.now() - 170_000_000, firstLine: "review the launcher forks" },
  ], chatOpenUrl: async () => ({ ok: true }), chatOpenPath: async () => ({ ok: true }), chatFiles: async () => ["crates/example-gpu/src/shadow.rs"] } : {}),
  // 3.1.6 A3 visual check: `?allowed=live` reads window.__allowed, so a check can edit the list outside Settings.
  ...(params.get("allowed") === "live" ? { allowedGet: async () => ((window as unknown as { __allowed?: unknown }).__allowed ??= { file: String.raw`F:\AI_app\.cortex\allowed-commands.json`, exists: true, entries: [{ command: "git status" }], commands: ["git status"], rejected: [], truncated: false, error: null, limited: false, hint: null, unapproved: [] }) } : {}),
  chatSend: async () => ({ sent: true }),
  chatSkills: async () => [{ name: "tidy-docs", description: "Keep docs short and plain" }, { name: "superpowers:brainstorming", description: "Turn an idea into a design" }],
  decisionsList: async () => ({ open: [{ id: "D-12", question: "Start a 2-hour Autopilot run? Goal: raise fps on the RX 9070 XT build", context: "", options: [{ id: "1", label: "Start run", detail: "" }, { id: "2", label: "Not now", detail: "" }], recommended: "1", blocking: false, state: "open", createdAt: Date.now() - 30000, kind: "choice", tag: "autopilot" }], recent: [] }),
  summaryRead: async () => "## Goal\nRebuild the dashboard shell so every Brain state reads clearly at any window size.\n## Done\n- [x] The renderer was checked and its layout notes are saved.\n## Now\n- [ ] Rebuilding the dashboard shell.\n## Next\n- [ ] Verify every Brain state in the render audit.\n## Problems\n- [ ] Labels still crowd at 1166 px wide.",
} as unknown as OverlayApi;
const nextAvailable = ENGINE_ORDER.find((id) => workerAvailability({ id, quota: quotaFor(id, snaps, now), activeEngine: "__fixture__", now }).available) ?? "freebuff";
const activeEngine = state === "freebuff" ? "freebuff" as const : state === "exhausted" ? nextAvailable : params.get("engine") === "claude-fable" ? "claude-fable" as const : "claude" as const;
const eng = { engine: activeEngine, auto: false, suggest: null, ...(chatV2 ? { contextTokens: 62_400, compactAt: 100_000 } : {}) };
const cortex = jobs.length ? { state: "running" as const, label: "delegating" as const, open: jobs.length, working: false } : { state: "idle" as const, label: "ready" as const, open: 0, working: false };
const noop = () => {};
const settingsApi = {
  workersList: async () => connectorWorkers.map((w) => ({ ...w, available: true, ...(w.id.startsWith("claude") ? { account: "Claude Max plan" } : {}) })),
  haStatus: async () => ({ status: "connected", host: "ha.local:8123", last4: "1234" }),
  llmStatus: async () => ({ status: "off", host: null, url: null }),
  geminiStatus: async () => ({ configured: true, used: 3, cap: 20 }),
  groqStatus: async () => ({ configured: true, source: "keychain", last4: "WXYZ", enabled: true, usageProbe: true }),
  haNotifyGet: async () => ({ service: "mobile_app_phone" }),
  cortexGetEngine: async () => ({ engine: params.get("engine") ?? "claude", auto: false, wake: true }),
  debugGet: async () => ({ enabled: true, dir: "C:\\Users\\alice\\AppData\\Roaming\\Electron\\cortex-logs", file: null }),
  haRemoteGet: async () => ({ enabled: false, entity: "input_text.cortex_command" }),
  // 3.1.6: the Add AI rows, one configured (OpenRouter) and the rest without a key.
  apiWorkerCatalog: async () => [
    { id: "zai", label: "Z.AI", accent: "#f17e9d", initials: "Z", trains: false, readOnly: true, keyUrl: "https://z.ai/manage-apikey/apikey-list", limits: "Free Flash models, one job at a time" },
    { id: "gemini", label: "Gemini", accent: "#6bc76b", initials: "G", trains: true, readOnly: true, keyUrl: "https://aistudio.google.com/app/apikey", limits: "Free Flash models with daily limits" },
    { id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true, keyUrl: "https://openrouter.ai/settings/keys", limits: "About 50 requests a day on :free models" },
    { id: "mistral", label: "Mistral", accent: "#facc15", initials: "M", trains: true, readOnly: true, keyUrl: "https://console.mistral.ai/api-keys", limits: "Free Experiment plan, low rate limits" },
    { id: "freellmapi", label: "FreeLLMAPI (local)", accent: "#a3e635", initials: "FL", trains: true, readOnly: true, keyUrl: "https://github.com/tashfeenahmed/freellmapi", limits: "Your own router: the limits of the providers you added to it" },
  ],
  apiWorkerStatus: async (id: string) => ({ id, label: id, configured: id === "openrouter", source: id === "openrouter" ? "keychain" : null, last4: id === "openrouter" ? "9F2A" : null, enabled: id === "openrouter", readOnly: true, models: [], defaultModel: "" }),
} as unknown as OverlayApi;
const terminals = [{
  id: "cortex", label: "Cortex", closable: false,
  content: <div className="fixture-term" aria-label="Fixture terminal output, not live">
    <div className="fixture-term-banner">FIXTURE · rendered dashboard state, not live output</div>
    <div><span>{activeEngine}</span> Cortex is ready. Type a task or wait for a job report.</div>
    <div><span>{activeEngine}</span> Read src/workspace/dashboard/layout.ts</div>
    <div><span>{activeEngine}</span> Brain layout updated; six fixture states captured.</div>
    <div className="fixture-prompt">C:\AI_app&gt; <i /></div>
  </div>,
}];
const titlebar = <header style={{ gridArea: "title", display: "flex", alignItems: "center", gap: 9, paddingLeft: 2, borderBottom: "1px solid var(--dash-line)", color: "var(--dash-dim)", font: "700 11px var(--dash-mono)" }}><CortexWordmark size={16} /><span style={{ color: "var(--dash-text)" }}>SAMPLE PROJECT</span><span style={{ marginLeft: "auto", fontSize: 11 }}>OVERLAY / DASHBOARD</span></header>;
function advance<T>(values: T[], next: T, cap = HISTORY_LENGTH): T[] {
  return [...values.slice(-(cap - 1)), next];
}

/** `live=1` re-renders with a fresh snapshot every five seconds, matching the real IPC cadence. */
function ScreenshotApp() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (params.get("live") !== "1") return;
    const id = window.setInterval(() => setTick((v) => v + 1), 5000);
    return () => window.clearInterval(id);
  }, []);
  const liveTelemetry = useMemo<TelemetrySnapshot>(() => {
    if (!tick) return telemetry;
    const cpu = Math.round((22 + Math.sin(tick / 2) * 7) * 10) / 10;
    const gpu = Math.round((35 + Math.cos(tick / 3) * 9) * 10) / 10;
    const at = telemetry.at + tick * 5000;
    return {
      ...telemetry,
      at,
      system: { ...telemetry.system, cpu: { value: cpu, reason: null } },
      gpu: { ...telemetry.gpu, utilization: { value: gpu, reason: null } },
      history: {
        ...telemetry.history,
        at: advance(telemetry.history.at, at),
        cpu: advance(telemetry.history.cpu, cpu),
        gpu: advance(telemetry.history.gpu, gpu),
      },
    };
  }, [tick]);
  return (
    <Dashboard
      api={api} titlebar={titlebar} terminals={terminals} activeTerminalId="cortex" onSelectTerminal={noop} onOpenTerminal={noop} projects={[project]} activeId={project.id}
      onLoad={noop} onAdd={noop} workers={truthState ? connectorWorkers : workers} jobs={jobs} snaps={snaps} eng={eng} cortex={cortex} now={now}
      tasks={state.startsWith("tasks") || panel ? taskFixture : null}
      initialPanel={panel ? "jobs" : null} initialJobsTab={panel === "jobs" ? "jobs" : "tasks"} initialTaskId={panel === "review" ? "tsk_review" : null}
      panels={{}} onOpenJob={noop} onSettings={noop} reducedMotion={state === "reduced"}
      telemetry={liveTelemetry} initialRuntimeOpen={params.get("runtime") === "open"} initialAttentionOpen={state.startsWith("attention-")}
    />
  );
}

const root = createRoot(document.getElementById("root")!);
if (state === "settings") root.render(<SettingsDialog api={settingsApi} onClose={noop} initialSection={params.get("section") === "setup" ? "setup" : "cortex"} />);
else if (state === "firstrun") root.render(<FirstRun api={{ ...settingsApi, workersRecheck: async () => workers.filter((w) => w.enabled).map((w) => w.id.startsWith("claude") && params.get("claude") === "out" ? { ...w, available: true, authFailed: true, reason: "signed out: run claude auth login in a terminal to sign in" } : { ...w, available: true, ...(w.id.startsWith("claude") ? { account: "Claude Max plan" } : {}) }) } as unknown as OverlayApi} state={{ needed: true, userName: "the user" } as SetupState} onDone={noop} />);
else root.render(<ScreenshotApp />);

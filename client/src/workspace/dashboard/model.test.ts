import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../overlay/types";
import type { EngineInfo, Job, WorkerInfo } from "../api";
import type { CortexActivityInfo } from "../cortexActivity";
import {
  ENGINE_ORDER, PROVIDER, buildBrain, nodeState, orbitOrder, quotaRing, cooldownInfoFor, cooldownUntilFor, deriveNodeStatus, gauges, nodeStatusLabel,
  nativePath, parsePlan, providerMeta, quotaFor, recentActivity, recentItems, tokenUsageToday, systemOverview,
} from "./model";

const NOW = Date.parse("2026-11-03T12:00:00.000Z");
const win = (label: string, percentUsed: number | null, resetsAt: string | null = null, extra = {}) => ({ label, percentUsed, resetsAt, ...extra });
const snap = (source: string, windows: unknown[], at = NOW): Snapshot => ({ source, health: "ok", at, data: { windows } });
const job = (over: Partial<Job> = {}): Job => ({
  id: "a1b2", worker: "claude-sonnet", task: "review", mode: "read", state: "done",
  startedAt: NOW - 60_000, endedAt: NOW - 1_000, lastLine: "", unrestricted: false, ...over,
});
const worker = (over: Partial<WorkerInfo> = {}): WorkerInfo => ({ id: "claude-sonnet", label: "Claude Sonnet", enabled: true, strengths: ["Solid"], powers: ["shell"], ...over });
const eng: EngineInfo = { engine: "claude", auto: false, suggest: null };
const cortex: CortexActivityInfo = { state: "idle", label: "ready", open: 0, working: false };

describe("dashboard read model", () => {
  it("derives status with exhaustion before idle and busy before cooldown", () => {
    expect(deriveNodeStatus({ enabled: false, leftPct: 40, running: false, cooldownUntil: 0, now: NOW })).toBe("off");
    expect(deriveNodeStatus({ enabled: true, leftPct: 0, running: false, cooldownUntil: 0, now: NOW })).toBe("exhausted");
    expect(deriveNodeStatus({ enabled: true, leftPct: 20, running: true, cooldownUntil: 0, now: NOW })).toBe("busy");
    expect(deriveNodeStatus({ enabled: true, leftPct: 20, running: false, cooldownUntil: NOW + 60_000, now: NOW })).toBe("cooldown");
    expect(deriveNodeStatus({ enabled: true, leftPct: null, running: false, cooldownUntil: 0, now: NOW })).toBe("idle");
    expect(nodeStatusLabel("cooldown", NOW + 120_000, null, NOW)).toBe("COOLDOWN 2m");
    expect(nodeStatusLabel("exhausted", 0, new Date(NOW + 3_600_000).toISOString(), NOW)).toMatch(/EXHAUSTED.*1h/);
  });

  it("keeps the actual fallback engine order", () => {
    expect(ENGINE_ORDER).toEqual(["claude", "claude-sonnet", "codex", "copilot", "freebuff"]);
  });

  it("shows the probe no-data reason on the Claude gauges", () => {
    const pane: Snapshot = { source: "claude-pane-usage", health: "no-data", at: NOW, data: { windows: [], reason: "probe ran, no data" } };
    const g = gauges({ "claude-pane-usage": pane }, NOW).find((x) => x.id === "claude-5h")!;
    expect(g.sub).toBe("probe ran, no data");
    expect(g.hint).toBe("probe ran, no data");
    expect(quotaFor("claude", { "claude-pane-usage": pane }, NOW).emptyReason).toBe("probe ran, no data");
  });

  it("marks an expired Claude week as exhausted and shares it with Sonnet", () => {
    const snaps = {
      "claude-pane-usage": snap("claude-pane-usage", [win("Claude · week (all models)", 100)]),
    };
    expect(quotaFor("claude", snaps, NOW).leftPct).toBe(0);
    expect(quotaFor("claude-sonnet", snaps, NOW).leftPct).toBe(0);
    expect(quotaFor("claude-haiku", snaps, NOW).leftPct).toBe(0);
    const model = buildBrain({ workers: [worker(), worker({ id: "claude-haiku", label: "Claude Haiku" })], jobs: [], snaps, eng, cortex, now: NOW });
    expect(model.engines.find((n) => n.id === "claude-sonnet")?.status).toBe("exhausted");
    expect(model.nodes.find((n) => n.id === "claude-haiku")?.status).toBe("exhausted");
  });

  it("never marks the active Freebuff engine unavailable when its quota is empty", () => {
    const snaps = { "freebuff-usage": snap("freebuff-usage", [win("Freebuff · plan hours", 100, null, { used: 4, limit: 4, unit: "h" })]) };
    const freebuff = worker({ id: "freebuff", label: "Freebuff", enabled: true });
    const model = buildBrain({ workers: [freebuff], jobs: [], snaps, eng: { ...eng, engine: "freebuff" }, cortex, now: NOW });
    // 3.1.6 Orbit: the active engine is the core (model.core), not a node.
    const node = model.core!;
    expect(node.id).toBe("freebuff");
    expect(node.active).toBe(true);
    expect(node.status).not.toBe("exhausted");
  });

  it("does not treat an expired reset window as live", () => {
    const snaps = {
      "codex-usage": snap("codex-usage", [win("Codex · week", 0, new Date(NOW - 1_000).toISOString())]),
    };
    const r = quotaFor("codex", snaps, NOW);
    expect(r.expired).toBe(true);
    expect(r.leftPct).toBeNull();
  });

  it("orders running and queued worker nodes and links a running job", () => {
    const jobs = [{ ...job({ id: "beef", worker: "codex", state: "running", mode: "edit", files: ["src/a.ts"], reason: "backend fix", powers: ["blender"] }), output: "" }];
    const m = buildBrain({ workers: [worker(), worker({ id: "codex", label: "Codex", model: "gpt" }), worker({ id: "claude-haiku", label: "Claude Haiku" }), worker({ id: "antigravity", label: "Antigravity" }), worker({ id: "local-llm", label: "Local", enabled: false }), worker({ id: "groq", label: "Groq", apiOnly: true, powers: [] })], jobs, snaps: {}, eng, cortex, now: NOW });
    // 3.1.6 Orbit: Claude (the active engine) is the core, not a node.
    expect(m.core?.id).toBe("claude");
    expect(m.nodes.map((n) => n.id)).toEqual(["claude-sonnet", "codex", "copilot", "freebuff", "claude-haiku", "antigravity", "local-llm", "groq"]);
    expect(m.links[0]).toMatchObject({ worker: "codex", mode: "edit", scope: "1 file", reason: "backend fix", locked: ["blender"] });
    expect(m.nodes.find((n) => n.id === "codex")?.status).toBe("busy");
    expect(m.nodes.map((n) => n.label)).toEqual(["Sonnet", "Codex", "Copilot", "Freebuff", "Haiku", "Antigravity", "Local LLM", "Groq"]); // 3.1.6 Orbit: no Claude node
    expect(m.nodes.find((n) => n.id === "codex")?.model).toBe("GPT-5.6 Terra");
  });

  it("turns an auth-failed API worker off in the Brain and marks its gauge", () => {
    const snaps = { "zai-usage": { source: "zai-usage", health: "degraded" as const, at: NOW, data: { windows: [], keyOk: false } } };
    const zai = worker({ id: "zai", label: "Z.AI", apiOnly: true });
    const model = buildBrain({ workers: [zai], jobs: [], snaps, eng, cortex, now: NOW });
    const node = model.nodes.find((n) => n.id === "zai")!;
    expect(node.status).toBe("off");
    expect(node.statusLabel).toBe("AUTH FAILED");
    expect(node.authFailed).toBe(true);
    expect(node.quota.emptyReason).toBe("auth failed: replace key");
    const gauge = gauges(snaps, NOW).find((g) => g.id === "zai")!;
    expect(gauge.pctLeft).toBeNull();
    expect(gauge.authFailed).toBe(true);
    expect(gauge.sub).toBe("auth failed");
    expect(gauge.hint).toBe("auth failed: replace key");
  });

  it("shows nine readings, with no-data dashes for sources that do not exist and no Sonnet gauge", () => {
    const g = gauges({}, NOW);
    expect(g.map((x) => x.id)).toEqual(["claude-5h", "claude-week", "antigravity", "codex", "copilot", "groq", "zai", "alibaba", "freebuff"]);
    expect(g.every((x) => x.pctLeft === null && x.sub === "—")).toBe(true);
    expect(g.some((x) => x.id === "sonnet" || /sonnet/i.test(x.label))).toBe(false);
  });

  it("shows app-tracked Copilot AIU and premium requests from recorded jobs", () => {
    const g = gauges({}, NOW, [
      job({ id: "cp1", worker: "copilot", startedAt: NOW - 1000, usage: { premiumRequests: 7, totalNanoAiu: 208039500 } }),
      job({ id: "cp2", worker: "copilot", startedAt: NOW - 2000, usage: { premiumRequests: 5 } }),
    ]);
    const cp = g.find((x) => x.id === "copilot")!;
    expect(cp.sub).toBe("0.208 AIU this month · 12 premium requests used this month · tracked by app");
    expect(cp.hint).toMatch(/AIU means AI units, not tokens/);
    expect(cp.hint).toMatch(/premium requests/);
  });

  it("shows percentage left and Freebuff hours left from existing snapshots", () => {
    const g = gauges({
      "claude-pane-usage": snap("claude-pane-usage", [win("Claude · session (5-hour)", 35), win("Claude · week (all models)", 80)]),
      "freebuff-usage": snap("freebuff-usage", [win("Freebuff · session hours", null, null, { used: 41, limit: 53, unit: "h" })]),
    }, NOW);
    expect(g[0]).toMatchObject({ pctLeft: 65, usedPct: 35, level: "ok" });
    expect(g[1]).toMatchObject({ pctLeft: 20, usedPct: 80, level: "warn" });
    expect(g[8]?.sub).toBe("12/53h free"); // 3.0.14: "12 of 53h free" was still cut off at 1366 px
    expect(g.every((x) => !/left/i.test(x.sub))).toBe(true);
    expect(g[8]?.pctLeft).toBeCloseTo(22.6, 1);
  });

  it("maps Claude 5h and week gauges to the existing session and weekly snapshot fields", () => {
    const reset = new Date(NOW + 4 * 86_400_000 + 8 * 3_600_000).toISOString();
    const g = gauges({
      "claude-pane-usage": snap("claude-pane-usage", [
        win("Claude · session (5-hour)", 35, reset),
        win("Claude · week (all models)", 80, reset),
      ]),
    }, NOW);
    expect(g[0]).toMatchObject({ id: "claude-5h", usedPct: 35, pctLeft: 65 });
    expect(g[1]).toMatchObject({ id: "claude-week", usedPct: 80, pctLeft: 20 });
    expect(g[0]?.sub).toBe("just now");
    expect(g[1]?.sub).toBe("resets in 4d 8h"); // 80% used or more: when it comes back matters most
    expect(g[0]?.hint).toContain("resets in 4d 8h");
    expect(g[1]?.hint).toContain("resets in 4d 8h");
  });

  it("shows the last saved value after its reset and marks readings over 6 h stale", () => {
    const old = NOW - 7 * 3_600_000;
    const g = gauges({
      "claude-pane-usage": snap("claude-pane-usage", [
        win("Claude · session (5-hour)", 35, new Date(NOW - 3_600_000).toISOString()),
        win("Claude · week (all models)", 80, new Date(NOW - 3_600_000).toISOString()),
      ], old),
      "antigravity-usage": snap("antigravity-usage", [win("Antigravity · Gemini (weekly)", 22)], NOW - 3_600_000),
      "codex-usage": snap("codex-usage", [win("Codex · week", 55)], NOW - 2 * 3_600_000),
      "copilot-usage": snap("copilot-usage", [win("Copilot · month", 40)], NOW - 60_000),
      "groq-usage": snap("groq-usage", [win("Groq · tokens this minute", 40, null, { used: 4800, limit: 8000, unit: "tok" })], NOW - 30_000),
      "zai-usage": snap("zai-usage", [win("Z.AI · requests today", 30, null, { used: 15, limit: 50, unit: "req" })], NOW - 20_000),
      "alibaba-usage": snap("alibaba-usage", [win("Alibaba · requests today", 8, null, { used: 8, limit: 100, unit: "req" })], NOW - 15_000),
      "freebuff-usage": snap("freebuff-usage", [win("Freebuff · session hours", null, null, { used: 41, limit: 53, unit: "h" })], NOW - 10_000),
    }, NOW);
    expect(g.map((x) => x.pctLeft === null)).toEqual(Array(9).fill(false));
    expect(g.find((x) => x.id === "claude-5h")).toMatchObject({ pctLeft: 65, stale: true, sub: "last seen 7h ago" });
    expect(g.find((x) => x.id === "codex")?.pctLeft).toBe(45);
    expect(g.find((x) => x.id === "antigravity")?.stale).toBe(false);
  });

  it("ages a preserved Codex reading by its capturedAt, not by the collector run time", () => {
    const captured = new Date(NOW - 16 * 3_600_000).toISOString();
    const g = gauges({
      "codex-usage": { source: "codex-usage", health: "ok", at: NOW, data: { windows: [win("Codex · month", 99)], capturedAt: captured }, probe: { at: NOW, health: "no-data", reason: "no quota windows" } },
    }, NOW).find((x) => x.id === "codex")!;
    expect(g.savedAt).toBe(NOW - 16 * 3_600_000);
    expect(g.age).toBe("16h ago");
    expect(g.stale).toBe(true);
    expect(g.probeReason).toBe("no quota windows");
  });

  it("uses the same Claude executable evidence for the engine, Sonnet and Haiku", () => {
    const workers = [
      worker({ id: "claude-sonnet", label: "Sonnet", available: false, reason: "missing binary: claude" }),
      worker({ id: "claude-haiku", label: "Haiku", available: false, reason: "missing binary: claude" }),
    ];
    const m = buildBrain({ workers, jobs: [], snaps: {}, eng, cortex, now: NOW });
    for (const id of ["claude", "claude-sonnet", "claude-haiku"]) {
      // 3.1.6 Orbit: Claude is the active engine here, so it is the core, not a node.
      const n = id === "claude" ? m.core! : m.nodes.find((x) => x.id === id)!;
      expect(n.status).toBe("off");
      expect(n.reason).toMatch(/missing binary: claude/);
    }
    const healthy = buildBrain({
      workers: workers.map((w) => ({ ...w, available: true, reason: "" })),
      jobs: [], snaps: {}, eng, cortex, now: NOW, cli: [{ id: "claude", installed: "2.1.302", latest: null, updatable: false, updateAvailable: false }],
    });
    expect(healthy.core?.status).not.toBe("off"); // 3.1.6 Orbit: the active engine is the core
    expect(healthy.nodes.find((x) => x.id === "claude-sonnet")?.status).not.toBe("off");
  });

  it("formats Windows project paths with native separators and leaves POSIX paths alone", () => {
    expect(nativePath("F:/AI_app/overlay")).toBe("F:\\AI_app\\overlay");
    expect(nativePath("F:\\AI_app")).toBe("F:\\AI_app");
    expect(nativePath("/home/user/app")).toBe("/home/user/app");
  });

  it("parses the current and next checklist step, and hides a missing or empty plan", () => {
    expect(parsePlan(null)).toBeNull();
    expect(parsePlan("   ")).toBeNull();
    expect(parsePlan("- [x] done\n- [ ] build\n- [ ] verify")).toEqual({ current: "build", next: "verify", done: 1, total: 3 });
    expect(parsePlan("- [x] done")).toEqual({ current: "Plan complete", next: "", done: 1, total: 1 });
    expect(parsePlan("# Plan\n\nplain step")).toEqual({ current: "Plan", next: "", done: 0, total: 0 });
  });

  it("derives cooldown from a recorded rate-limit error only", () => {
    expect(cooldownUntilFor("groq", [], NOW)).toBe(0);
    const slow = job({ id: "c1", worker: "groq", state: "error", error: "429 too many requests", endedAt: NOW });
    expect(cooldownUntilFor("groq", [slow], NOW)).toBe(NOW + 600000);
    expect(cooldownUntilFor("groq", [job({ ...slow, error: "not a limit" })], NOW)).toBe(0);
  });

  it("uses a recorded Retry-After cooldown on the node and gauge", () => {
    const limited = job({
      worker: "groq", state: "error", error: "groq rate limit (429): cooling down", endedAt: NOW,
      cooldownStart: NOW - 1000, cooldownUntil: NOW + 45_000,
    });
    expect(cooldownInfoFor("groq", [limited], NOW)).toEqual({ start: NOW - 1000, until: NOW + 45_000 });
    expect(cooldownUntilFor("groq", [limited], NOW)).toBe(NOW + 45_000);
    const g = gauges({}, NOW, [limited]).find((x) => x.id === "groq")!;
    expect(g.cooldownStart).toBe(NOW - 1000);
    expect(g.cooldownUntil).toBe(NOW + 45_000);
    expect(g.sub).toMatch(/^cooling /);
    expect(g.hint).toContain("cooldown");
    const model = buildBrain({
      workers: [{ id: "groq", label: "Groq", enabled: true, strengths: [], apiOnly: true }],
      jobs: [limited], snaps: {}, eng, cortex, now: NOW,
    });
    const node = model.nodes.find((n) => n.id === "groq")!;
    expect(node.cooldownStart).toBe(NOW - 1000);
    expect(node.cooldownUntil).toBe(NOW + 45_000);
    expect(node.status).toBe("cooldown");
  });

  it("aggregates only recorded token usage from every worker today", () => {
    const rows = tokenUsageToday([
      job({ id: "x1", usage: { inputTokens: 100, outputTokens: 20 } }),
      job({ id: "x2", worker: "codex", usage: { inputTokens: 10, outputTokens: 5 } }),
      job({ id: "x3", worker: "freebuff", usage: { inputTokens: 3, outputTokens: 2 } }),
      job({ id: "x4", startedAt: NOW - 2 * 86_400_000, usage: { inputTokens: 999, outputTokens: 1 } }),
      job({ id: "x5", worker: "zai", usage: { durationMs: 20 } }),
    ], NOW);
    expect(rows).toEqual([
      { worker: "claude-sonnet", input: 100, output: 20, total: 120 },
      { worker: "codex", input: 10, output: 5, total: 15 },
      { worker: "freebuff", input: 3, output: 2, total: 5 },
    ]);
  });

  it("keeps recent activity and system resources honest", () => {
    const items = recentActivity([
      job({ id: "a1", state: "done", startedAt: NOW - 1000, endedAt: NOW - 500 }),
      job({ id: "b2", state: "error", startedAt: NOW - 9000, endedAt: NOW - 8000, worker: "codex" }),
      job({ id: "c3", state: "running", startedAt: NOW - 100, endedAt: undefined }),
    ]);
    expect(items.map((x) => x.id)).toEqual(["c3", "a1", "b2"]);
    const named = recentActivity([job({ id: "n1", state: "no_output", worker: "claude-sonnet", task: "TASK: Review the API" })], (w) => (w === "claude-sonnet" ? "Claude Sonnet" : w));
    expect(named[0]).toMatchObject({ text: "Claude Sonnet · no output", detail: "Review the API" });
    expect(systemOverview([job({ state: "error" })], NOW)).toEqual({ cpu: null, memory: null, disk: null, errorsToday: 1 });
  });

  it("caps recent activity at the latest 20 events", () => {
    const jobs = Array.from({ length: 25 }, (_, i) => job({ id: `j${i}`, startedAt: NOW - i * 1000, endedAt: NOW - i * 1000 + 10 }));
    expect(recentActivity(jobs)).toHaveLength(20);
  });

  it("titles a finished job by its result summary and keeps the task as detail", () => {
    const [withSummary] = recentItems([job({ id: "a", task: "On the open map L_Bluestone_01, run the audit", summary: "Bluestone audit:  nav 98%, no errors", endedAt: NOW })]);
    expect(withSummary).toMatchObject({ title: "Bluestone audit: nav 98%, no errors", detail: "On the open map L_Bluestone_01, run the audit" });
    const [noSummary] = recentItems([job({ id: "b", task: "Run the map audit", endedAt: NOW })]);
    expect(noSummary!.title).toBe("Run the map audit");
  });

  it("shows the latest rejected delegate, including a malformed call with no worker", () => {
    const items = recentItems([], [], 10, [
      { id: "old", at: NOW - 5000, worker: "codex", mode: "read", model: null, requestedPowers: [], grantedPowers: [], files: [], reason: null, accepted: false, rejectionReason: "old rejection", jobId: null },
      { id: "new", at: NOW, worker: null, mode: "edit", model: null, requestedPowers: [], grantedPowers: [], files: [], reason: "try", accepted: false, rejectionReason: "worker is required", jobId: null },
      { id: "ok", at: NOW + 1, worker: "freebuff", mode: "read", model: null, requestedPowers: ["shell"], grantedPowers: ["shell"], files: [], reason: null, accepted: true, rejectionReason: null, jobId: "j1" },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "delegate", state: "rejected", title: "Delegate rejected: unknown worker", detail: "worker is required" });
  });

});

describe("userPlanSteps", () => {
  it("returns open steps addressed to the user by name, 'You' or 'User'", async () => {
    const { userPlanSteps } = await import("./model");
    const plan = "- [x] Alex: done already\n- [ ] Alex: VFX fix route\n- [ ] you: raise the LFS budget\n- [ ] Freebuff: docs\n- [ ] Note: nothing";
    expect(userPlanSteps(plan, "Alex")).toEqual(["VFX fix route", "raise the LFS budget"]);
    expect(userPlanSteps(plan, "")).toEqual(["raise the LFS budget"]);
    const cards = "- [ ] Alex: pick decision 7 -> card D-32, VFX D-33\n- [ ] Alex: push after D-37";
    expect(userPlanSteps(cards, "Alex", ["D-32", "D-33"])).toEqual(["push after D-37"]);
  });
});

// 3.1.6: a provider known only from the registry catalog shows everywhere with its own label and accent.
describe("catalog providers", () => {
  const catalog = [{ id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true as const, keyUrl: "https://openrouter.ai/settings/keys", limits: "About 50 requests a day" }];

  it("buildBrain shows a catalog-only provider (openrouter) as a node with its label and accent", () => {
    const or = worker({ id: "openrouter", label: "OpenRouter", apiOnly: true, powers: [] });
    const model = buildBrain({ workers: [or], jobs: [], snaps: {}, eng, cortex, now: NOW, catalog });
    const node = model.nodes.find((n) => n.id === "openrouter")!;
    expect(node.kind).toBe("worker");
    expect(node.label).toBe("OpenRouter");
    expect(node.provider.accent).toBe("#f87171");
    expect(node.provider.initials).toBe("OR");
    expect(node.provider.logo).toBeNull();
    expect(providerMeta("zai", catalog).logo).toBe("zai");
  });

  it("gauges include a catalog provider that has a usage snapshot", () => {
    const snaps = { "openrouter-usage": snap("openrouter-usage", [win("OpenRouter · requests today", 30, null, { used: 15, limit: 50 })]) };
    const g = gauges(snaps, NOW, [], catalog).find((x) => x.id === "openrouter")!;
    expect(g.label).toBe("OpenRouter");
    expect(g.pctLeft).toBe(70);
    expect(gauges({}, NOW, [], catalog).some((x) => x.id === "openrouter")).toBe(false);
  });
});

// The Cortex look: violet means Cortex and mint means live, so no provider may wear either.
describe("provider colours clear of the brand", () => {
  const hue = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (!d) return { h: 0, s: 0 };
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const l = (max + min) / 2;
    return { h: (h * 60 + 360) % 360, s: d / (1 - Math.abs(2 * l - 1)) };
  };
  const gap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const root = path.join(process.cwd(), "..");
  const catalog = [...fs.readFileSync(path.join(root, "electron/api-workers.js"), "utf8").matchAll(/id: '([^']+)'[\s\S]*?accent: '(#[0-9a-fA-F]{6})'/g)]
    .map((m) => [m[1]!, m[2]!] as const);
  const brainCss = fs.readFileSync(path.join(process.cwd(), "src/workspace/brain/brain.css"), "utf8");
  const brainWorkers = [...brainCss.matchAll(/data-worker="([^"]+)"\][^{]*\{ --w: (#[0-9a-fA-F]{6}); \}/g)].map((m) => [m[1]!, m[2]!] as const);
  const all: (readonly [string, string])[] = [
    ...Object.entries(PROVIDER).map(([id, p]) => [id, p.accent] as const),
    ...catalog.filter(([id]) => !PROVIDER[id]),
  ];

  it("reads every provider, the catalog included", () => {
    expect(all.length).toBeGreaterThanOrEqual(14);
    expect(catalog.map(([id]) => id)).toContain("openrouter");
  });

  it("no provider accent is within 40° hue of brand violet or live mint, and no two providers share one", () => {
    const brand = hue("#a78bfa").h, live = hue("#5eead4").h;
    for (const [id, accent] of [...all, ...brainWorkers]) {
      const c = hue(accent);
      if (c.s < 0.15) continue; // grey is the "off" colour, not a hue
      expect(gap(c.h, brand), `${id} ${accent} vs violet`).toBeGreaterThanOrEqual(40);
      expect(gap(c.h, live), `${id} ${accent} vs mint`).toBeGreaterThanOrEqual(40);
    }
    const accents = all.map(([, a]) => a.toLowerCase());
    expect(new Set(accents).size).toBe(accents.length);
  });

  it("the classic Brain stylesheet uses the same colours as the model", () => {
    expect(brainWorkers.length).toBeGreaterThan(0);
    for (const [id, accent] of brainWorkers) expect(accent.toLowerCase(), id).toBe(PROVIDER[id]!.accent.toLowerCase());
  });
});

describe("Orbit node state, quota ring and order", () => {
  const ok = { enabled: true, available: true, now: NOW };

  it("a cooling worker is blocked with a 'cooling until' reason", () => {
    const until = NOW + 23 * 60_000;
    const s = nodeState("codex", [], { ...ok, coolingUntil: until });
    expect(s.state).toBe("blocked");
    expect(s.reason).toBe(`cooling until ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  });

  it("out of quota and a failed key are blocked too", () => {
    expect(nodeState("codex", [], { ...ok, leftPct: 0 })).toEqual({ state: "blocked", reason: "out of quota" });
    expect(nodeState("groq", [], { ...ok, authFailed: true })).toEqual({ state: "blocked", reason: "key failed" });
  });

  it("a worker failing with no output twice is degraded", () => {
    const jobs = [job({ worker: "freebuff", state: "no_output", startedAt: NOW - 5_000 }), job({ worker: "freebuff", state: "no_output", startedAt: NOW - 9_000 })];
    expect(nodeState("freebuff", jobs, ok)).toEqual({ state: "degraded", reason: "no output on 2 jobs" });
  });

  it("a worker with no key or switched off is off", () => {
    expect(nodeState("openrouter", [], { enabled: true, available: false, reason: "no key", now: NOW })).toEqual({ state: "off", reason: "no key" });
    expect(nodeState("codex", [], { enabled: false, now: NOW })).toEqual({ state: "off", reason: "switched off" });
  });

  it("only a running or queued job of its own makes a node running", () => {
    expect(nodeState("codex", [job({ worker: "codex", state: "running", endedAt: undefined })], ok).state).toBe("running");
    expect(nodeState("codex", [job({ worker: "codex", state: "queued", endedAt: undefined })], ok).state).toBe("running");
    expect(nodeState("codex", [job({ worker: "codex", state: "done" })], ok)).toEqual({ state: "resting" });
  });

  it("a busy core with no job on Copilot leaves Copilot resting", () => {
    const m = buildBrain({ workers: [worker({ id: "copilot", label: "Copilot" })], jobs: [], snaps: {}, eng: { ...eng, engine: "claude" }, cortex: { ...cortex, working: true, label: "delegating" }, now: NOW });
    expect(m.nodes.find((n) => n.id === "copilot")!.state).toBe("resting");
  });

  it("the active engine is the core, not a node", () => {
    const m = buildBrain({ workers: [worker(), worker({ id: "codex", label: "Codex" })], jobs: [], snaps: {}, eng: { ...eng, engine: "codex" }, cortex, now: NOW });
    expect(m.nodes.map((n) => n.id)).not.toContain("codex");
    expect(m.core?.id).toBe("codex");
    expect(m.nodes.map((n) => n.id)).toContain("claude");
  });

  it("a catalog-only provider (OpenRouter) is a node", () => {
    const catalog = [{ id: "openrouter", label: "OpenRouter", accent: "#f87171", initials: "OR", trains: false, readOnly: true as const, keyUrl: "", limits: "" }];
    const m = buildBrain({ workers: [worker({ id: "openrouter", label: "OpenRouter", apiOnly: true })], jobs: [], snaps: {}, eng, cortex, now: NOW, catalog });
    expect(m.nodes.find((n) => n.id === "openrouter")?.state).toBe("resting");
  });

  it("the quota ring is the highest window used, coloured by level", () => {
    const snaps = { "codex-usage": snap("codex-usage", [win("5h", 40), win("week", 86)]) };
    expect(quotaRing("codex", snaps, NOW)).toEqual({ pct: 86, level: "warn" });
    expect(quotaRing("codex", { "codex-usage": snap("codex-usage", [win("5h", 96)]) }, NOW).level).toBe("crit");
    expect(quotaRing("codex", { "codex-usage": snap("codex-usage", [win("5h", 10)]) }, NOW).level).toBe("ok");
    expect(quotaRing("codex", { "codex-usage": snap("codex-usage", [win("5h", 10)]) }, NOW, true).level).toBe("crit");
    expect(quotaRing("codex", {}, NOW)).toEqual({ pct: null, level: "ok" });
  });

  it("orders by this project's jobs in the last 7 days, then by name", () => {
    const day = 24 * 3600_000;
    const jobs = [
      job({ worker: "groq", startedAt: NOW - day }), job({ worker: "groq", startedAt: NOW - 2 * day }),
      job({ worker: "codex", startedAt: NOW - 3 * day }),
      job({ worker: "zai", startedAt: NOW - 9 * day }), job({ worker: "zai", startedAt: NOW - 10 * day }), job({ worker: "zai", startedAt: NOW - 11 * day }),
    ];
    expect(orbitOrder(["zai", "codex", "antigravity", "groq", "alibaba"], jobs, NOW)).toEqual(["groq", "codex", "alibaba", "antigravity", "zai"]);
  });
});

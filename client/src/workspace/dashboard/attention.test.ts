import { describe, expect, it } from "vitest";
import type { AllowedCommandsInfo, ExitNotice, Job, WorkerInfo } from "../api";
import type { BrainNode, Gauge } from "./model";
import { ATTENTION_WINDOW_MS, attentionBadgeCount, attentionItems, splitAttention, wallAttention } from "./attention";

const NOW = Date.parse("2026-11-04T20:37:00.000Z");

const gauge = (over: Partial<Gauge> = {}): Gauge => ({
  id: "claude-week", label: "Claude week", pctLeft: 0, usedPct: 100, level: null,
  sub: "last reading", hint: "0% left · saved 3h ago", savedAt: NOW - 3 * 3_600_000,
  age: "3h ago", stale: true, authFailed: false, ...over,
});

const node = (over: Partial<BrainNode> = {}): BrainNode => ({
  id: "codex", label: "Codex", kind: "worker", enabled: true, status: "idle", statusLabel: "IDLE",
  reason: "", cooldownUntil: 0, quota: {} as BrainNode["quota"], model: "gpt-5.6-terra", role: "Backend",
  provider: { label: "Test", accent: "#000", provider: "Test", initials: "T", logo: "local" },
  active: false, degraded: false, authFailed: false, ...over,
} as BrainNode);

const job = (over: Partial<Job> = {}): Job => ({
  id: "j1", worker: "codex", task: "read", mode: "read", state: "done",
  startedAt: NOW - 10_000, endedAt: NOW - 5_000, lastLine: "", unrestricted: false,
  result: "finished", ...over,
});

const allowed = (over: Partial<AllowedCommandsInfo> = {}): AllowedCommandsInfo => ({
  file: "C:/alpha/.cortex/allowed-commands.json", exists: true, commands: ["git status"],
  entries: [], rejected: [], truncated: false, error: null, limited: false, hint: null, ...over,
});

const build = (over: Partial<Parameters<typeof attentionItems>[0]> = {}) => attentionItems({
  gauges: [], nodes: [], jobs: [], snaps: {}, allowed: null, workers: [], exitNotice: null, now: NOW, ...over,
});

describe("attention model", () => {
  it("lists every source with severity, a deep link and a stable unique id", () => {
    const worker: WorkerInfo = {
      id: "freebuff", label: "Freebuff", enabled: true,
      connectors: [{ name: "unreal", power: "unreal", status: "configuration failure", reason: "registration failed" }],
    };
    const exit: ExitNotice = { reason: "renderer crashed", at: "2026-11-04T20:30:00.000Z", event: "render-process-gone", log: "exit.log" };
    const items = build({
      gauges: [gauge()],
      nodes: [
        node({ id: "zai", label: "Z.AI", authFailed: true, reason: "auth failed: replace key" }),
        node({ status: "cooldown", cooldownUntil: NOW + 300_000 }),
        node({ id: "copilot", label: "Copilot", status: "exhausted", reason: "quota exhausted" }),
      ],
      jobs: [
        job({ id: "rev", result: "ready" }),
        job({ id: "empty", state: "no_output" }),
        job({ id: "policy", result: undefined, policyViolation: { code: "read_job_modified_files", files: ["README.md"] } }),
      ],
      snaps: { "codex-usage": { source: "codex-usage", health: "no-data", at: NOW - 1000, data: { reason: "probe ran, no data" } } },
      allowed: allowed({ error: "Unexpected token at line 2, column 7" }),
      workers: [worker],
      exitNotice: exit,
    });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const byKind = new Map(items.map((i) => [i.kind, i]));
    expect([...byKind.keys()].sort()).toEqual(["allowed", "auth", "connector", "cooldown", "exit", "no_output", "policy", "probe", "review", "stale", "worker"]);
    expect(byKind.get("stale")?.action).toMatchObject({ label: "Refresh usage", target: "usage" });
    expect(byKind.get("review")?.action).toMatchObject({ label: "Open result", target: "job", jobId: "rev" });
    expect(byKind.get("policy")?.action).toMatchObject({ label: "Review files", target: "job", jobId: "policy" });
    expect(byKind.get("auth")?.action).toMatchObject({ label: "Replace key", target: "provider", workerId: "zai" });
    expect(byKind.get("worker")?.action).toMatchObject({ label: "Open worker", target: "worker", workerId: "copilot" });
    expect(byKind.get("allowed")?.action).toMatchObject({ label: "Open Cortex settings", target: "allowed" });
    expect(byKind.get("connector")?.action).toMatchObject({ label: "Configure", target: "connector" });
    expect(byKind.get("exit")?.action).toMatchObject({ label: "Open exit.log", target: "exit" });
    expect(byKind.get("policy")?.severity).toBe("critical");
    expect(byKind.get("review")?.severity).toBe("action");
    expect(byKind.get("cooldown")?.severity).toBe("degraded");
    expect(byKind.get("probe")?.severity).toBe("info");
    expect(byKind.get("connector")?.severity).toBe("degraded");
    expect(items.every((i) => i.fixHint && !i.fixHint.includes("\n"))).toBe(true);
  });

  it("sends a signed-out CLI to Setup check, not to its API key", () => {
    const [item] = build({ nodes: [node({ id: "codex", label: "Codex", authFailed: true, reason: "signed out: run codex login in a terminal to sign in" })] });
    expect(item).toMatchObject({ title: "Codex is signed out", severity: "action", action: { label: "Sign in", target: "setup" } });
  });

  it("resolves an expired cooldown, a fresh quota, a successful auth and a recovered worker", () => {
    expect(build({ nodes: [node({ status: "cooldown", cooldownUntil: NOW - 1 })] })).toEqual([]);
    expect(build({ gauges: [gauge({ savedAt: NOW - 1000, stale: false })] })).toEqual([]);
    expect(build({ snaps: { "codex-usage": { source: "codex-usage", health: "ok", at: NOW, data: {} } } })).toEqual([]);
    expect(build({ gauges: [gauge({ id: "codex", savedAt: NOW - 1000, stale: false, authFailed: true, hint: "auth failed" })], jobs: [job({ worker: "codex", endedAt: NOW - 100, result: undefined })] })).toEqual([]);
    expect(build({ nodes: [node({ degraded: false })] })).toEqual([]);
  });

  it("surfaces a read job's unattributed change with its confidence", () => {
    const items = build({
      jobs: [job({
        id: "u1",
        unexpectedChange: {
          code: "read_job_unexpected_change", files: ["src/a.ts", "src/b.ts"],
          confidence: "uncertain", note: "another job may have written this",
        },
      })],
    });
    const warning = items.find((i) => i.kind === "unexpected_change");
    expect(warning).toMatchObject({ severity: "degraded", sourceId: "u1" });
    expect(warning?.detail).toMatch(/2 paths.*uncertain attribution/);
    expect(warning?.action).toMatchObject({ target: "job", jobId: "u1" });
    expect(items.find((i) => i.kind === "policy")).toBeUndefined();
  });

  it("resolves a result once job_result has been read", () => {
    expect(build({ jobs: [job({ resultReadAt: NOW - 1000 })] })).toEqual([]);
    expect(build({ jobs: [job({ resultReadAt: undefined })] }).map((i) => i.id)).toEqual(["review:j1"]);
  });

  it("does not count an old no_output superseded by a later success", () => {
    const items = build({
      jobs: [
        job({ id: "bad", state: "no_output", endedAt: NOW - 60_000 }),
        job({ id: "good", state: "done", endedAt: NOW - 1000 }),
      ],
    });
    expect(items.map((i) => i.id)).not.toContain("no_output:bad");
  });

  it("acknowledges without dismissing and reactivates when the fingerprint changes", () => {
    const first = build({ gauges: [gauge()] });
    const ack = { [first[0]!.id]: first[0]!.fingerprint };
    expect(attentionBadgeCount(first, ack)).toBe(0);
    const split = splitAttention(first, ack);
    expect(split.active).toHaveLength(0);
    expect(split.acknowledged).toHaveLength(1);
    expect(split.acknowledged[0]!.state).toBe("acknowledged");

    const changed = build({ gauges: [gauge({ savedAt: NOW - 4 * 3_600_000 })] });
    expect(attentionBadgeCount(changed, ack)).toBe(1);
    expect(splitAttention(changed, ack).active[0]!.fingerprint).not.toBe(first[0]!.fingerprint);
  });

  it("keeps a persistent issue after acknowledgement: the condition still exists", () => {
    const items = build({ allowed: allowed({ exists: false }) });
    const ack = { "allowed:missing": items[0]!.fingerprint };
    expect(items).toHaveLength(1);
    expect(attentionBadgeCount(items, ack)).toBe(0);
    expect(splitAttention(items, ack).acknowledged[0]!.title).toMatch(/missing/);
    // A changed condition has a new fingerprint and returns to the badge.
    expect(attentionBadgeCount(build({ allowed: allowed({ error: "Unexpected token at line 2" }) }), ack)).toBe(1);
  });

  it("projects a read-only wall summary with at most five active items", () => {
    const jobs = Array.from({ length: 10 }, (_, i) => job({ id: `j${i}`, state: "no_output", endedAt: NOW - i * 1000 }));
    const items = build({ jobs });
    const wall = wallAttention(items);
    expect(wall.count).toBe(10);
    expect(wall.items).toHaveLength(5);
    for (const item of wall.items) {
      expect(item).not.toHaveProperty("action");
      expect(item).not.toHaveProperty("fixHint");
      expect(item.severity).toBe("action");
    }
    expect(wallAttention(items, { [items[0]!.id]: items[0]!.fingerprint }).count).toBe(9);
  });

  it("keeps the latest probe active after six hours and merges it into stale readings", () => {
    const probes = build({
      snaps: { "claude-pane-usage": { source: "claude-pane-usage", health: "no-data", at: NOW - 7 * 3_600_000, data: { reason: "probe ran, no data" } } },
    });
    expect(probes.map((item) => item.id)).toContain("probe:claude-pane-usage");
    expect(probes[0]!.kind).toBe("probe");

    const stale = [gauge({ id: "claude-5h", savedAt: NOW - 7 * 3_600_000 }), gauge({ id: "claude-week", savedAt: NOW - 7 * 3_600_000 })];
    const merged = build({
      gauges: stale,
      snaps: { "claude-pane-usage": { source: "claude-pane-usage", health: "no-data", at: NOW - 7 * 3_600_000, data: { reason: "probe ran, no data" } } },
    });
    expect(merged).toHaveLength(2);
    expect(merged.every((item) => item.kind === "stale")).toBe(true);
    expect(merged.every((item) => item.detail.includes("Latest probe returned no data"))).toBe(true);
  });

  it("resolves a failed probe when a newer successful probe exists", () => {
    const items = build({
      snaps: {
        "codex-usage": { source: "codex-usage", health: "no-data", at: NOW - 8 * 3_600_000, data: { reason: "no quota windows" } },
        "antigravity-usage": { source: "antigravity-usage", health: "ok", at: NOW - 60_000, data: {} },
      },
    });
    expect(items.map((i) => i.id)).toContain("probe:codex-usage");
  });

  it("ages out a superseded historical job error", () => {
    const items = build({
      jobs: [job({ id: "old", state: "no_output", endedAt: NOW - ATTENTION_WINDOW_MS - 1000 })],
    });
    expect(items).toEqual([]);
  });

  it("resolves an expired cooldown", () => {
    expect(build({ nodes: [node({ status: "cooldown", cooldownUntil: NOW - 1 })] })).toEqual([]);
  });

  it("acknowledges a probe without pretending the source is healthy", () => {
    const items = build({ snaps: { "claude-pane-usage": { source: "claude-pane-usage", health: "no-data", at: NOW, data: { reason: "probe ran, no data" } } } });
    const probe = items.find((item) => item.kind === "probe")!;
    const ack = { [probe.id]: probe.fingerprint };
    expect(attentionBadgeCount(items, ack)).toBe(0);
    const split = splitAttention(items, ack);
    expect(split.acknowledged).toHaveLength(1);
    expect(split.acknowledged[0]!.state).toBe("acknowledged");
    expect(build({ snaps: { "claude-pane-usage": { source: "claude-pane-usage", health: "ok", at: NOW, data: {} } } })).toEqual([]);
  });

  it("ignores the legacy claude-usage collector when the rendered Claude probe is healthy", () => {
    const items = build({ snaps: {
      "claude-usage": { source: "claude-usage", health: "no-data", at: NOW, data: { reason: "probe ran, no data" } },
      "claude-pane-usage": { source: "claude-pane-usage", health: "ok", at: NOW - 60_000, data: { windows: [] } },
    } });
    expect(items).toEqual([]);
  });

  it("groups a shared missing connector once and calls it informational when no job requested it", () => {
    const workers: WorkerInfo[] = [
      { id: "claude-sonnet", label: "Sonnet", enabled: true, connectors: [{ name: "Unreal MCP", power: "unreal", status: "not configured", reason: "No project loaded; .mcp.json is project-scoped" }] },
      { id: "claude-haiku", label: "Haiku", enabled: true, connectors: [{ name: "Unreal MCP", power: "unreal", status: "not configured", reason: "No project loaded; .mcp.json is project-scoped" }] },
    ];
    const items = build({ workers });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "connector", severity: "info", title: "Unreal MCP is not configured" });
    expect(items[0]!.detail).toMatch(/Affects Sonnet, Haiku/);
    expect(items[0]!.detail).toMatch(/No active job requested/);
    expect(items[0]!.action).toEqual({ label: "Configure", target: "connector" });
  });

  it("raises the same connector to action only when a job requested it", () => {
    const workers: WorkerInfo[] = [
      { id: "claude-sonnet", label: "Sonnet", enabled: true, connectors: [{ name: "Blender MCP", power: "blender", status: "configuration failure", reason: "invalid Claude config" }] },
    ];
    const optional = build({ workers });
    expect(optional[0]!.severity).toBe("degraded");
    const requested = build({ workers, jobs: [job({ id: "need-blender", state: "running", powers: ["blender"] })] });
    expect(requested[0]!.severity).toBe("action");
    expect(requested[0]!.detail).toMatch(/Requested by need-blender/);
  });

  it("does not alert on an optional offline editor but marks it degraded when work needs it", () => {
    const workers: WorkerInfo[] = [{ id: "claude-sonnet", label: "Sonnet", enabled: true, connectors: [{ name: "Unreal MCP", power: "unreal", status: "editor offline", reason: "UnrealEditor is not running" }] }];
    expect(build({ workers })).toEqual([]);
    const items = build({ workers, jobs: [job({ id: "need-unreal", state: "running", powers: ["unreal"] })] });
    expect(items[0]).toMatchObject({ severity: "degraded", kind: "connector" });
    expect(items[0]!.fixHint).toMatch(/Start the editor/);
  });

  it("groups Claude engine and variants when one executable/quota failure affects all three", () => {
    const provider = { label: "Claude", accent: "#D97757", provider: "Anthropic", initials: "C", logo: "claude" as const };
    const reset = new Date(NOW + 36 * 3_600_000).toISOString();
    const items = build({ nodes: [
      node({ id: "claude", label: "Claude", provider, status: "exhausted", reason: "quota exhausted: 0% left", quota: { resetsAt: reset } as unknown as BrainNode["quota"] }),
      node({ id: "claude-sonnet", label: "Sonnet", provider, status: "exhausted", reason: "quota exhausted: 0% left", quota: { resetsAt: reset } as unknown as BrainNode["quota"] }),
      node({ id: "claude-haiku", label: "Haiku", provider, status: "exhausted", reason: "quota exhausted: 0% left", quota: { resetsAt: reset } as unknown as BrainNode["quota"] }),
    ] });
    expect(items).toHaveLength(1);
    expect(items[0]!.sourceId).toBe("claude,claude-sonnet,claude-haiku");
    expect(items[0]!.detail).toMatch(/Affects Claude, Sonnet, Haiku/);
    expect(items[0]!.fixHint).toMatch(/resets/);
  });

  it("uses cause-matched executable and quota hints", () => {
    const provider = { label: "Claude", accent: "#D97757", provider: "Anthropic", initials: "C", logo: "claude" as const };
    const executable = build({ nodes: [node({ id: "claude-sonnet", label: "Sonnet", provider, status: "off", reason: "missing binary: claude" })] })[0]!;
    expect(executable.fixHint).toMatch(/executable/);
    const quota = build({ nodes: [node({ id: "codex", label: "Codex", status: "exhausted", reason: "quota exhausted: 0% left", quota: { resetsAt: NOW + 3_600_000 } as unknown as BrainNode["quota"] })] })[0]!;
    expect(quota.fixHint).toMatch(/resets/);
    expect(quota.fixHint).toMatch(/another worker/);
  });

  it("does not let the legacy claude-usage collector add a false Claude probe item", () => {
    // The live 2026-11-04 06:37 window showed Attention 6 before the Freebuff
    // read job. Persisted inputs: five numeric readings from the previous
    // session (Claude 5h/week, Codex, Antigravity, Groq), all older than the
    // two-hour stale threshold, plus the Claude no-data probe from 12:15.
    const saved = Date.parse("2026-11-04T12:15:52.744Z");
    const gauges = [
      gauge({ id: "claude-5h", label: "Claude 5h", savedAt: saved, pctLeft: 100 }),
      gauge({ id: "claude-week", label: "Claude week", savedAt: saved, pctLeft: 0 }),
      gauge({ id: "codex", label: "Codex", savedAt: saved, pctLeft: 10 }),
      gauge({ id: "antigravity", label: "Antigravity", savedAt: saved, pctLeft: 80 }),
      gauge({ id: "groq", label: "Groq", savedAt: saved, pctLeft: 60 }),
      gauge({ id: "zai", label: "Z.AI", savedAt: Date.parse("2026-11-04T12:17:26.090Z"), pctLeft: null }),
    ];
    const items = build({
      gauges,
      snaps: { "claude-usage": { source: "claude-usage", health: "no-data", at: saved, data: { reason: "probe ran, no data" } } },
      now: Date.parse("2026-11-04T20:37:00.000Z"),
    });
    expect(items).toHaveLength(5);
    expect(items.every((i) => i.kind === "stale")).toBe(true);
    expect(items.map((i) => i.id)).not.toContain("probe:claude-usage");
    const claude = items.filter((i) => i.id === "stale:claude-5h" || i.id === "stale:claude-week");
    expect(claude).toHaveLength(2);
    expect(claude.every((i) => !i.detail.includes("probe ran, no data"))).toBe(true);
  });

  it("shows a recovered malformed connector source once without implying the source app can load it", () => {
    const sourceWarning = "Recovered connector definitions from a malformed Claude config: C:/claude_desktop_config.json. Claude Desktop may not load this file; Cortex did not rewrite it.";
    const workers: WorkerInfo[] = ["claude-sonnet", "claude-haiku"].map((id) => ({
      id, label: id === "claude-sonnet" ? "Sonnet" : "Haiku", enabled: true,
      connectors: [
        { name: "Unreal MCP", power: "unreal", status: "editor offline", reason: "UnrealEditor is not running" },
        { name: "Blender MCP", power: "blender", status: "editor offline", reason: "Blender is not running", sourceWarning },
      ],
    }));
    const items = build({ workers });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "connector", severity: "degraded", title: "Blender MCP uses a recovered definition" });
    expect(items[0]!.detail).toMatch(/malformed Claude config/);
    expect(items[0]!.detail).toMatch(/Claude Desktop may not load/);
    expect(items[0]!.detail).toMatch(/Affects Sonnet, Haiku/);
    expect(items[0]!.fixHint).toMatch(/source JSON/);
    expect(items[0]!.fixHint).not.toMatch(/Start the editor/);
    expect(items[0]!.action).toEqual({ label: "Configure", target: "connector" });
  });

  it("keeps a stale Codex reading at its original capturedAt", () => {
    const captured = NOW - 16 * 3_600_000;
    const items = build({ gauges: [gauge({
      id: "codex", label: "Codex", savedAt: captured, age: "16h ago", stale: true,
      sub: "16h ago · stale", probeReason: "no quota windows",
    })] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "stale", severity: "degraded", title: "Codex reading is stale", detectedAt: captured });
    expect(items[0]!.detail).toMatch(/Last saved 16h ago/);
    expect(items[0]!.detail).toMatch(/no quota windows/);
  });

  describe("allow-list changed outside Settings", () => {
    const unapprovedItems = (unapproved: string[]) => build({ allowed: allowed({ commands: ["git status", ...unapproved], unapproved }) })
      .filter((i) => i.id === "allowed:unapproved");

    it("an unapproved command raises one action item that names it", () => {
      const items = unapprovedItems(["Tools/deploy.cmd"]);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        kind: "allowed", severity: "action", category: "Settings",
        title: "Allowed commands changed outside Settings", detail: "Tools/deploy.cmd",
        action: { label: "Review in Cortex settings", target: "allowed" },
        fixHint: "Save the list in Settings to approve it, or remove the commands.",
        fingerprint: "allowed|unapproved|Tools/deploy.cmd",
      });
      expect(unapprovedItems(["a.cmd", "b.cmd", "c.cmd", "d.cmd", "e.cmd"])[0]!.detail).toBe("a.cmd, b.cmd, c.cmd (+2)");
    });

    it("a second new command changes the fingerprint", () => {
      const one = unapprovedItems(["z.cmd"])[0]!;
      const two = unapprovedItems(["z.cmd", "a.cmd"])[0]!;
      expect(two.fingerprint).toBe("allowed|unapproved|a.cmd|z.cmd");
      expect(attentionBadgeCount([two], { "allowed:unapproved": one.fingerprint })).toBe(1);
    });

    it("no item when unapproved is empty", () => {
      expect(unapprovedItems([])).toHaveLength(0);
      expect(build({ allowed: allowed() }).some((i) => i.id === "allowed:unapproved")).toBe(false);
    });
  });
});

it("says once when Claude Code is too old for the newest models", () => {
  const cli = [{ id: "claude", installed: "2.1.341", latest: "2.1.354", updatable: true, updateAvailable: true, modelNote: "needs 2.1.354" }, { id: "codex", installed: "1.0.0", latest: "1.0.0", updatable: true, updateAvailable: false }];
  const items = attentionItems({ gauges: [], nodes: [], jobs: [], snaps: {}, cli, now: NOW });
  expect(items.map((i) => [i.id, i.detail])).toEqual([["update:models:claude", "needs 2.1.354"]]);
});

it("names the worker, not its id", () => {
  const items = attentionItems({ gauges: [], nodes: [], jobs: [job({ worker: "claude-sonnet", state: "no_output", startedAt: NOW - 9000, endedAt: NOW - 5000 })], snaps: {}, workers: [{ id: "claude-sonnet", label: "Claude Sonnet", enabled: true }] as WorkerInfo[], now: NOW });
  expect(items.map((i) => i.title)).toContain("Claude Sonnet returned no output");
});

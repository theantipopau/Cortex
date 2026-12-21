import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CortexActivityInfo } from "../cortexActivity";
import type { EngineInfo, Job, WorkerInfo } from "../api";
import { BrainView, armLabel, lastJobLabels, jobTentacles, taperPath } from "./BrainView";
import { buildBrain } from "./model";

const NOW = Date.parse("2026-11-03T12:00:00Z");
const eng: EngineInfo = { engine: "claude", auto: false, suggest: null };
const cortex: CortexActivityInfo = { state: "idle", label: "ready", open: 0, working: false };
const workers: WorkerInfo[] = [
  { id: "claude-sonnet", label: "Claude Sonnet", enabled: true, strengths: [] },
  { id: "claude-haiku", label: "Claude Haiku", enabled: true, strengths: [] },
  { id: "antigravity", label: "Antigravity", enabled: true, strengths: [] },
  { id: "local-llm", label: "Local LLM", enabled: false, strengths: [] },
  { id: "codex", label: "Codex", enabled: true, strengths: [] },
  { id: "copilot", label: "GitHub Copilot", enabled: true, strengths: [] },
  { id: "groq", label: "Groq", enabled: true, strengths: [], apiOnly: true },
  { id: "freebuff", label: "Freebuff", enabled: true, strengths: [] },
];
const model = buildBrain({ workers, jobs: [], snaps: {}, eng, cortex, now: NOW });
const noop = () => {};

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

function size(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}),
  } as DOMRect);
}

describe("Brain compact/full rendering", () => {
  // These check every agent's badge, so they show the offline ones too (3.2.1 hides them by default).
  beforeEach(() => localStorage.setItem("cortex.brain.hideUnused", "0"));
  afterEach(() => localStorage.removeItem("cortex.brain.hideUnused"));
  it("renders 56px badges, names, model tooltips and the collapsed legend below scale 1", async () => {
    size(729, 461);
    render(<BrainView model={model} core={{ engine: "Claude", model: "Opus 5.5", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    await waitFor(() => expect(document.querySelectorAll(".brain-compact")).toHaveLength(model.nodes.length));
    expect(document.querySelectorAll(".brain-card-bg")).toHaveLength(0);
    expect(document.querySelectorAll(".brain-compact-name")).toHaveLength(model.nodes.length);
    expect(document.querySelectorAll(".brain-arm")).toHaveLength(model.nodes.length);
    // 3.1.6 Orbit: the active engine is the core, so no node or arm is marked active.
    expect(document.querySelector(".brain-arm.is-active")).toBeNull();
    expect(document.querySelectorAll(".brain-arm.is-dim")).toHaveLength(0);
    expect(document.querySelectorAll(".brain-compact title")[0]?.textContent).toMatch(/· .+\n/);
    expect([...document.querySelectorAll(".brain-compact-name")].map((el) => el.textContent)).toEqual([
      // 3.1.6 Orbit: Claude (the active engine) is the core, not a node; the calm order is
      // most-used in 7 days, then by name (no jobs here, so alphabetical).
      "Antigravity", "Codex", "Copilot", "Freebuff", "Groq", "Haiku", "Local LLM", "Sonnet",
    ]);
    expect(document.querySelectorAll(".brain-ring-label")).toHaveLength(0);
    // 3.1.6 Orbit: the first node is now Antigravity (calm order); its tooltip still carries its model.
    expect(document.querySelector(".brain-compact title")?.textContent).toContain(model.nodes.find((n) => n.id === "antigravity")!.model);
    expect(screen.getByRole("button", { name: "Legend" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog", { name: "Status legend" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Legend" }));
    const legend = screen.getByRole("dialog", { name: "Status legend" });
    expect(legend).toBeInTheDocument();
    expect(legend).toHaveTextContent("fallback engines");
    expect(legend).toHaveTextContent("workers");
    expect(document.querySelector(".brain-canvas-wrap [role=dialog]")).toBeNull();
    expect(document.querySelector(".brain-legend")).toBeNull();
  });

  it("keeps compact badges at scale 1 or above", async () => {
    size(1002, 590);
    render(<BrainView model={model} core={{ engine: "Claude", model: "Opus 5.5", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    await waitFor(() => expect(document.querySelectorAll(".brain-compact")).toHaveLength(model.nodes.length));
    expect(document.querySelectorAll(".brain-card-bg")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Legend" })).toBeInTheDocument();
  });

  it("marks an idle worker with repeated no-output jobs as degraded instead of a green tick", async () => {
    size(1002, 590);
    const failed = (id: string, at: number) => ({ id, worker: "freebuff", mode: "read", task: "t", state: "no_output", startedAt: at, endedAt: at + 1000 }) as unknown as Job;
    const m = buildBrain({ workers, jobs: [failed("a", NOW - 9000), failed("b", NOW - 5000)], snaps: {}, eng, cortex, now: NOW });
    render(<BrainView model={m} core={{ engine: "Claude", model: "Opus 5.5", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    await waitFor(() => expect(document.querySelector('[data-node-id="freebuff"] .brain-badge-status')).not.toBeNull());
    expect(document.querySelector('[data-node-id="freebuff"] .brain-badge-status')!.classList.contains("degraded")).toBe(true);
    expect(document.querySelector('[data-node-id="codex"] .brain-badge-status')!.classList.contains("degraded")).toBe(false);
  });

  it("shortens the core model line while keeping the full model in its tooltip", async () => {
    size(1002, 590);
    render(<BrainView model={model} core={{ engine: "Freebuff", model: "DeepSeek V4.1 Flash", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    // 3.1.6 Orbit: the core shows the mark and one STATE · MODEL line; engine and full model move to its tooltip.
    await waitFor(() => expect(document.querySelector(".brain-core-state")).toHaveTextContent("READY · V4.1 FLASH"));
    expect(document.querySelector(".brain-core > title")).toHaveTextContent("Freebuff · DeepSeek V4.1 Flash");
  });

  it("shows the cooldown start and end on the node and in its details", async () => {
    size(1002, 590);
    const limited: Job = {
      id: "c001", worker: "groq", task: "t", mode: "read", state: "error", startedAt: NOW - 1000, endedAt: NOW,
      lastLine: "rate limited", unrestricted: false, cooldownStart: NOW - 60_000, cooldownUntil: NOW + 60_000,
    };
    const withCooldown = buildBrain({ workers, jobs: [limited], snaps: {}, eng, cortex, now: NOW });
    render(<BrainView model={withCooldown} core={{ engine: "Claude", model: "Opus 5.5", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    await waitFor(() => expect(document.querySelector('.brain-compact[data-node-id="groq"]')).not.toBeNull());
    const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(document.querySelector('.brain-compact[data-node-id="groq"] title')?.textContent).toContain(`cooldown ${clock(NOW - 60_000)}–${clock(NOW + 60_000)}`);
    fireEvent.click(document.querySelector('.brain-compact[data-node-id="groq"]')!);
    const drawer = screen.getByRole("complementary", { name: "Groq details" });
    expect(drawer).toHaveTextContent("Cooldown");
    expect(drawer).toHaveTextContent(`${clock(NOW - 60_000)} – ${clock(NOW + 60_000)}`);
  });
});

describe("haloShares", () => {
  it("splits today's recorded input tokens per worker and ignores older or unrecorded jobs", async () => {
    const { haloShares } = await import("./BrainView");
    const now = new Date(2026, 10, 11, 15).getTime();
    const j = (worker: string, tokens: number | undefined, at = now) => ({ id: worker + at, worker, state: "done", startedAt: at, endedAt: at, ...(tokens !== undefined ? { usage: { inputTokens: tokens } } : {}) }) as never;
    const s = haloShares([j("claude-sonnet", 3_000_000), j("copilot", 1_000_000), j("freebuff", undefined), j("claude-sonnet", 9e9, now - 2 * 86_400_000)], now);
    expect(s).toEqual({ "claude-sonnet": 0.75, copilot: 0.25 });
  });
});

describe("unused agents", () => {
  // 3.2.1 spec change (Alex, 21 Dec): offline and unconnected agents are hidden by default and come back when they get a job.
  it("hides agents that are off by default, with a remembered Show all toggle", async () => {
    localStorage.removeItem("cortex.brain.hideUnused");
    const { container } = render(<BrainView model={model} core={{ engine: "Claude", model: "Opus", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} jobs={[]} />);
    expect(container.querySelector('[data-node-id="local-llm"].brain-node')).toBeNull();
    const shown = container.querySelectorAll(".brain-node").length;
    fireEvent.click(screen.getByRole("button", { name: /^Show all/ }));
    expect(container.querySelectorAll(".brain-node").length).toBeGreaterThan(shown);
    expect(localStorage.getItem("cortex.brain.hideUnused")).toBe("0");
    localStorage.removeItem("cortex.brain.hideUnused");
  });
  it("shows an off agent again while it has a running job", () => {
    localStorage.removeItem("cortex.brain.hideUnused");
    const jobs = [{ id: "j1", worker: "local-llm", task: "x", mode: "read", state: "running", startedAt: NOW - 1000, lastLine: "", unrestricted: false }] as Job[];
    const { container } = render(<BrainView model={model} core={{ engine: "Claude", model: "Opus", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} jobs={jobs} />);
    expect(container.querySelector('[data-node-id="local-llm"].brain-node')).not.toBeNull();
  });
});

describe("job tentacles", () => {
  const job = (id: string, state: string, startedAt: number, worker = "codex") => ({ id, worker, task: `task ${id}`, mode: "read", state, startedAt, endedAt: state === "running" ? undefined : startedAt + 1, lastLine: "", unrestricted: false }) as Job;
  it("keeps running jobs first, then the newest finished ones today, at most five", () => {
    const jobs = [job("a", "done", NOW - 5000), job("b", "running", NOW - 9000), job("c", "error", NOW - 3000), job("d", "done", NOW - 2000),
      job("e", "done", NOW - 1000), job("f", "done", NOW - 500), job("old", "done", NOW - 2 * 86_400_000), job("x", "running", NOW, "groq")];
    const t = jobTentacles(jobs, "codex", NOW);
    expect(t.shown.map((j) => j.id)).toEqual(["b", "f", "e", "d", "c"]);
    expect(t.more).toBe(1);
  });
  it("draws one tentacle per job off its agent and opens the job on click", () => {
    size(1366, 768);
    const onOpenJob = vi.fn();
    const jobs = Array.from({ length: 7 }, (_, i) => job(`j${i}`, i < 2 ? "running" : "done", NOW - i * 1000));
    const { container } = render(<BrainView model={model} core={{ engine: "Claude", model: "Opus", status: "READY" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={onOpenJob} jobs={jobs} />);
    const t = container.querySelectorAll('.brain-job[data-worker="codex"]');
    expect(t).toHaveLength(5);
    expect(container.querySelectorAll(".brain-job.is-running")).toHaveLength(2);
    expect(container.querySelector('.brain-job-more[data-worker="codex"]')).toHaveTextContent("+2");
    fireEvent.click(t[0]!);
    expect(onOpenJob).toHaveBeenCalledWith("j0");
  });
});

describe("brain motion (3.1.2)", () => {
  it("draws a tentacle as a closed shape that is wider at the core", () => {
    const d = taperPath({ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, 10, 2, 2);
    expect(d).toMatch(/^M .* Z$/);
    const ys = d.replace(/[MLZ]/g, " ").trim().split(/\s+/).map(Number).filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys.slice(0, 1)) - Math.min(...ys.slice(-1))).toBeCloseTo(10);
  });

  it("ripples the core once per chat message, with no idle sparks or tentacle sway (3.1.6 spec drops them)", () => {
    const core = { engine: "Claude", model: "Opus", status: "READY" };
    const view = render(<BrainView model={model} core={core} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} ping={0} />);
    expect(view.container.querySelectorAll(".brain-core-ping")).toHaveLength(0);
    expect(view.container.querySelector(".brain-sparks")).toBeNull();
    expect(view.container.querySelector(".brain-arm-body animate")).toBeNull();
    expect(view.container.querySelectorAll(".brain-arm-body").length).toBeGreaterThan(0);
    view.rerender(<BrainView model={model} core={core} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} ping={1} />);
    expect(view.container.querySelectorAll(".brain-core-ping")).toHaveLength(2);
    view.rerender(<BrainView model={model} core={core} now={NOW} reducedMotion onStartJob={noop} onTerminal={noop} onOpenJob={noop} ping={1} />);
    expect(view.container.querySelector(".brain-sparks")).toBeNull();
    expect(view.container.querySelector(".brain-arm-body animate")).toBeNull();
  });
});

describe("the Cortex core (Orbit)", () => {
  const sub = (id: string, finished = false) => ({ id, type: "general-purpose", description: `task ${id}`, finished, at: NOW - 1000 });
  it("shows the mark and one STATE · MODEL line", () => {
    const { container } = render(<BrainView model={model} core={{ engine: "Claude", model: "Opus 5.5", status: "DELEGATING" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    const core = container.querySelector(".brain-core")!;
    expect(core.querySelector("svg[data-variant] [data-part='core']")).not.toBeNull();
    // The state line is drawn after the arms (its own group), so no arm strikes through it.
    expect(container.querySelector(".brain-core-caption .brain-core-state")).toHaveTextContent(/^DELEGATING · OPUS/);
    const order = [...container.querySelectorAll(".brain-arm, .brain-core-caption")].map((el) => el.classList.contains("brain-core-caption"));
    expect(order[order.length - 1]).toBe(true);
    expect(core.querySelector(".brain-core-ring")).not.toBeNull();
  });

  it("counts Cortex's subagents on the core instead of drawing branches", () => {
    const { container } = render(<BrainView model={model} core={{ engine: "Claude", model: "Opus 5.5", status: "DELEGATING" }} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} subagents={[sub("a"), sub("b"), sub("c", true)]} />);
    expect(container.querySelector(".brain-core-subagents")).toHaveTextContent("2 subagents");
    expect(container.querySelector(".brain-branch, .brain-subagent")).toBeNull();
  });

  it("a ping still adds a ripple", () => {
    const core = { engine: "Claude", model: "Opus 5.5", status: "READY" };
    const view = render(<BrainView model={model} core={core} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} ping={0} />);
    expect(view.container.querySelectorAll(".brain-core-ping")).toHaveLength(0);
    view.rerender(<BrainView model={model} core={core} now={NOW} onStartJob={noop} onTerminal={noop} onOpenJob={noop} ping={1} />);
    expect(view.container.querySelectorAll(".brain-core-ping").length).toBeGreaterThan(0);
  });
});

describe("arms, pulses and labels (Orbit)", () => {
  const run = (id: string, task: string, startedAt: number, over: Partial<Job> = {}): Job =>
    ({ id, worker: "codex", task, mode: "edit", state: "running", startedAt, lastLine: "", unrestricted: false, ...over }) as Job;
  const core = { engine: "Claude", model: "Opus 5.5", status: "DELEGATING" };
  const draw = (jobs: Job[]) => {
    size(1920, 1080);
    const m = buildBrain({ workers, jobs, snaps: {}, eng, cortex, now: NOW });
    return render(<BrainView model={m} core={core} now={NOW} jobs={jobs} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
  };

  it("with nothing running, an arm shows its agent's last job and result; a running job anywhere hides them", () => {
    const old = run("a", "Fix the login bug", NOW - 9_000_000, { state: "done", endedAt: NOW - 3 * 3_600_000 });
    const failed = run("b", "Port the tests", NOW - 7_300_000, { state: "error", endedAt: NOW - 2 * 3_600_000 });
    expect(lastJobLabels([old], "codex", NOW)).toMatchObject({ bad: false, tries: ["Done · Fix the login bug · 3h", "Done · Fix the login… · 3h", "Done · 3h"] });
    expect(lastJobLabels([old, failed], "codex", NOW)).toMatchObject({ bad: true });
    expect(lastJobLabels([old], "groq", NOW)).toBeNull();
    expect(draw([old]).container.querySelector(".brain-arm-label.is-last")?.textContent).toMatch(/^Done/);
    expect(lastJobLabels([old, run("c", "x", NOW)], "codex", NOW)).toBeNull();
  });

  it("the Legend closes on Escape and on a press outside it", () => {
    const v = draw([]);
    const btn = screen.getByRole("button", { name: "Legend" });
    const legend = () => screen.queryByRole("dialog", { name: "Status legend" });
    fireEvent.click(btn);
    expect(legend()).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(legend()).not.toBeInTheDocument();
    fireEvent.click(btn);
    fireEvent.mouseDown(v.container.querySelector(".brain-canvas-wrap")!);
    expect(legend()).not.toBeInTheDocument();
  });

  it("armLabel: one job is its task and running time; long tasks are cut on a word", () => {
    expect(armLabel([run("a", "Fix the login bug", NOW - 3 * 60_000)], NOW)).toBe("Fix the login bug · 3m");
    const long = armLabel([run("a", "Refactor the whole settings panel so every tab loads lazily", NOW - 60_000)], NOW);
    expect(long).toBe("Refactor the whole settings… · 1m");
    expect(long.split(" · ")[0]!.length).toBeLessThanOrEqual(32);
  });

  it("armLabel: a cut just before a space keeps the whole last word", () => {
    // 32 characters end exactly at "contract", the next character is a space.
    expect(armLabel([run("a", "Review the API contract and edge cases in shadow.rs", NOW - 60_000)], NOW)).toBe("Review the API contract and edge… · 1m");
  });

  it("armLabel: two or more jobs are counted, with the newest task", () => {
    expect(armLabel([run("a", "Old task", NOW - 600_000), run("b", "Write the release notes for 3.1.6 today", NOW - 60_000)], NOW))
      .toBe("2 jobs · Write the release notes…");
  });

  it("one running job: one arm, one pulse, its label, and the routing reason as the arm tooltip", () => {
    const { container } = draw([run("j1", "Fix the login bug", NOW - 3 * 60_000, { reason: "best at TypeScript" } as Partial<Job>)]);
    const arms = container.querySelectorAll(".brain-arm[data-node-id='codex']");
    expect(arms).toHaveLength(1);
    expect(arms[0]!.querySelectorAll(".brain-pulse")).toHaveLength(1);
    expect(arms[0]!.querySelector(".brain-arm-label")).toHaveTextContent("Fix the login bug · 3m");
    expect(arms[0]!.querySelector(":scope > title")?.textContent).toContain("best at TypeScript");
    expect(container.querySelector(".brain-reason, .brain-reason-banner")).toBeNull();
  });

  it("two jobs on one worker: one arm, a counted label, two pulses", () => {
    const { container } = draw([run("j1", "First", NOW - 300_000), run("j2", "Second job", NOW - 60_000)]);
    const arms = container.querySelectorAll(".brain-arm[data-node-id='codex']");
    expect(arms).toHaveLength(1);
    expect(arms[0]!.querySelector(".brain-arm-label")).toHaveTextContent(/^2 jobs · Second job$/);
    expect(arms[0]!.querySelectorAll(".brain-pulse")).toHaveLength(2);
    expect(container.querySelectorAll(".brain-arm-label")).toHaveLength(1);
  });

  it("shows no history fans, '+N earlier' or bare counts", () => {
    const done = (id: string, at: number): Job => run(id, `done ${id}`, at, { state: "done", endedAt: at + 1000 } as Partial<Job>);
    const { container } = draw([run("j1", "Live", NOW - 60_000), ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => done(`d${i}`, NOW - i * 120_000))]);
    expect(container.querySelector(".brain-branch")).toBeNull();
    const texts = [...container.querySelectorAll("text, span, strong, em")].map((el) => el.textContent?.trim() ?? "");
    expect(texts.filter((t) => /\+\d+ earlier|^×\d+$/.test(t))).toEqual([]);
  });

  it("fixes the orbit order when the Brain opens: most-used first, later jobs do not reshuffle", () => {
    const busy = [1, 2, 3].map((i) => run(`g${i}`, "x", NOW - i * 3600_000, { worker: "groq", state: "done", endedAt: NOW - i * 3600_000 + 1 } as Partial<Job>));
    const m = buildBrain({ workers, jobs: busy, snaps: {}, eng, cortex, now: NOW });
    const view = render(<BrainView model={m} core={core} now={NOW} jobs={busy} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    const names = () => [...view.container.querySelectorAll(".brain-compact-name")].map((el) => el.textContent);
    expect(names()[0]).toBe("Groq");
    const first = names();
    const later = [...busy, ...[1, 2, 3, 4, 5].map((i) => run(`c${i}`, "y", NOW - i * 60_000, { state: "done", endedAt: NOW } as Partial<Job>))];
    view.rerender(<BrainView model={buildBrain({ workers, jobs: later, snaps: {}, eng, cortex, now: NOW })} core={core} now={NOW} jobs={later} onStartJob={noop} onTerminal={noop} onOpenJob={noop} />);
    expect(names()).toEqual(first);
  });
});

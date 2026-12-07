import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CortexActivityInfo } from "../cortexActivity";
import type { EngineInfo, Job, WorkerInfo } from "../api";
import { BrainView } from "./BrainView";
import { buildBrain } from "./model";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const eng: EngineInfo = { engine: "claude", auto: false, suggest: null };
const cortex: CortexActivityInfo = { state: "idle", label: "ready", open: 0, working: false };
const workers: WorkerInfo[] = [
  { id: "codex", label: "Codex", enabled: true, strengths: [] },
  { id: "copilot", label: "GitHub Copilot", enabled: true, strengths: [] },
  { id: "groq", label: "Groq", enabled: true, strengths: [], apiOnly: true },
];
const job = (id: string, over: Partial<Job> = {}): Job =>
  ({ id, worker: "codex", task: `task ${id}`, mode: "edit", state: "done", startedAt: NOW - 3600_000, endedAt: NOW - 3500_000, lastLine: "", unrestricted: false, ...over }) as Job;
const jobs: Job[] = [
  job("live", { state: "running", task: "Fix the login bug", startedAt: NOW - 120_000, endedAt: undefined, reason: "best at TypeScript" } as Partial<Job>),
  ...Array.from({ length: 12 }, (_, i) => job(`d${i}`, { startedAt: NOW - (i + 2) * 3600_000, endedAt: NOW - (i + 2) * 3600_000 + 60_000 })),
];
const core = { engine: "Claude", model: "Opus 5.5", status: "DELEGATING", contextTokens: 84_000 };
const noop = () => {};

beforeAll(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });

function draw(readOnly = false, handlers: { onStartJob?: (id: string) => void; onOpenCortex?: () => void } = {}) {
  const model = buildBrain({ workers, jobs, snaps: {}, eng, cortex, now: NOW });
  return render(<BrainView model={model} core={core} now={NOW} jobs={jobs} readOnly={readOnly} onStartJob={handlers.onStartJob ?? noop} onTerminal={noop} onOpenJob={noop} onOpenCortex={handlers.onOpenCortex ?? noop} />);
}

describe("Brain panels (Orbit)", () => {
  it("clicking a worker opens its panel: state, current job, last 10 jobs, quota, model, routing reason and actions", () => {
    const onStartJob = vi.fn();
    const { container } = draw(false, { onStartJob });
    fireEvent.click(container.querySelector(".brain-node[data-node-id='codex']")!);
    const panel = screen.getByRole("complementary", { name: "Codex details" });
    expect(panel.querySelector(".brain-drawer-status")).toHaveTextContent(/^Running/);
    const current = within(panel).getByRole("region", { name: "Current jobs" });
    expect(within(current).getAllByRole("button")).toHaveLength(1);
    expect(within(current).getByRole("button")).toHaveTextContent("Fix the login bug");
    const last = within(panel).getByRole("region", { name: "Last 10 jobs" });
    expect(within(last).getAllByRole("button")).toHaveLength(10);
    expect(within(panel).getByText("Quota")).toBeInTheDocument();
    expect(within(panel).getByText("Model")).toBeInTheDocument();
    expect(within(panel).getByText("best at TypeScript")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: /Start job here/ }));
    expect(onStartJob).toHaveBeenCalledWith("codex");
    expect(within(panel).getByRole("button", { name: /Open terminal/ })).toBeInTheDocument();
  });

  it("clicking the core opens Cortex's own panel: engine, context meter, run state", () => {
    const onOpenCortex = vi.fn();
    const { container } = draw(false, { onOpenCortex });
    fireEvent.click(container.querySelector(".brain-core")!);
    expect(onOpenCortex).not.toHaveBeenCalled();
    const panel = screen.getByRole("complementary", { name: "Cortex details" });
    expect(within(panel).getByText("Claude")).toBeInTheDocument();
    expect(within(panel).getByText("Opus 5.5")).toBeInTheDocument();
    expect(within(panel).getByText("DELEGATING")).toBeInTheDocument();
    expect(panel.querySelector("meter")).toHaveAttribute("value", "84000");
    fireEvent.click(within(panel).getByRole("button", { name: /Open chat/ }));
    expect(onOpenCortex).toHaveBeenCalledTimes(1);
  });

  it("readOnly (the wall) renders no panel and no click targets", () => {
    const { container } = draw(true);
    expect(container.querySelector(".brain-node[role='button'], .brain-core[role='button'], .brain-node[tabindex]")).toBeNull();
    fireEvent.click(container.querySelector(".brain-node[data-node-id='codex']")!);
    fireEvent.click(container.querySelector(".brain-core")!);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("has no routing banner", () => {
    const { container } = draw();
    expect(container.querySelector(".brain-reason-banner, .brain-reason")).toBeNull();
  });
});

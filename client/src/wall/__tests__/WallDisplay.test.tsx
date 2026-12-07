import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CortexWallApi } from "../wall-api";
import { WallDisplay, WallRoot } from "../WallDisplay";
import { acceptWallState } from "../wall-state";
import type { WallState } from "../wall-types";
import { attention, denseJobs, NOW, telemetry, wallState, wallTasks, workers } from "./fixtures";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  document.documentElement.style.removeProperty("--wall-text-scale");
  delete window.cortexWall;
});
function size(width = 1500, height = 800) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}),
  } as DOMRect);
}

describe("wall display", () => {
  it("uses the required empty states instead of inventing values", () => {
    size();
    render(<WallDisplay state={wallState({ telemetry: null, attention: attention({ counts: { active: 0, acknowledged: 0, resolved: 0 }, items: [] }) })} now={NOW} />);
    expect(screen.getAllByText("No active jobs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("No plan loaded").length).toBeGreaterThan(0);
    expect(screen.getByText("No recorded usage")).toBeInTheDocument();
    expect(screen.getByText("No activity recorded")).toBeInTheDocument();
  });

  it("renders active jobs, five Attention items, 30 events and only the two-hour timeline", () => {
    size();
    const items = Array.from({ length: 5 }, (_, i) => ({
      id: `a${i}`, kind: "worker" as const, category: "connectivity", severity: "degraded" as const,
      title: `Attention item ${i}`, detail: "Recorded detail for this wall item.", sourceId: "codex",
      detectedAt: NOW - i * 1000, updatedAt: NOW - i * 1000,
    }));
    const state = wallState({ jobs: denseJobs, attention: attention({ counts: { active: 5, acknowledged: 0, resolved: 0 }, items }) });
    const view = render(<WallDisplay state={state} now={NOW} />);
    expect(screen.getByText("Activity")).toBeInTheDocument();
    expect(view.container.querySelectorAll(".wall-activity li")).toHaveLength(30);
    expect(view.container.querySelectorAll(".wall-attention-list li")).toHaveLength(5);
    expect(view.container.querySelector(".wall-gantt")).not.toBeNull();
    expect(view.container.querySelector(".wall-gantt")).not.toHaveTextContent("Old job outside the two-hour window");
    expect(view.container.querySelectorAll(".wall-gantt-row")).toHaveLength(2);
    expect(screen.getByText("Last 2 hours")).toBeInTheDocument();
    expect(screen.getByText("last 30 minutes · 5 s samples")).toBeInTheDocument();
    expect(screen.getByText(/No progress percentage is inferred/)).toBeInTheDocument();
    expect(screen.getAllByTitle(/very long task title/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Unreal: editor offline/)).toBeInTheDocument();
  });

  it("shows an exhausted worker and keeps the wall Brain read-only", async () => {
    size();
    const state = wallState({
      snaps: { ...wallState().snaps, "codex-usage": { source: "codex-usage", health: "ok", at: NOW, data: { windows: [{ label: "Codex · week", percentUsed: 100 }] } } },
    });
    const view = render(<WallDisplay state={state} now={NOW} />);
    await waitFor(() => expect(view.container.querySelector('.brain-compact[data-node-id="codex"]')).not.toBeNull());
    expect(view.container.querySelector('.brain-compact[data-node-id="codex"]')).toHaveClass("status-exhausted");
    fireEvent.click(view.container.querySelector('.brain-compact[data-node-id="codex"]')!);
    expect(screen.queryByRole("complementary", { name: /Codex details/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start job/ })).not.toBeInTheDocument();
  });

  it("projects task counts and blocked reasons without offering wall actions", () => {
    size();
    const view = render(<WallDisplay state={wallState({ tasks: wallTasks() })} now={NOW} />);
    expect(screen.getByRole("region", { name: "Task board" })).toBeInTheDocument();
    expect(screen.getAllByText("Wire the wall task projection").length).toBeGreaterThan(0);
    expect(screen.getByText("Waiting on the release checklist")).toBeInTheDocument();
    expect(view.container.textContent).toContain("3 of 8 tasks complete");
    expect(screen.queryByRole("button", { name: /accept|archive|new task|start/i })).not.toBeInTheDocument();
  });

  it("names unavailable metrics with their collector reason", () => {
    size();
    const broken = {
      ...telemetry,
      gpu: {
        ...telemetry.gpu,
        utilization: { value: null, reason: "Windows GPU Engine counters are unavailable." },
        health: "unavailable" as const, reason: "Windows GPU Engine counters are unavailable.",
      },
    };
    render(<WallDisplay state={wallState({ telemetry: broken })} now={NOW} />);
    expect(screen.getByText("Metric unavailable")).toBeInTheDocument();
    expect(screen.getAllByText(/Windows GPU Engine counters are unavailable/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("CPU").length).toBeGreaterThan(0);
  });

  it("applies text scale, reduced motion, hidden pausing and idle dimming classes", () => {
    size();
    const view = render(<WallDisplay state={wallState({ jobs: denseJobs })} now={NOW} textScale={1.5} reducedMotion dim hidden />);
    const shell = view.container.querySelector(".wall-shell")!;
    expect(shell).toHaveClass("is-reduced", "is-dim", "is-hidden");
    expect(shell).toHaveAttribute("data-hidden", "true");
    expect(document.documentElement.style.getPropertyValue("--wall-text-scale")).toBe("1.5");
  });
});

describe("wall lifecycle", () => {
  it("subscribes before hydrating and ignores a stale hydrate response", async () => {
    size();
    let emit: ((payload: WallState) => void) | null = null;
    let resolveHydrate: (payload: WallState | null) => void = () => {};
    const wall = {
      ready: vi.fn(async () => ({ ok: true, displayId: "2", windowed: false, scaleFactor: 1 })),
      hydrate: vi.fn(() => new Promise<WallState | null>((resolve) => { resolveHydrate = resolve; })),
      close: vi.fn(async () => ({})),
      onState: vi.fn((cb: (payload: WallState) => void) => { emit = cb; return () => {}; }),
      onPrefs: vi.fn(() => () => {}),
      onConnection: vi.fn(() => () => {}),
      channels: [],
    } satisfies CortexWallApi;
    window.cortexWall = wall;
    const newer = wallState({ revision: 9, project: { project: { id: "new", name: "Newer state" }, panes: [] } });
    const older = wallState({ revision: 8, project: { project: { id: "old", name: "Stale hydrate" }, panes: [] } });
    render(<WallRoot />);
    await waitFor(() => expect(wall.hydrate).toHaveBeenCalled());
    act(() => emit?.(newer));
    await waitFor(() => expect(screen.getByText("Newer state")).toBeInTheDocument());
    await act(async () => { resolveHydrate(older); await Promise.resolve(); });
    expect(screen.getByText("Newer state")).toBeInTheDocument();
    expect(screen.queryByText("Stale hydrate")).not.toBeInTheDocument();
    expect(wall.onState.mock.invocationCallOrder[0]).toBeLessThan(wall.hydrate.mock.invocationCallOrder[0]!);
  });

  it("closes only the wall on Escape", async () => {
    size();
    const close = vi.fn(async () => ({}));
    window.cortexWall = {
      ready: vi.fn(async () => ({ ok: true, displayId: "2", windowed: false, scaleFactor: 1 })),
      hydrate: vi.fn(async () => wallState({ revision: 10 })),
      close,
      onState: vi.fn(() => () => {}), onPrefs: vi.fn(() => () => {}), onConnection: vi.fn(() => () => {}),
      channels: [],
    } satisfies CortexWallApi;
    render(<WallRoot />);
    await waitFor(() => expect(screen.getByText("SampleProject")).toBeInTheDocument());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("does not let an older revision replace the current projection", () => {
    const current = wallState({ revision: 4 });
    expect(acceptWallState(current, wallState({ revision: 3 }))).toBe(current);
    expect(acceptWallState(current, wallState({ revision: 5 }))?.revision).toBe(5);
  });

  it("keeps the shared worker list and its connector state available to the wall", () => {
    expect(workers.find((w) => w.id === "codex")?.connectors?.[0]?.status).toBe("editor offline");
    expect(wallState().workers).toHaveLength(3);
  });
});

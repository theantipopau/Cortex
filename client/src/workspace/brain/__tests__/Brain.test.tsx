import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, renderHook } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Brain } from "../Brain";
import { createActivity, useActivity } from "../activity";
import type { PaneInfo } from "../../api";

const panes: PaneInfo[] = [
  { paneId: "adv", workerId: "adv", label: "Cortex", kind: "advisor" },
  { paneId: "s", workerId: "claude-sonnet", label: "Claude Sonnet", kind: "worker" },
  { paneId: "f", workerId: "freebuff", label: "Freebuff", kind: "worker" },
];
const workers = [
  { id: "claude-sonnet", label: "Claude Sonnet", enabled: true }, { id: "freebuff", label: "Freebuff", enabled: true },
  { id: "codex", label: "Codex", enabled: false }, { id: "local-llm", label: "Local LLM", enabled: false },
];
const NOW = 100_000;
const base = { panes, workers, states: { adv: "running", s: "running", f: "exited" }, activity: {}, now: NOW, onSelect: () => {} };
const node = (name: string) => screen.getByRole("button", { name: new RegExp(name) });

afterEach(() => vi.useRealTimers());

describe("Brain", () => {
  it("renders Cortex core plus one node per enabled worker and a greyed node per disabled worker", () => {
    render(<Brain {...base} />);
    expect(screen.getByText(/Cortex · ready/)).toBeInTheDocument();
    expect(document.querySelectorAll(".ws-node")).toHaveLength(4);
    expect(node("Claude Sonnet")).toBeInTheDocument();
    expect(node("Codex")).toHaveClass("off");
    expect(node("Local LLM")).toHaveClass("off");
  });
  it("a worker without a pane is idle (available), not off; only disabled workers are off", async () => {
    const onSelect = vi.fn();
    render(<Brain {...base} panes={[panes[0]!]} states={{ adv: "running" }} onSelect={onSelect} />);
    expect(node("Claude Sonnet")).toHaveClass("idle");
    expect(node("Claude Sonnet")).toHaveTextContent("idle");
    expect(node("Codex")).toHaveClass("off");
    await userEvent.click(node("Claude Sonnet"));
    expect(onSelect).toHaveBeenLastCalledWith("claude-sonnet");
    onSelect.mockClear();
    await userEvent.click(node("Codex"));
    expect(onSelect).not.toHaveBeenCalled();
  });
  it("a worker without a pane still shows working from its jobs", () => {
    const j = { id: "aaaa", worker: "claude-sonnet", task: "t", mode: "read", state: "running" as const, startedAt: 1, lastLine: "", unrestricted: false };
    render(<Brain {...base} panes={[panes[0]!]} states={{ adv: "running" }} jobs={[j]} />);
    expect(node("Claude Sonnet")).toHaveClass("working");
  });
  it("a node's colour class follows its state", () => {
    render(<Brain {...base} />);
    expect(node("Claude Sonnet")).toHaveClass("idle");
    expect(node("Freebuff")).toHaveClass("exited");
  });
  it("raw pane output no longer pulses a worker node or its stem (idle TUIs redraw)", () => {
    render(<Brain {...base} activity={{ s: { lastLine: "x", lastAt: NOW - 1000 } }} />);
    expect(node("Claude Sonnet")).not.toHaveClass("pulse");
    expect(document.querySelectorAll(".ws-stem.pulse")).toHaveLength(0);
    expect(document.querySelectorAll(".ws-packet")).toHaveLength(0);
  });
  it("shows working when the cortex pane is pulsing", () => {
    render(<Brain {...base} activity={{ adv: { lastLine: "x", lastAt: NOW - 100 } }} />);
    expect(screen.getByText(/Cortex · working/)).toBeInTheDocument();
  });
  it("tooltip opens above a node in the lower half, below a node in the upper half", async () => {
    render(<Brain {...base} />);
    await userEvent.hover(node("Claude Sonnet"));
    expect(screen.getByRole("tooltip")).not.toHaveClass("ws-tip-up");
    await userEvent.unhover(node("Claude Sonnet"));
    await userEvent.hover(node("Freebuff"));
    expect(screen.getByRole("tooltip")).toHaveClass("ws-tip-up");
  });
  it("hovering a node shows '<label>: <lastLine>'", async () => {
    render(<Brain {...base} activity={{ s: { lastLine: "compiling", lastAt: NOW } }} />);
    await userEvent.hover(node("Claude Sonnet"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Claude Sonnet: compiling");
  });
  it("shows a worker's quota percentage on the node and in its detail tooltip", async () => {
    render(<Brain {...base} quota={{ "claude-sonnet": 82.6 }} />);
    expect(node("Claude Sonnet")).toHaveTextContent("idle · 83%");
    await userEvent.hover(node("Claude Sonnet"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("quota 83% used");
  });
  it("clicking a node calls onSelect with its paneId; the core selects the cortex pane", async () => {
    const onSelect = vi.fn();
    render(<Brain {...base} onSelect={onSelect} />);
    await userEvent.click(node("Freebuff"));
    expect(onSelect).toHaveBeenLastCalledWith("f");
    await userEvent.click(screen.getByRole("button", { name: /Cortex core/ }));
    expect(onSelect).toHaveBeenLastCalledWith("adv");
  });
  it("100 data events in one tick cause at most one render", () => {
    vi.useFakeTimers();
    const a = createActivity();
    let renders = 0;
    renderHook(() => { renders++; return useActivity(a); });
    const before = renders;
    act(() => { for (let i = 0; i < 100; i++) a.onData("s", `line ${i}\n`); });
    expect(renders).toBe(before);
    act(() => { vi.advanceTimersByTime(300); });
    expect(renders - before).toBe(1);
  });
  describe("jobs", () => {
    const j = (o = {}) => ({ id: "aaaa", worker: "claude-sonnet", task: "refactor foo\nmore", mode: "read", state: "running" as const, startedAt: 1, lastLine: "editing foo.ts", unrestricted: false, ...o });
    it("a running job draws an active link to its worker and the hover shows the task and last line", async () => {
      render(<Brain {...base} jobs={[j()]} />);
      expect(document.querySelectorAll(".ws-stem.job-active")).toHaveLength(1);
      expect(document.querySelectorAll(".ws-stem.job-active .ws-packet")).toHaveLength(1);
      await userEvent.hover(node("Claude Sonnet"));
      expect(screen.getByRole("tooltip")).toHaveTextContent("Claude Sonnet: refactor foo — editing foo.ts");
    });
    it("a worker with a queued job shows queued and no active link", () => {
      render(<Brain {...base} jobs={[j({ state: "queued" })]} />);
      expect(document.querySelectorAll(".ws-stem.job-active")).toHaveLength(0);
      expect(node("Claude Sonnet")).toHaveClass("queued");
      expect(node("Claude Sonnet")).toHaveTextContent("queued");
      expect(node("Freebuff")).not.toHaveTextContent("queued");
    });
    it("worker states: working with a running job, queued with only queued, idle with a running pane and no job, else the pane state", () => {
      render(<Brain {...base} jobs={[j(), j({ id: "bbbb", state: "queued" })]} />);
      expect(node("Claude Sonnet")).toHaveClass("working");
      expect(node("Claude Sonnet")).toHaveClass("pulse");
      expect(node("Claude Sonnet")).toHaveTextContent("working");
      expect(node("Freebuff")).toHaveTextContent("exited");
      expect(node("Codex")).toHaveTextContent("off");
    });
    it("a worker whose pane is not running keeps its pane state even with no job; starting stays starting", () => {
      render(<Brain {...base} states={{ adv: "running", s: "starting", f: "running" }} />);
      expect(node("Claude Sonnet")).toHaveTextContent("starting");
      expect(node("Freebuff")).toHaveTextContent("idle");
    });
    it("delegating wins over working on the core", () => {
      render(<Brain {...base} activity={{ adv: { lastLine: "x", lastAt: NOW - 100 } }} jobs={[j({ state: "queued" })]} />);
      expect(screen.getByText(/Cortex . delegating \(1\)/)).toBeInTheDocument();
    });
    it("core status says delegating (N) for queued and running jobs, idle again when finished", () => {
      const { rerender } = render(<Brain {...base} jobs={[j(), j({ id: "bbbb", state: "queued" }), j({ id: "cccc", state: "done" })]} />);
      expect(screen.getByText(/Cortex . delegating \(2\)/)).toBeInTheDocument();
      rerender(<Brain {...base} jobs={[j({ state: "done" })]} />);
      expect(screen.getByText(/Cortex .{1,3} ready/)).toBeInTheDocument();
    });
    it("finished jobs draw nothing", () => {
      render(<Brain {...base} jobs={[j({ state: "done" })]} />);
      expect(document.querySelectorAll(".ws-stem.job-active")).toHaveLength(0);
    });
  });
  describe("Freebuff job branches", () => {
    const fj = (id: string, model: string | undefined, task: string) => ({ id, worker: "freebuff", task, mode: "read", state: "running" as const, startedAt: 1, lastLine: "", unrestricted: true, ...(model ? { model } : {}) });
    it("one running job keeps a single node; the model is in the tooltip, not the pill (it clipped)", async () => {
      render(<Brain {...base} jobs={[fj("a", "DeepSeek V4.1 Flash", "TASK\nfix bug")]} />);
      expect(document.querySelectorAll(".ws-sub")).toHaveLength(0);
      expect(node("Freebuff")).not.toHaveTextContent("DeepSeek");
      await userEvent.hover(node("Freebuff"));
      expect(screen.getByRole("tooltip")).toHaveTextContent("DeepSeek V4.1 Flash: fix bug");
    });
    it("2+ running jobs split into one sub-node each with model short name and task, full text on hover", async () => {
      render(<Brain {...base} jobs={[fj("a", "MiMo 2.6 Pro", "think hard"), fj("b", "GLM 5.3 Flash", "TASK\nquick edit"), { ...fj("c", undefined, "done one"), state: "done" as const }]} />);
      const subs = document.querySelectorAll(".ws-sub");
      expect(subs).toHaveLength(2);
      expect(subs[0]).toHaveTextContent("MiMo Pro: think hard");
      expect(subs[1]).toHaveTextContent("GLM Flash: quick edit");
      expect(document.querySelectorAll(".ws-stem.job-active line")).toHaveLength(3); // freebuff stem + 2 branches
      await userEvent.hover(subs[1] as Element);
      expect(screen.getByRole("tooltip")).toHaveTextContent("GLM 5.3 Flash: quick edit");
    });
  });
});

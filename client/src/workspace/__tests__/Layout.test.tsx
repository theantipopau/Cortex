import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OverlayApi, LoadResult } from "../api";
import type { Snapshot } from "../../overlay/types";
import { makeSampleSnapshots } from "../../overlay/sample-snapshots";

interface FakeTerm { disposed: boolean }
const terms: FakeTerm[] = [];
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    t: FakeTerm = { disposed: false };
    cols = 80; rows = 24;
    options = {}; unicode = { activeVersion: "6" };
    constructor() { terms.push(this.t); }
    loadAddon() {}
    open() {}
    write() {}
    onData() { return { dispose() {} }; }
    focus() {}
    dispose() { this.t.disposed = true; }
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

import { Workspace } from "../Workspace";
import { CortexMark } from "../CortexMark";

class RO { observe() {} disconnect() {} unobserve() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const projects = [{ id: "p1", name: "alpha", path: "C:/a" }, { id: "p2", name: "beta", path: "C:/b" }];
const mk = (paneId: string, label: string, kind: "advisor" | "worker") => ({ paneId, workerId: paneId, label, kind });
const load = (id: string): LoadResult => ({
  project: projects.find((p) => p.id === id)!,
  panes: [
    mk("cortex", "Cortex", "advisor"),
  ],
});

function makeApi() {
  const handlers: Record<string, Set<(p: never) => void>> = {};
  const api = {
    projectList: vi.fn(async () => projects),
    projectAdd: vi.fn(async () => null),
    projectLoad: vi.fn(async (id: string) => load(id)),
    workersList: vi.fn(async () => [
      { id: "claude-sonnet", label: "Claude Sonnet", enabled: true }, { id: "claude-haiku", label: "Claude Haiku", enabled: true },
      { id: "antigravity", label: "Antigravity", enabled: true }, { id: "freebuff", label: "Freebuff", enabled: true },
      { id: "codex", label: "Codex", enabled: false }, { id: "local-llm", label: "Local LLM (llama.cpp)", enabled: false },
    ]),
    ptyWrite: vi.fn(async () => undefined),
    ptyResize: vi.fn(async () => undefined),
    ptyRead: vi.fn(async () => null as unknown),
    paneOpen: vi.fn(async (id: string) => ({ paneId: id, workerId: id, label: id, kind: "worker" })),
    sessionCurrent: vi.fn(async () => null as unknown),
    on: vi.fn((ch: string, cb: (p: never) => void) => {
      (handlers[ch] ??= new Set()).add(cb);
      return () => handlers[ch]!.delete(cb);
    }),
    wallStatus: vi.fn(async () => null),
    wallConfig: vi.fn(async () => ({ displayId: "", textScale: 1 })),
    wallOpen: vi.fn(async () => ({ open: true, displayId: "2", displayLabel: "Wall", displayCount: 2, windowed: false, scaleFactor: 1, notice: null, canReopen: false })),
    wallDismissNotice: vi.fn(async () => null),
  };
  const emit = (ch: string, p: unknown) => act(() => { handlers[ch]?.forEach((cb) => cb(p as never)); });
  return { api: api as unknown as OverlayApi & typeof api, emit };
}

beforeEach(() => { terms.length = 0; try { localStorage.clear(); localStorage.setItem("cortex.classic", "1"); } catch { /* none */ } });

const loaded = async () => {
  const h = makeApi();
  render(<Workspace api={h.api} />);
  await userEvent.click(await screen.findByText("alpha"));
  await screen.findByRole("region", { name: "Cortex terminal" });
  return h;
};

describe("mission-control layout", () => {
  it("project bar lists projects and loads one on click", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    const bar = await screen.findByRole("navigation", { name: "Projects" });
    expect(within(bar).getByText("beta")).toBeInTheDocument();
    await userEvent.click(within(bar).getByText("alpha"));
    expect(api.projectLoad).toHaveBeenCalledWith("p1");
    expect(await within(bar).findByRole("button", { name: /alpha/, current: true })).toBeInTheDocument();
  });

  it("the cortex pane renders in the right region and one card per enabled worker in the Workers tab", async () => {
    await loaded();
    const right = screen.getByRole("complementary", { name: "Cortex" });
    expect(within(right).getByRole("region", { name: "Cortex terminal" })).toBeInTheDocument();
    expect(within(right).getByRole("img", { name: "Cortex" })).toBeInTheDocument();
    const panel = screen.getByRole("tabpanel", { name: "Workers" });
    expect(within(panel).queryByRole("region", { name: "Cortex terminal" })).toBeNull();
    for (const l of ["Claude Sonnet", "Claude Haiku", "Antigravity", "Freebuff"]) {
      expect(await within(panel).findByRole("region", { name: `${l} worker` })).toBeInTheDocument();
    }
    expect(within(panel).queryByRole("region", { name: "Codex worker" })).toBeNull(); // disabled
    expect(screen.getByTestId("brain-slot")).toBeInTheDocument();
  });

  it("switching side tabs keeps every terminal mounted", async () => {
    await loaded();
    await userEvent.click((await screen.findAllByRole("button", { name: "Open manual terminal" }))[0]!);
    await vi.waitFor(() => expect(terms).toHaveLength(2));
    for (const name of ["Skills", "Plugins", "Memory", "Activity", "Workers"]) {
      await userEvent.click(screen.getByRole("tab", { name }));
      expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
    }
    expect(terms).toHaveLength(2);
    expect(terms.filter((t) => t.disposed)).toHaveLength(0);
    await userEvent.click(screen.getByRole("tab", { name: "Plugins" }));
    expect(within(screen.getByRole("tabpanel", { name: "Plugins" })).getByText("No data")).toBeInTheDocument();
  });

  it("status strip shows idle for workers without a pane (available), off only for disabled ones", async () => {
    const { emit } = await loaded();
    emit("pty:state", { paneId: "cortex", state: "running" });
    const strip = screen.getByRole("list", { name: "Status" });
    const items = within(strip).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "Cortex (Opus 5.5) · ready", "Claude Code · idle", "Antigravity · Gemini · idle", "Freebuff · idle", "Local LLM · off", "Codex · off", "Home Assistant · not-configured",
    ]);
    expect(items[0]).toHaveAttribute("data-state", "idle");
    expect(items[1]).toHaveAttribute("data-state", "idle");
    expect(items[1]).toHaveAttribute("title", "Sonnet: idle, Haiku: idle");
    expect(items[2]).toHaveAttribute("data-state", "idle");
    expect(items[3]).toHaveAttribute("data-state", "idle");
    expect(items[4]).toHaveAttribute("data-state", "off");
    expect(items[5]).toHaveAttribute("data-state", "off");
    expect(items[6]).toHaveAttribute("data-state", "not-configured");
  });

  it("usage gauges show no-data rings, then colored percent rings with reset countdown", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    const group = await screen.findByLabelText("Usage summary");
    const meters = () => within(group).getAllByRole("meter") as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(meters().map((m) => m.getAttribute("aria-label"))).toEqual(["Claude 5h usage", "Claude week usage", "Gemini usage", "Codex usage", "Groq usage", "Z.AI usage", "Alibaba usage", "Copilot usage", "Freebuff usage"]);
    expect(meters()[0]).not.toHaveAttribute("aria-valuenow");
    expect(meters()[8].getAttribute("title")).toMatch(/balance loads automatically/);
    expect(meters()[7].getAttribute("title")).toMatch(/no usage source/);
    expect(within(group).getByText("no source")).toBeInTheDocument();
    expect(within(group).getByText("run a job")).toBeInTheDocument();
    const at = Date.now();
    const reset = new Date(at + 4 * 3600_000 + 10 * 60_000 + 20_000).toISOString();
    const snap = (source: string, windows: unknown[]): Snapshot => ({ source, health: "ok", at, data: { windows } });
    emit("snapshot", snap("claude-pane-usage", [
      { label: "Claude · session (5-hour)", percentUsed: 65, resetsAt: reset }, { label: "Claude · week (all models)", percentUsed: 90, resetsAt: null }]));
    emit("snapshot", snap("antigravity-usage", [{ label: "Antigravity · Gemini (weekly)", percentUsed: 12, resetsAt: null }]));
    emit("snapshot", snap("codex-usage", [{ label: "Codex · month", percentUsed: 82, resetsAt: reset }]));
    emit("snapshot", snap("groq-usage", [{ label: "Groq · tokens this minute", percentUsed: 88, used: 7040, limit: 8000, unit: "tok", resetsAt: new Date(at + 8000).toISOString() }]));
    emit("snapshot", snap("freebuff-usage", [{ label: "Freebuff · session hours", percentUsed: 0, used: 41, limit: 53, unit: "h", resetsAt: null }]));
    expect(meters()[0]).toHaveAttribute("aria-valuenow", "65");
    expect(meters()[0]).toHaveClass("lvl-warn");
    expect(meters()[0].textContent).toMatch(/4h 10m/);
    expect(meters()[1]).toHaveClass("lvl-crit");
    expect(meters()[2]).toHaveClass("lvl-ok");
    expect(meters()[3]).toHaveAttribute("aria-valuenow", "82");
    expect(meters()[3]).toHaveClass("lvl-warn");
    expect(meters()[4]).toHaveAttribute("aria-valuenow", "88");
    expect(meters()[4].textContent).toMatch(/960 tokens left/);
    expect(meters()[4]).toHaveAttribute("aria-valuetext", "960 tokens left");
    expect(meters()[8]).toHaveAttribute("aria-valuenow", "77");
    expect(meters()[8].textContent).toMatch(/12h left/);
  });

  it("hydrates saved snapshots for all nine gauges on first render", async () => {
    const { api } = makeApi();
    const at = Date.now();
    const snap = (source: string, windows: unknown[]): Snapshot => ({ source, health: "ok", at, data: { windows } });
    const saved: Snapshot[] = [
      snap("claude-pane-usage", [
        { label: "Claude · session (5-hour)", percentUsed: 35, resetsAt: null },
        { label: "Claude · week (all models)", percentUsed: 80, resetsAt: null },
      ]),
      snap("antigravity-usage", [{ label: "Antigravity · Gemini (weekly)", percentUsed: 22, resetsAt: null }]),
      snap("codex-usage", [{ label: "Codex · week", percentUsed: 55, resetsAt: null }]),
      snap("copilot-usage", [{ label: "Copilot · month", percentUsed: 40, resetsAt: null }]),
      snap("groq-usage", [{ label: "Groq · tokens this minute", percentUsed: 40, used: 3200, limit: 8000, unit: "tok", resetsAt: null }]),
      snap("zai-usage", [{ label: "Z.AI · requests today", percentUsed: 30, used: 15, limit: 50, unit: "req", resetsAt: null }]),
      snap("alibaba-usage", [{ label: "Alibaba Qwen · requests today", percentUsed: 12, used: 12, limit: 100, unit: "req", resetsAt: null }]),
      snap("freebuff-usage", [{ label: "Freebuff · session hours", percentUsed: 23, used: 77, limit: 100, unit: "h", resetsAt: null }]),
    ];
    api.snapshotsList = vi.fn(async () => saved);
    api.initialSnapshots = saved;
    render(<Workspace api={api} />);
    const group = await screen.findByLabelText("Usage summary");
    const meters = () => within(group).getAllByRole("meter");
    expect(meters()).toHaveLength(9);
    expect(meters().every((m) => m.hasAttribute("aria-valuenow"))).toBe(true);
    await vi.waitFor(() => {
      expect(meters()).toHaveLength(9);
      expect(meters().every((m) => m.hasAttribute("aria-valuenow"))).toBe(true);
    });
    expect(api.snapshotsList).toHaveBeenCalledTimes(1);
  });

  it("Activity tab shows the ticker from snapshots", async () => {
    const { emit } = await loaded();
    for (const s of Object.values(makeSampleSnapshots(Date.now()))) emit("snapshot", s);
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(within(screen.getByRole("tabpanel", { name: "Activity" })).getAllByText(/harbor-lights/).length).toBeGreaterThan(0);
  });

  it("opens a separate wall display without changing the desktop layout", async () => {
    const { api, emit } = await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Wall display" }));
    expect(api.wallOpen).toHaveBeenCalled();
    expect(document.querySelector(".ws")).not.toHaveClass("is-wall");
    expect(document.documentElement).not.toHaveClass("is-wall");
    await userEvent.keyboard("{Escape}");
    expect(api.wallOpen).toHaveBeenCalledTimes(1);
    emit("wall:status", { open: false, displayId: null, displayLabel: null, displayCount: 2, windowed: false, scaleFactor: 1, notice: "Wall display disconnected. Reconnect it, then reopen the wall when ready.", canReopen: true });
    expect(await screen.findByRole("button", { name: "Reopen wall" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss wall notice" }));
    expect(api.wallDismissNotice).toHaveBeenCalled();
  });

  it("CortexMark renders with an accessible name equal to the advisor label", () => {
    render(<CortexMark label="Cortex Prime" size={20} />);
    const m = screen.getByRole("img", { name: "Cortex Prime" });
    expect(m).toHaveAttribute("width", "20");
  });
});

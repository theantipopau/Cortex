import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OverlayApi, LoadResult } from "../api";
import { makeSampleSnapshots } from "../../overlay/sample-snapshots";

// each fake terminal is recorded so tests can type into / inspect it
interface FakeTerm { written: string[]; disposed: boolean; dataCb?: (d: string) => void; cols: number; rows: number }
const terms: FakeTerm[] = [];
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    t: FakeTerm = { written: [], disposed: false, cols: 80, rows: 24 };
    cols = 80; rows = 24;
    options = {}; unicode = { activeVersion: "6" };
    constructor() { terms.push(this.t); }
    loadAddon() {}
    open() {}
    write(d: string) { this.t.written.push(d); }
    onData(cb: (d: string) => void) { this.t.dataCb = cb; return { dispose() {} }; }
    focus() {}
    dispose() { this.t.disposed = true; }
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

import { Workspace } from "../Workspace";

class RO { observe() {} disconnect() {} unobserve() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const projects = [{ id: "p1", name: "alpha", path: "C:/a" }, { id: "p2", name: "beta", path: "C:/b" }];
const load = (id: string): LoadResult => ({
  project: projects.find((p) => p.id === id)!,
  panes: [{ paneId: "adv", workerId: "adv", label: "Advisor Prime", kind: "advisor" }],
  workers: [{ workerId: "w1", label: "Worker One", enabled: true }, { workerId: "w2", label: "Worker Two", enabled: false }],
});
const W1 = { paneId: "w1", workerId: "w1", label: "Worker One", kind: "worker" as const };

function makeApi() {
  const handlers: Record<string, Set<(p: never) => void>> = {};
  const api = {
    projectList: vi.fn(async () => projects),
    projectAdd: vi.fn(async () => ({ id: "p3", name: "gamma", path: "C:/g" })),
    projectLoad: vi.fn(async (id: string) => load(id)),
    jobsStart: vi.fn(async () => ({ jobId: "new1", state: "queued" })),
    workersList: vi.fn(async () => [{ id: "w1", label: "Worker One", enabled: true }, { id: "w2", label: "Worker Two", enabled: false }]),
    paneOpen: vi.fn(async (_id: string) => W1 as unknown),
    ptyWrite: vi.fn(async () => undefined),
    ptyResize: vi.fn(async () => undefined),
    ptyRead: vi.fn(async (..._a: unknown[]) => null as unknown),
    sessionCurrent: vi.fn(async () => null as unknown),
    haStatus: vi.fn(async () => ({ status: "not-configured", host: null })),
    haConfigure: vi.fn(async () => ({ status: "connected", host: "ha.local" })),
    haClear: vi.fn(async () => ({ status: "not-configured", host: null })),
    llmStatus: vi.fn(async () => ({ status: "off", host: null, url: null })),
    llmConfigure: vi.fn(async () => ({ status: "connected", host: "127.0.0.1:8080" })),
    llmClear: vi.fn(async () => ({ status: "off", host: null })),
    on: vi.fn((ch: string, cb: (p: never) => void) => {
      (handlers[ch] ??= new Set()).add(cb);
      return () => handlers[ch]!.delete(cb);
    }),
  };
  const emit = (ch: string, p: unknown) => act(() => { handlers[ch]?.forEach((cb) => cb(p as never)); });
  return { api: api as unknown as OverlayApi & typeof api, emit, handlers };
}

beforeEach(() => { terms.length = 0; try { localStorage.clear(); localStorage.setItem("cortex.classic", "1"); } catch { /* jsdom storage */ } });

const openW1 = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "Open manual terminal" }));
  await screen.findByRole("region", { name: "Worker One terminal" });
};

describe("Workspace", () => {
  it("restores the last project after a fresh session", async () => {
    try { localStorage.setItem("cortex.project", "p2"); } catch { /* jsdom storage */ }
    const { api } = makeApi();
    render(<Workspace api={api} />);
    await vi.waitFor(() => expect(api.projectLoad).toHaveBeenCalledWith("p2"));
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    expect(screen.getByRole("button", { name: /beta/, current: true })).toBeInTheDocument();
  });

  it("before a project is loaded no terminal panes render and the picker is shown", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    expect(await screen.findByText("alpha")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /terminal/ })).toBeNull();
    expect(terms).toHaveLength(0);
  });

  it("clicking a project calls api.loadProject and then renders only the advisor terminal plus one Workers card per enabled worker", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    expect(api.projectLoad).toHaveBeenCalledWith("p1");
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    expect(screen.getByRole("tab", { name: "Workers" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "Terminals" })).toBeNull();
    expect(await screen.findByRole("region", { name: "Worker One worker" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Worker Two worker" })).toBeNull(); // disabled
    expect(screen.queryByRole("region", { name: "Worker One terminal" })).toBeNull(); // no auto-started worker pane
    expect(terms).toHaveLength(1);
    expect(api.paneOpen).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /alpha/ })).toHaveAttribute("aria-current", "true");
  });

  it("typing in a TerminalPane calls api.ptyWrite with the paneId", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    terms[0]!.dataCb!("ls\r");
    expect(api.ptyWrite).toHaveBeenCalledWith("adv", "ls\r");
  });

  it("Open manual terminal calls api.paneOpen and shows that worker's terminal inside its card", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    expect(api.paneOpen).toHaveBeenCalledWith("w1");
    const card = screen.getByRole("region", { name: "Worker One worker" });
    expect(within(card).getByRole("region", { name: "Worker One terminal" })).toBeInTheDocument();
    emit("pty:state", { paneId: "w1", state: "running" });
    expect(within(card).getByText("terminal running")).toBeInTheDocument();
    terms[1]!.dataCb!("pwd\r");
    expect(api.ptyWrite).toHaveBeenCalledWith("w1", "pwd\r");
  });

  it("output of a manual pane produced before its terminal mounts is kept", async () => {
    const { api, emit } = makeApi();
    api.paneOpen.mockImplementationOnce(async () => { emit("pty:data", { paneId: "w1", data: "early" }); return W1; });
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    expect(terms[1]!.written.join("")).toBe("early");
  });

  it("a failed paneOpen shows an error line and no terminal", async () => {
    const { api } = makeApi();
    api.paneOpen.mockResolvedValueOnce({ error: "unknown worker" });
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await userEvent.click(await screen.findByRole("button", { name: "Open manual terminal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("unknown worker");
    expect(screen.queryByRole("region", { name: "Worker One terminal" })).toBeNull();
  });

  it("pty:data for a pane is written to that pane's terminal only", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    emit("pty:data", { paneId: "w1", data: "hello" });
    expect(terms[1]!.written).toEqual(["hello"]);
    expect(terms[0]!.written).toEqual([]);
  });

  it("a pane in state exited or error shows its state label and the other panes keep rendering", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    emit("pty:state", { paneId: "w1", state: "exited" });
    emit("pty:state", { paneId: "adv", state: "error" });
    expect(within(screen.getByRole("region", { name: "Worker One worker" })).getByText("terminal exited")).toBeInTheDocument();
    const adv = document.querySelector('section[aria-label="Advisor Prime terminal"]') as HTMLElement;
    expect(within(adv).getByText("error")).toBeInTheDocument();
    emit("pty:data", { paneId: "adv", data: "still alive" });
    expect(terms[0]!.written).toEqual(["still alive"]);
  });

  it("loading another project replaces the panes", async () => {
    const { api, handlers } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const before = terms.slice();
    await userEvent.click(screen.getByText("beta"));
    await screen.findByRole("button", { name: /beta/, current: true });
    expect(before.every((t) => t.disposed)).toBe(true);
    expect(terms).toHaveLength(3);
    expect(screen.queryByRole("region", { name: "Worker One terminal" })).toBeNull(); // manual panes die with the project
    expect(handlers["pty:data"]!.size).toBe(2); // workspace + new advisor pane; old listeners gone
  });

  it("Add project calls api.addProject (no path string typed in the renderer)", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add project" }));
    expect(api.projectAdd).toHaveBeenCalledTimes(1);
    expect(api.projectAdd).toHaveBeenCalledWith();
    expect(api.projectList).toHaveBeenCalledTimes(2); // refreshed after add
  });

  it("snapshots from api.on('snapshot') reach the v1 Overlay panels", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await screen.findByText("alpha");
    const snaps = makeSampleSnapshots(Date.now());
    for (const s of Object.values(snaps)) emit("snapshot", s);
    expect(screen.getAllByText(/harbor-lights/).length).toBeGreaterThan(0);
  });

  it("keeps pty:data emitted during the projectLoad await and follows live data", async () => {
    const { api, emit } = makeApi();
    let release!: (v: LoadResult) => void;
    api.projectLoad.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    emit("pty:data", { paneId: "adv", data: "during-load" });
    await act(async () => { release(load("p1")); });
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    expect(terms[0]!.written.join("")).toBe("during-load");
    emit("pty:data", { paneId: "adv", data: "+live" });
    expect(terms[0]!.written.join("")).toBe("during-load+live");
  });

  it("a pty:state exited during the projectLoad await shows after load; others start as starting", async () => {
    const { api, emit } = makeApi();
    let release!: (v: LoadResult) => void;
    api.projectLoad.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    emit("pty:state", { paneId: "adv", state: "exited" });
    await act(async () => { release(load("p1")); });
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    const adv = document.querySelector('section[aria-label="Advisor Prime terminal"]') as HTMLElement;
    expect(within(adv).getByText("exited")).toBeInTheDocument();
  });

  it("shows an error line when projectLoad throws", async () => {
    const { api } = makeApi();
    api.projectLoad.mockRejectedValueOnce(new Error("boom"));
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
  });

  it("shows the project lock message in dashboard mode", async () => {
    try { localStorage.removeItem("cortex.classic"); } catch { /* jsdom storage */ }
    const { api } = makeApi();
    api.projectLoad.mockRejectedValueOnce(new Error("Another Cortex instance owns this project"));
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Project switcher" }));
    await userEvent.click(screen.getByRole("option", { name: /alpha/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Another Cortex instance owns this project");
  });

  it("shows the auto-refresh hint and no Refresh usage button", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    expect(await screen.findByTitle(/Auto-refreshes from the CLIs/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh usage" })).toBeNull();
  });

  it("loading the already-active project is a no-op", async () => {
    const { api } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    await userEvent.click(screen.getByRole("button", { name: /alpha/ }));
    expect(api.projectLoad).toHaveBeenCalledTimes(1);
  });

  it("switching projects with a running pane asks to confirm; cancel aborts, ok loads", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    emit("pty:state", { paneId: "adv", state: "running" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(screen.getByText("beta"));
    expect(confirm).toHaveBeenCalledWith("Switching project closes all running terminals. Continue?");
    expect(api.projectLoad).toHaveBeenCalledTimes(1);
    confirm.mockReturnValueOnce(true);
    await userEvent.click(screen.getByText("beta"));
    await vi.waitFor(() => expect(api.projectLoad).toHaveBeenCalledWith("p2"));
    confirm.mockRestore();
  });

  it("switching with no running pane does not ask", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await openW1();
    emit("pty:state", { paneId: "adv", state: "exited" });
    emit("pty:state", { paneId: "w1", state: "error" });
    const confirm = vi.spyOn(window, "confirm");
    await userEvent.click(screen.getByText("beta"));
    expect(confirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(api.projectLoad).toHaveBeenCalledWith("p2"));
    confirm.mockRestore();
  });

  it("on mount re-attaches the current session: panes, states, and buffers from ptyRead before live data", async () => {
    const { api, emit } = makeApi();
    api.sessionCurrent.mockResolvedValueOnce({
      project: projects[0]!,
      panes: [
        { ...W1, state: "exited" },
        { paneId: "adv", workerId: "adv", label: "Advisor Prime", kind: "advisor", state: "running" },
      ],
      workers: [{ workerId: "w1", label: "Worker One", enabled: true }],
    });
    api.ptyRead.mockImplementation(async (id: unknown) => ({ text: `hist-${String(id)}`, cursor: 9, truncated: false }));
    render(<Workspace api={api} />);
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    const card = await screen.findByRole("region", { name: "Worker One worker" });
    expect(within(card).getByRole("region", { name: "Worker One terminal" })).toBeInTheDocument(); // open pane re-attached
    expect(within(card).getByText("terminal exited")).toBeInTheDocument();
    expect(api.paneOpen).not.toHaveBeenCalled();
    expect(api.ptyRead).toHaveBeenCalledWith("adv", 0);
    expect(api.ptyRead).toHaveBeenCalledWith("w1", 0);
    expect(terms[1]!.written.join("")).toBe("hist-adv");
    emit("pty:data", { paneId: "adv", data: "+live" });
    expect(terms[1]!.written.join("")).toBe("hist-adv+live");
    expect(screen.getByRole("button", { name: /alpha/ })).toHaveAttribute("aria-current", "true");
  });

  it("strip shows Home Assistant and Local LLM state from snapshots; clicking opens settings", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    const strip = screen.getByRole("list", { name: "Status" });
    expect(within(strip).getByText(/Local LLM . off/)).toBeInTheDocument();
    emit("snapshot", { source: "home-assistant", health: "ok", at: 1, data: { status: "connected", host: "ha.local" } });
    emit("snapshot", { source: "local-llm", health: "degraded", at: 1, data: { status: "loading", host: "127.0.0.1:8080" } });
    expect(within(strip).getByText(/Home Assistant . connected/)).toBeInTheDocument();
    expect(within(strip).getByText(/Local LLM . loading/)).toBeInTheDocument();
    await userEvent.click(within(strip).getByRole("button", { name: /Home Assistant/ }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Access token")).toHaveAttribute("type", "password");
  });
});

describe("Workspace strip status validation", () => {
  it("unknown snapshot status shows as unreachable", () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    const strip = screen.getByRole("list", { name: "Status" });
    emit("snapshot", { source: "home-assistant", health: "ok", at: 1, data: { status: "bogus-state", host: "x" } });
    expect(within(strip).getByText(/Home Assistant . unreachable/)).toBeInTheDocument();
  });

  it("jobs:update fills the Activity tab and the next project load clears it", async () => {
    const { api, emit } = makeApi();
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    await screen.findByRole("region", { name: "Advisor Prime terminal" });
    emit("jobs:update", { id: "aaaa", worker: "w1", task: "build it", mode: "read", state: "running", startedAt: Date.now(), lastLine: "", unrestricted: false });
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(screen.getByRole("button", { name: /Worker One.*build it/ })).toBeInTheDocument();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(screen.getByText("beta"));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: /Worker One.*build it/ })).toBeNull());
    emit("jobs:update", { id: "aaaa", worker: "w1", task: "build it", mode: "read", state: "cancelled", startedAt: 1, lastLine: "", unrestricted: false });
    expect(screen.queryByRole("button", { name: /Worker One.*build it/ })).toBeNull();
  });

  describe("worker states, job view and notifications", () => {
    const panes1 = [{ paneId: "adv", workerId: "adv", label: "Advisor Prime", kind: "advisor" as const }];
    const wlist = [
      { id: "freebuff", label: "Freebuff", enabled: true }, { id: "claude-sonnet", label: "Claude Sonnet", enabled: true },
      { id: "claude-haiku", label: "Claude Haiku", enabled: true }, { id: "codex", label: "Codex", enabled: false },
    ];
    const job = (o: Record<string, unknown> = {}) => ({ id: "aaaa", worker: "freebuff", task: "refactor the thing\nwith detail", mode: "edit", state: "running", startedAt: Date.now(), lastLine: "", unrestricted: true, ...o });
    async function setup() {
      const m = makeApi();
      (m.api as unknown as { jobsOutput: unknown }).jobsOutput = vi.fn(async () => "out");
      (m.api as unknown as { jobsCancel: unknown }).jobsCancel = vi.fn(async () => undefined);
      m.api.workersList.mockResolvedValue(wlist);
      m.api.projectLoad.mockResolvedValue({ project: projects[0]!, panes: panes1 });
      render(<Workspace api={m.api} />);
      await userEvent.click(await screen.findByText("alpha"));
      await screen.findByRole("region", { name: "Advisor Prime terminal" });
      await screen.findByRole("region", { name: "Freebuff worker" });
      return m;
    }
    const strip = () => screen.getByRole("list", { name: "Status" });

    it("strip and brain treat a worker without a pane as available (idle), not off; disabled workers are off", async () => {
      await setup();
      expect(within(strip()).getByText(/Freebuff . idle/)).toBeInTheDocument();
      expect(within(strip()).getByText(/Claude Code . idle/)).toBeInTheDocument();
      expect(within(strip()).getByText(/Codex . off/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Freebuff, idle/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^Codex, off/ })).toBeInTheDocument();
    });

    it("Workers cards show idle, queued and working from jobs; a working card streams its output and opens the full job view", async () => {
      const { emit, api } = await setup();
      (api as unknown as { jobsOutput: ReturnType<typeof vi.fn> }).jobsOutput.mockResolvedValue("step 1\nstep 2");
      const card = screen.getByRole("region", { name: "Freebuff worker" });
      expect(within(card).getByText("idle")).toBeInTheDocument();
      emit("jobs:update", job({ state: "queued" }));
      expect(within(card).getByText("queued")).toBeInTheDocument();
      emit("jobs:update", job());
      expect(within(card).getByText("working")).toBeInTheDocument();
      expect((await within(card).findByLabelText("Freebuff live output")).textContent).toBe("step 1\nstep 2");
      await userEvent.click(within(card).getByRole("button", { name: "Open job" }));
      expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("region", { name: "Job view" })).toHaveTextContent("Freebuff");
    });

    it("strip shows idle, queued and working for Freebuff and the combined Claude Code entry", async () => {
      const { emit } = await setup();
      emit("jobs:update", job({ id: "q1", worker: "claude-haiku", state: "queued" }));
      expect(within(strip()).getByText(/Claude Code . queued/)).toBeInTheDocument();
      emit("jobs:update", job({ id: "r1", worker: "claude-sonnet" }));
      expect(within(strip()).getByText(/Claude Code . working/)).toBeInTheDocument();
      emit("jobs:update", job());
      expect(within(strip()).getByText(/Freebuff . working/)).toBeInTheDocument();
    });

    it("clicking a worker node with a job opens that job in the Activity tab; without a job it opens the Workers tab", async () => {
      const { emit } = await setup();
      await userEvent.click(screen.getByRole("tab", { name: "Skills" }));
      await userEvent.click(screen.getByRole("button", { name: /^Claude Sonnet, idle/ }));
      expect(screen.getByRole("tab", { name: "Workers" })).toHaveAttribute("aria-selected", "true");
      emit("jobs:update", job());
      emit("jobs:update", job({ state: "done", endedAt: Date.now() }));
      await userEvent.click(screen.getByRole("button", { name: /^Freebuff, idle/ }));
      expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("region", { name: "Job view" })).toHaveTextContent("Freebuff");
    });

    it("a finished job shows a toast for 6 s; clicking it opens the job", async () => {
      const { emit } = await setup();
      emit("jobs:update", job());
      emit("jobs:update", job({ state: "done", endedAt: Date.now() }));
      const toast = screen.getByRole("button", { name: /Freebuff job done/ });
      await userEvent.click(toast);
      expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("region", { name: "Job view" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Freebuff job done/ })).toBeNull();
    });

    it("the toast disappears after 6 s and a replayed final update does not toast again", async () => {
      const { emit } = await setup();
      emit("jobs:update", job());
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        emit("jobs:update", job({ state: "error", endedAt: Date.now() }));
        expect(screen.getByRole("button", { name: /Freebuff job error/ })).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(5900); });
        expect(screen.getByRole("button", { name: /Freebuff job error/ })).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(200); });
        expect(screen.queryByRole("button", { name: /Freebuff job error/ })).toBeNull();
        emit("jobs:update", job({ state: "error", endedAt: Date.now() }));
        expect(screen.queryByRole("button", { name: /Freebuff job error/ })).toBeNull();
      } finally { vi.useRealTimers(); }
    });

    it("a jobs:open event from the desktop notification opens the job", async () => {
      const { emit } = await setup();
      emit("jobs:update", job());
      emit("jobs:update", job({ state: "done", endedAt: Date.now() }));
      emit("jobs:open", "aaaa");
      expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("region", { name: "Job view" })).toBeInTheDocument();
    });

    it("a cortex:notify event shows a toast", async () => {
      const { emit } = await setup();
      emit("cortex:notify", { kind: "done", message: "all finished" });
      expect(await screen.findByRole("button", { name: "Cortex done: all finished" })).toBeInTheDocument();
    });

    it("a cortex:engine suggestion shows the banner and Switch calls cortexSetEngine", async () => {
      const { emit, api } = await setup();
      (api as unknown as { cortexSetEngine: unknown }).cortexSetEngine = vi.fn(async () => null);
      emit("cortex:engine", { engine: "claude", auto: false, suggest: "codex" });
      expect(await screen.findByText("Claude limit reached: run Cortex on Codex?")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Switch" }));
      expect((api as unknown as { cortexSetEngine: ReturnType<typeof vi.fn> }).cortexSetEngine).toHaveBeenCalledWith("codex");
    });
  });
});

describe("direct job composer", () => {
  it("starts the selected worker/model and opens the job", async () => {
    const { api } = makeApi();
    api.workersList.mockResolvedValue([{ id: "freebuff", label: "Freebuff", enabled: true, models: ["DeepSeek V4.1 Flash"] }] as never);
    render(<Workspace api={api} />);
    await userEvent.click(await screen.findByText("alpha"));
    const composer = await screen.findByRole("region", { name: "Start a job" });
    await userEvent.type(within(composer).getByLabelText("Task"), "check it");
    await userEvent.click(within(composer).getByRole("button", { name: "Start job" }));
    expect(api.jobsStart).toHaveBeenCalledWith({ worker: "freebuff", task: "check it", mode: "edit", model: "DeepSeek V4.1 Flash" });
    expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  });
});

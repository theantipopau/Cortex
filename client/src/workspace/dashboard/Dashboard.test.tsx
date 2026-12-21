import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayApi, TelemetrySnapshot } from "../api";
import type { CortexActivityInfo } from "../cortexActivity";
import { Dashboard } from "./Dashboard";

const api = {
  planRead: vi.fn(async () => null),
  cliStatus: vi.fn(async () => []),
  runStatus: vi.fn(async () => null),
  usageRefresh: vi.fn(async () => ({ ok: true })),
} as unknown as OverlayApi;
const cortex: CortexActivityInfo = { state: "idle", label: "ready", open: 0, working: false };
const base = {
  api, titlebar: null, terminals: [{ id: "cortex", label: "Cortex", closable: false, content: <div data-testid="cortex-term">terminal output</div> }],
  activeTerminalId: "cortex", onSelectTerminal: vi.fn(), onOpenTerminal: vi.fn(), projects: [{ id: "p1", name: "alpha", path: "C:/alpha" }],
  activeId: "p1", onLoad: vi.fn(), onAdd: vi.fn(), workers: [], jobs: [], snaps: {}, now: Date.now(), panels: {},
  eng: { engine: "claude", auto: false, suggest: null } as const, cortex, onOpenJob: vi.fn(), onSettings: vi.fn(),
};
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const waving = (base: number) => Array.from({ length: 12 }, (_, i) => Math.round((base + Math.sin(i) * 4) * 10) / 10);
const sampleTelemetry = (overrides: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot => {
  const at = Date.now();
  return {
    at, intervalMs: 5000,
    system: {
      cpu: { value: 23.4, reason: null },
      memory: { usedBytes: 18 * GB, totalBytes: 32 * GB, reason: null },
      disk: { freeBytes: 666 * GB, totalBytes: 2996 * GB, drive: "F:\\", reason: null },
    },
    cortex: {
      mainCpu: { value: 1.2, reason: null },
      rendererCpu: { value: 0.8, reason: null },
      treeRam: { value: 512 * MB, reason: null },
      rendererRam: { value: 220 * MB, reason: null },
      childProcesses: { value: 4, reason: null },
      uptimeSec: { value: 3600, reason: null },
    },
    gpu: {
      adapter: "AMD Radeon RX 9070 XT", vendor: "AMD", driver: "32.0.32015.7029",
      hardwareAcceleration: true, hardwareAccelerationReason: null,
      utilization: { value: 37, reason: null }, dedicatedUsed: { value: 3 * GB, reason: null },
      dedicatedTotal: { value: 16 * GB, reason: null }, sharedUsed: { value: 342 * MB, reason: null },
      health: "live", reason: null,
    },
    history: {
      intervalMs: 5000, maxSamples: 360,
      at: Array.from({ length: 12 }, (_, i) => at - (11 - i) * 5000),
      cpu: waving(21), ram: waving(56), gpu: waving(34), vram: waving(18), diskFreePct: waving(22),
    },
    ...overrides,
  };
};

describe("dashboard shell", () => {
  beforeAll(() => { if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0) as unknown as number; });
  beforeEach(() => {
    localStorage.clear();
    delete (api as unknown as { allowedGet?: unknown }).allowedGet;
    delete (api as unknown as { cortexResendWake?: unknown }).cortexResendWake;
  });
  it("renders nine provider gauges and honest dashes when no readings exist", () => {
    render(<Dashboard {...base} />);
    const meters = screen.getAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-label"))).toEqual([
      "Claude 5h quota", "Claude week quota", "Freebuff quota", "Antigravity quota", "Codex quota", "Groq quota", "Copilot quota", "Z.AI quota", "Alibaba quota",
    ]);
    expect(meters.every((m) => m.getAttribute("aria-valuenow") === null)).toBe(true);
    expect(screen.queryByLabelText("Sonnet quota")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Claude week quota").getAttribute("title")).toMatch(/^Opus \+ Sonnet share this limit/);
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: "Brain View" })).toHaveAttribute("aria-selected", "true");
  });

  it("shows all nine saved provider readings on first paint", () => {
    const at = Date.now();
    const snap = (source: string, windows: unknown[]) => ({ source, health: "ok" as const, at, data: { windows } });
    const snaps = {
      "claude-pane-usage": snap("claude-pane-usage", [{ label: "Claude · session (5-hour)", percentUsed: 35 }, { label: "Claude · week (all models)", percentUsed: 80 }]),
      "antigravity-usage": snap("antigravity-usage", [{ label: "Antigravity · Gemini (weekly)", percentUsed: 22 }]),
      "codex-usage": snap("codex-usage", [{ label: "Codex · week", percentUsed: 55 }]),
      "copilot-usage": snap("copilot-usage", [{ label: "Copilot · month", percentUsed: 40 }]),
      "groq-usage": snap("groq-usage", [{ label: "Groq · requests today", percentUsed: 12, used: 120, limit: 1000, unit: "req" }]),
      "zai-usage": snap("zai-usage", [{ label: "Z.AI · requests today", percentUsed: 30, used: 15, limit: 50, unit: "req" }]),
      "alibaba-usage": snap("alibaba-usage", [{ label: "Alibaba · requests today", percentUsed: 8, used: 8, limit: 100, unit: "req" }]),
      "freebuff-usage": snap("freebuff-usage", [{ label: "Freebuff · session hours", percentUsed: 77, used: 77, limit: 100, unit: "h" }]),
    };
    render(<Dashboard {...base} snaps={snaps} now={at} />);
    const meters = screen.getAllByRole("meter");
    expect(meters).toHaveLength(9);
    expect(meters.filter((m) => m.getAttribute("aria-valuenow") !== null)).toHaveLength(9);
    expect(screen.queryByLabelText("Sonnet quota")).not.toBeInTheDocument();
    expect(meters.filter((m) => (m.getAttribute("title") || "").includes("saved"))).toHaveLength(9);
  });

  it("fills the compact Runtime bar from one telemetry snapshot and opens the details drawer", () => {
    const telemetry = sampleTelemetry();
    const view = render(<Dashboard {...base} telemetry={telemetry} now={telemetry.at} />);
    const bar = view.container.querySelector(".dash-statusbar")!;
    expect(bar).toHaveTextContent("CPU 23%");
    expect(bar).toHaveTextContent("RAM 18.0/32.0 GB");
    expect(bar).toHaveTextContent("GPU 37%");
    expect(bar).toHaveTextContent("VRAM 3.0/16.0 GB");
    expect(bar).not.toHaveTextContent("Jobs");
    expect(bar).toHaveTextContent("Disk 666.0 GB free");
    fireEvent.click(screen.getByTitle("Open Runtime details"));
    const dialog = screen.getByRole("dialog", { name: "Runtime details" });
    expect(dialog).toHaveTextContent("AMD Radeon RX 9070 XT");
    expect(dialog).toHaveTextContent("32.0.32015.7029");
    expect(dialog).toHaveTextContent("1h 0m");
    expect(dialog).toHaveTextContent("512.0 MB");
    expect(dialog.querySelectorAll(".runtime-value.is-unavailable")).toHaveLength(0);
  });

  it("shows Unavailable with the collector reason when a metric cannot be sampled", () => {
    const baseTelemetry = sampleTelemetry();
    const telemetry = sampleTelemetry({
      gpu: {
        ...baseTelemetry.gpu,
        utilization: { value: null, reason: "Windows GPU Engine counters are unavailable." },
        health: "unavailable", reason: "Windows GPU Engine counters are unavailable.",
      },
    });
    render(<Dashboard {...base} telemetry={telemetry} />);
    fireEvent.click(screen.getByTitle("Open Runtime details"));
    const dialog = screen.getByRole("dialog", { name: "Runtime details" });
    expect(dialog).toHaveTextContent("Unavailable");
    expect(dialog).toHaveTextContent("Windows GPU Engine counters are unavailable.");
    expect(dialog).not.toHaveTextContent("GPU —");
  });

  it("keeps Token Usage Today in the session panels, not in the Runtime bar", () => {
    const now = Date.now();
    const jobs = [
      { id: "t1", worker: "claude-sonnet", task: "one", mode: "read", state: "done" as const, startedAt: now - 2000, lastLine: "", unrestricted: false, usage: { inputTokens: 100, outputTokens: 20 } },
    ];
    const view = render(<Dashboard {...base} jobs={jobs} workers={[{ id: "claude-sonnet", label: "Claude Sonnet", enabled: true }]} now={now} />);
    expect(view.container.querySelector(".dash-statusbar")).not.toHaveTextContent("Tokens today");
    fireEvent.click(screen.getByTitle("Expand session panels"));
    expect(screen.getByLabelText("Token usage today")).toHaveTextContent("120 tokens");
  });

  it("renders Z.AI and Alibaba nodes in the dashboard brain", () => {
    const workers = [
      { id: "zai", label: "Z.AI (GLM 4.7 Flash)", enabled: true, strengths: ["Long-context review"], apiOnly: true },
      { id: "alibaba", label: "Alibaba Qwen", enabled: false, strengths: ["Qwen, free quota"], apiOnly: true },
    ];
    const { container } = render(<Dashboard {...base} workers={workers as never} />);
    expect(container.querySelector('[data-node-id="zai"]')).not.toBeNull();
    // 3.2.1: a switched-off agent is hidden until Show all (or a job) brings it back.
    expect(container.querySelector('[data-node-id="alibaba"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Show all/ }));
    expect(container.querySelector('[data-node-id="alibaba"]')).not.toBeNull();
    localStorage.removeItem("cortex.brain.hideUnused");
  });

  it("shows the actual active engine label, not a fixed mock name", () => {
    render(<Dashboard {...base} eng={{ engine: "freebuff", auto: false, suggest: null }} />);
    expect(screen.getByLabelText(/Cortex core: Freebuff DeepSeek V4.1 Flash/)).toBeInTheDocument();
  });

  it("shows the full project name once and keeps the switcher to a chevron plus list", () => {
    render(<Dashboard {...base} />);
    expect(screen.getByText("C:\\alpha")).toHaveAttribute("title", "C:\\alpha");
    expect(screen.getAllByText("alpha")).toHaveLength(1);
    const switcher = screen.getByRole("button", { name: "Project switcher" });
    expect(switcher).toHaveTextContent("");
    fireEvent.click(switcher);
    expect(screen.getByRole("option", { name: /alpha/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByText("alpha")).toHaveLength(2);
  });

  it("uses the same READY word in the core and Cortex status pill", () => {
    render(<Dashboard {...base} />);
    expect(screen.getByLabelText(/Cortex core: Claude Opus, READY/)).toBeInTheDocument();
    expect(screen.getByTitle("READY")).toHaveClass("dash-status-pill");
  });

  it("keeps long status pills and job titles titled for overflow", () => {
    const long = "A very long task title that must stay on a single line in the registry card";
    const running = {
      id: "j1", worker: "codex", task: long, mode: "edit", state: "running" as const,
      startedAt: Date.now() - 60_000, lastLine: "", unrestricted: false,
    };
    render(<Dashboard {...base} jobs={[running]} workers={[{ id: "codex", label: "Codex", enabled: true }]} />);
    fireEvent.click(screen.getByRole("tab", { name: /Jobs/ }));
    expect(screen.getByTitle("running")).toHaveClass("dash-status-pill");
    expect(screen.getAllByTitle(long).some((el) => el.classList.contains("truncate"))).toBe(true);
  });

  it("starts Autopilot with the typed goal, then clears it", async () => {
    const autopilotStart = vi.fn(async () => ({ runId: "r1", deadline: 1 }));
    render(<Dashboard {...base} api={{ ...api, autopilotStart } as unknown as OverlayApi} />);
    const goal = screen.getByLabelText("Autopilot goal");
    fireEvent.change(goal, { target: { value: "  Fix the harness check  " } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(autopilotStart).toHaveBeenCalledWith("Fix the harness check"));
    await waitFor(() => expect(goal).toHaveValue(""));
  });

  it("collapses the session panels at 768 px while the Runtime bar stays visible", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<Dashboard {...base} />);
    expect(screen.queryByLabelText("Autopilot toggle")).not.toBeInTheDocument();
    expect(screen.getByText("Standby")).toBeInTheDocument();
    expect(screen.queryByLabelText("Runtime overview")).not.toBeInTheDocument();
    expect(screen.getByTitle("Open Runtime details")).toBeInTheDocument();
    await userEvent.click(screen.getByTitle("Expand session panels"));
    expect(screen.getByLabelText("Runtime overview")).toBeInTheDocument();
  });

  it("keeps the session panels closed on a tall window until they are opened, then remembers it", () => {
    const [h, w] = [window.innerHeight, window.innerWidth];
    Object.assign(window, { innerHeight: 1200, innerWidth: 1920 });
    try {
      const first = render(<Dashboard {...base} />);
      expect(screen.queryByLabelText("Runtime overview")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTitle("Expand session panels"));
      first.unmount();
      render(<Dashboard {...base} />);
      expect(screen.getByLabelText("Runtime overview")).toBeInTheDocument();
    } finally { Object.assign(window, { innerHeight: h, innerWidth: w }); }
  });

  it("keeps a chat draft while another console tab is open", () => {
    render(<Dashboard {...base} />);
    const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message Cortex");
    fireEvent.change(box(), { target: { value: "half a thought" } });
    fireEvent.click(screen.getByRole("tab", { name: "CLI" }));
    expect(box()).not.toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Cortex" }));
    expect(box()).toBeVisible();
    expect(box().value).toBe("half a thought");
  });

  it("names the model the session reports, not the engine's tier", () => {
    render(<Dashboard {...base} eng={{ ...base.eng, sessionModel: "claude-opus-5-6" }} />);
    expect(screen.getByLabelText(/Cortex core: Claude Opus 5\.6/)).toBeInTheDocument();
  });

  it("disables usage refresh for the cooldown after a successful refresh", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<Dashboard {...base} />);
    const button = screen.getByRole("button", { name: "Refresh usage" });
    expect(button).not.toBeDisabled();
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(api.usageRefresh).toHaveBeenCalled();
  });

  it("shows record-backed empty states for Resource Flow and Model Comparison", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<Dashboard {...base} />);
    await userEvent.click(screen.getByRole("tab", { name: "Resource Flow" }));
    expect(screen.getByText("No worker data yet")).toBeInTheDocument();
    expect(screen.getByText("waiting for samples")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Model Comparison" }));
    expect(screen.getByText("No recorded jobs match these filters")).toBeInTheDocument();
  });

  it("mounts the terminal once and keeps it mounted across console tabs and layouts", async () => {
    let mounts = 0;
    function Probe() { useEffect(() => { mounts += 1; return () => { mounts -= 1; }; }, []); return <div data-testid="probe">live</div>; }
    const { default: userEvent } = await import("@testing-library/user-event");
    const view = render(<Dashboard {...base} terminals={[{ id: "cortex", label: "Cortex", closable: false, content: <Probe /> }]} />);
    expect(mounts).toBe(1);
    const node = screen.getByTestId("probe");
    await userEvent.click(screen.getByRole("tab", { name: "Jobs" }));
    expect(mounts).toBe(1);
    await userEvent.click(screen.getByRole("tab", { name: "CLI" }));
    expect(screen.getByTestId("probe")).toBe(node);
    window.innerWidth = 1100;
    fireEvent(window, new Event("resize"));
    expect(screen.getByTestId("probe")).toBe(node);
    expect(mounts).toBe(1);
    window.innerWidth = 1366;
    view.unmount();
  });

  it("clamps and persists splitter width with the keyboard", () => {
    render(<Dashboard {...base} />);
    const splitter = screen.getByRole("separator", { name: "Resize Cortex console" });
    expect(splitter).toHaveAttribute("aria-valuenow", "400");
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(splitter).toHaveAttribute("aria-valuenow", "384");
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(splitter).toHaveAttribute("aria-valuenow", "380");
    expect(localStorage.getItem("cortex.console.width")).toBe("380");
  });

  it("opens on the Cortex chat, with the raw terminal beside it as CLI", () => {
    render(<Dashboard {...base} />);
    expect(screen.getByRole("tab", { name: "Cortex" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Cortex chat" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "CLI" })).toHaveAttribute("aria-selected", "false");
    expect(screen.queryByRole("tab", { name: "Chat" })).toBeNull();
  });

  it("focuses the CLI with Ctrl+backtick, toggles console focus, and never intercepts Escape", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const view = render(<Dashboard {...base} />);
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    fireEvent.keyDown(window, { code: "Backquote", key: "`", ctrlKey: true });
    expect(screen.getByRole("tab", { name: "CLI" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(window, { code: "Backquote", key: "~", ctrlKey: true, shiftKey: true });
    expect(view.container.querySelector(".dash-body")).toHaveClass("is-console-focus");
    expect(screen.getByRole("button", { name: "Restore brain view" })).toBeInTheDocument();
    fireEvent.keyDown(window, { code: "Backquote", key: "~", ctrlKey: true, shiftKey: true });
    expect(view.container.querySelector(".dash-body")).not.toHaveClass("is-console-focus");
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    window.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);
  });

  it("shows the unread dot and closes a worker tab without dropping the Cortex tab", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const close = vi.fn();
    const view = render(<Dashboard {...base} cortexUnread terminals={[
      { id: "cortex", label: "Cortex", closable: false, content: <div>cortex</div> },
      { id: "w1", label: "Worker One", closable: true, content: <div>worker</div> },
    ]} onCloseTerminal={close} />);
    expect(view.container.querySelector(".dash-unread")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close Worker One terminal" }));
    expect(close).toHaveBeenCalledWith("w1");
    expect(screen.getByRole("tab", { name: /Cortex/ })).toBeInTheDocument();
  });

  it("opens the attention list with the fix for a missing allowed-commands file", async () => {
    const allowedGet = vi.fn(async () => ({
      file: "C:/alpha/.cortex/allowed-commands.json", exists: false, commands: [], entries: [],
      rejected: [], truncated: false, error: null, limited: false, hint: null,
    }));
    (api as unknown as { allowedGet: typeof allowedGet }).allowedGet = allowedGet;
    render(<Dashboard {...base} />);
    const button = await screen.findByRole("button", { name: "Attention, 1 item" });
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "Attention centre" });
    expect(dialog).toHaveTextContent("Allowed commands file is missing");
    expect(dialog).toHaveTextContent("Add trusted commands in Settings → Cortex → Allowed commands.");
    expect(allowedGet).toHaveBeenCalled();
  });

  it("shows the exact stalled wake header and re-sends through the wake bridge", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const resend = vi.fn(async () => ({ ...base.eng, wakeStalled: false, wakeState: "idle" as const }));
    (api as unknown as { cortexResendWake: typeof resend }).cortexResendWake = resend;
    const view = render(<Dashboard {...base} eng={{ ...base.eng, wakeStalled: true, wakeState: "stalled", wakeQueued: 1 }} />);
    expect(view.getByText("Results waiting: press Enter or")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Re-send" }));
    expect(resend).toHaveBeenCalledTimes(1);
  });
});

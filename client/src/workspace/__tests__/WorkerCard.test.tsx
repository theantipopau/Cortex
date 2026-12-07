import { describe, it, expect, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Job, OverlayApi } from "../api";

vi.mock("../TerminalPane", () => ({ TerminalPane: ({ paneId, state }: { paneId: string; state: string }) => <div data-testid="term">{paneId}:{state}</div> }));
import { WorkerCard } from "../WorkerCard";

const job = (o: Partial<Job> = {}): Job => ({ id: "aaaa", worker: "w1", task: "refactor foo\nmore", mode: "read", state: "running", startedAt: 100, lastLine: "last", unrestricted: false, ...o });
const api = (out: string | null = "") => ({ jobsOutput: vi.fn(async () => out) }) as unknown as OverlayApi & { jobsOutput: ReturnType<typeof vi.fn> };
const base = { worker: { id: "w1", label: "Worker One" }, onOpenJob: () => {}, onOpenTerminal: () => {}, getInitial: () => "" };

describe("WorkerCard", () => {
  it("idle with no jobs is compact: pill, terminal button, no output or job list", () => {
    render(<WorkerCard {...base} jobs={[]} api={api()} />);
    expect(within(screen.getByRole("region", { name: "Worker One worker" })).getByText("idle")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open manual terminal" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open job" })).toBeNull();
    expect(screen.queryByLabelText(/live output/)).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });
  it("pill shows queued, working, and error after a failed last job", () => {
    const { rerender } = render(<WorkerCard {...base} jobs={[job({ state: "queued" })]} api={api()} />);
    expect(screen.getByText("queued")).toBeInTheDocument();
    rerender(<WorkerCard {...base} jobs={[job()]} api={api()} />);
    expect(screen.getByText("working")).toBeInTheDocument();
    rerender(<WorkerCard {...base} jobs={[job({ state: "error", endedAt: 5 })]} api={api()} />);
    expect(document.querySelector(".ws-wpill.error")).not.toBeNull();
  });
  it("other workers' jobs are ignored", () => {
    render(<WorkerCard {...base} jobs={[job({ worker: "other" })]} api={api()} />);
    expect(screen.getByText("idle")).toBeInTheDocument();
  });
  it("a working card streams the last 30 lines as text and refetches on each update", async () => {
    const out = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n") + "\n<b>x</b>";
    const a = api(out);
    const { rerender } = render(<WorkerCard {...base} jobs={[job()]} api={a} />);
    const pre = await screen.findByLabelText("Worker One live output");
    await vi.waitFor(() => expect(pre.textContent!.split("\n")).toHaveLength(30));
    expect(pre.textContent).toMatch(/^line 71\n/);
    expect(pre.textContent).toMatch(/<b>x<\/b>$/);
    expect(pre.querySelector("b")).toBeNull();
    expect(a.jobsOutput).toHaveBeenCalledWith("aaaa");
    rerender(<WorkerCard {...base} jobs={[job({ lastLine: "more" })]} api={a} />);
    await vi.waitFor(() => expect(a.jobsOutput).toHaveBeenCalledTimes(2));
  });
  it("Open job links to the current job", async () => {
    const onOpenJob = vi.fn();
    render(<WorkerCard {...base} onOpenJob={onOpenJob} jobs={[job()]} api={api("x")} />);
    await userEvent.click(screen.getByRole("button", { name: "Open job" }));
    expect(onOpenJob).toHaveBeenCalledWith("aaaa");
  });
  it("lists the last 3 finished jobs, newest first, with state and first task line", async () => {
    const onOpenJob = vi.fn();
    const done = [1, 2, 3, 4].map((n) => job({ id: `d${n}`, task: `task ${n}\nx`, state: n === 2 ? "error" : "done", startedAt: n, endedAt: n + 1 }));
    render(<WorkerCard {...base} onOpenJob={onOpenJob} jobs={done} api={api()} />);
    const items = within(screen.getByRole("list", { name: "Worker One recent jobs" })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["donetask 4", "donetask 3", "errortask 2"]);
    await userEvent.click(within(items[0]!).getByRole("button"));
    expect(onOpenJob).toHaveBeenCalledWith("d4");
  });
  it("Open manual terminal asks to open; once a pane exists the terminal shows inside the card and is collapsible", async () => {
    const onOpenTerminal = vi.fn();
    const { rerender } = render(<WorkerCard {...base} onOpenTerminal={onOpenTerminal} jobs={[]} api={api()} />);
    await userEvent.click(screen.getByRole("button", { name: "Open manual terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("term")).toBeNull();
    rerender(<WorkerCard {...base} jobs={[]} api={api()} pane={{ paneId: "w1", workerId: "w1", label: "Worker One", kind: "worker" }} paneState="running" />);
    const card = screen.getByRole("region", { name: "Worker One worker" });
    expect(within(card).getByTestId("term")).toHaveTextContent("w1:running");
    expect(within(card).getByText("terminal running")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open manual terminal" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Hide terminal" }));
    expect(screen.getByTestId("term").parentElement).toHaveAttribute("hidden"); // stays mounted so output is kept
    await userEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(screen.getByTestId("term").parentElement).not.toHaveAttribute("hidden");
  });
  it("dashboard mode opens a console tab instead of creating a second xterm", async () => {
    const onOpenTerminal = vi.fn();
    render(<WorkerCard {...base} externalTerminal onOpenTerminal={onOpenTerminal} jobs={[]} api={api()} pane={{ paneId: "w1", workerId: "w1", label: "Worker One", kind: "worker" }} paneState="running" />);
    expect(screen.queryByTestId("term")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open terminal tab" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });
  it("API-only workers never offer a terminal", () => {
    render(<WorkerCard {...base} worker={{ id: "groq", label: "Groq", apiOnly: true }} externalTerminal jobs={[]} api={api()} />);
    expect(screen.queryByRole("button", { name: /terminal/i })).toBeNull();
    expect(screen.getByText(/API only/)).toBeInTheDocument();
  });
});

describe("firstLine", () => {
  it("skips handoff headings and TASK prefixes", async () => {
    const { firstLine } = await import("../WorkerCard");
    expect(firstLine("TASK\nFix the R-98 status cell\nEXPECTED OUTCOME")).toBe("Fix the R-98 status cell");
    expect(firstLine("## TASK:\n\nResearch retarget")).toBe("Research retarget");
    expect(firstLine("TASK: Do it")).toBe("Do it");
    expect(firstLine("Plain task")).toBe("Plain task");
  });

  describe("cli version and update", () => {
    const st = (o = {}) => ({ id: "freebuff", installed: "1.2.0", latest: "1.10.0", updatable: true, updateAvailable: true, ...o });
    const capi = (statuses: unknown[], update = vi.fn(async () => ({ ok: true, output: "done" }))) =>
      ({ jobsOutput: vi.fn(async () => ""), cliStatus: vi.fn(async () => statuses), cliUpdate: update }) as unknown as OverlayApi & { cliUpdate: ReturnType<typeof vi.fn> };
    const fb = { ...base, worker: { id: "freebuff", label: "Freebuff" } };

    it("shows the version, an update button, and runs the update", async () => {
      const a = capi([st(), st({ id: "freebuff-mcp", installed: "0.3.0", latest: "0.3.0", updateAvailable: false })]);
      render(<WorkerCard {...fb} jobs={[]} api={a} />);
      expect(await screen.findByText(/v1\.2\.0/)).toBeInTheDocument();
      expect(screen.getByText(/freebuff-mcp v0\.3\.0/)).toBeInTheDocument();
      await userEvent.click(await screen.findByRole("button", { name: "Update to v1.10.0" }));
      expect(a.cliUpdate).toHaveBeenCalledWith("freebuff");
      expect(await screen.findByText("Updated")).toBeInTheDocument();
    });
    it("button is disabled while the worker is busy; no button when up to date", async () => {
      render(<WorkerCard {...fb} jobs={[job({ worker: "freebuff" })]} api={capi([st()])} />);
      expect(await screen.findByRole("button", { name: "Update to v1.10.0" })).toBeDisabled();
    });
    it("shows failure text and hides the button when no update is available", async () => {
      const bad = vi.fn(async () => ({ ok: false, output: "line EACCES-prev\nEACCES" }));
      render(<WorkerCard {...fb} jobs={[]} api={capi([st()], bad)} />);
      await userEvent.click(await screen.findByRole("button", { name: "Update to v1.10.0" }));
      expect(await screen.findByText("Update failed: EACCES")).toBeInTheDocument();
      cleanup();
      render(<WorkerCard {...fb} jobs={[]} api={capi([st({ updateAvailable: false })])} />);
      await screen.findByText(/v1\.2\.0/);
      expect(screen.queryByRole("button", { name: /Update/ })).toBeNull();
    });
  });
});

describe("model label + overflow", () => {
  it("falls back job -> footer model -> Freebuff default", async () => {
    const { jobModel } = await import("../WorkerCard");
    expect(jobModel({ model: "A B" }, "C D")).toBe("A B");
    expect(jobModel({}, "C D")).toBe("C D");
    expect(jobModel({})).toBe("Freebuff default");
  });
  it("running rows truncate inside the card and show the footer model", () => {
    const jobs = [job({ id: "a", worker: "freebuff", task: "alpha" }), job({ id: "b", worker: "freebuff", task: "beta", startedAt: 50 })];
    render(<WorkerCard {...base} worker={{ id: "freebuff", label: "Freebuff" }} jobs={jobs} api={api()} defaultModel="GLM 5.3 Flash" />);
    const list = screen.getByRole("list", { name: "Freebuff running jobs" });
    expect(list).toHaveClass("ws-wrunning");
    expect(within(list).getAllByText("GLM Flash")[0]).toHaveClass("ws-wmodel");
    expect(within(list).getByText("alpha")).toHaveClass("truncate");
    expect(list.textContent).not.toMatch(/default/);
  });
});

describe("Freebuff card", () => {
  it("lists each running job with its model", async () => {
    const { shortModel } = await import("../WorkerCard");
    expect(shortModel("MiMo v2.6 Flash Fast")).toBe("MiMo Flash Fast");
    expect(shortModel(undefined)).toBe("Freebuff default");
    const jobs = [job({ id: "a", worker: "freebuff", model: "MiMo 2.6 Pro", task: "alpha" }), job({ id: "b", worker: "freebuff", model: "GLM 5.3 Flash", task: "beta", startedAt: 50 })];
    render(<WorkerCard {...base} worker={{ id: "freebuff", label: "Freebuff" }} jobs={jobs} api={api()} />);
    const list = screen.getByRole("list", { name: "Freebuff running jobs" });
    expect(within(list).getByText("MiMo Pro")).toBeInTheDocument();
    expect(within(list).getByText("GLM Flash")).toBeInTheDocument();
    expect(within(list).getByText("beta")).toBeInTheDocument();
  });

  // 29 Nov: the card shows the last 12 finished jobs as ticks with a success share.
  it("shows recent outcomes as ticks with a success share", () => {
    const jobs = [
      job({ id: "a1", state: "done", startedAt: 1, endedAt: 2 }),
      job({ id: "a2", state: "error", startedAt: 3, endedAt: 4 }),
      job({ id: "a3", state: "done", startedAt: 5, endedAt: 6 }),
      job({ id: "a4", state: "no_changes", startedAt: 7, endedAt: 8 }),
    ];
    render(<WorkerCard {...base} jobs={jobs} api={api()} />);
    const strip = screen.getByLabelText("Worker One: 3 of 4 recent jobs succeeded");
    expect(within(strip).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["done job", "error job", "done job", "no_changes job"]);
    expect(within(strip).getByText("75% ok")).toBeInTheDocument();
  });
});

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JobsPanel, usageText } from "../Jobs";
import type { Job, OverlayApi } from "../api";

const NOW = 100_000;
const job = (o: Partial<Job>): Job => ({ id: "aaaa", worker: "claude-sonnet", task: "do thing\nmore detail", mode: "read", state: "running", startedAt: NOW - 65_000, lastLine: "", unrestricted: false, ...o });
const labelOf = (id: string) => ({ "claude-sonnet": "Claude Sonnet", freebuff: "Freebuff" })[id] ?? id;
const mk = (out = "out text") => {
  const api = { jobsOutput: vi.fn(async () => out), jobsCancel: vi.fn(async () => undefined) };
  return api as unknown as OverlayApi & typeof api;
};

describe("JobsPanel", () => {
  it("lists jobs newest first with worker, first task line, state, elapsed, changed file count", () => {
    const jobs = [
      job({ id: "aaaa", startedAt: NOW - 90_000, state: "done", endedAt: NOW - 30_000, changedFiles: ["a.ts", "b.ts"] }),
      job({ id: "bbbb", worker: "freebuff", task: "second", startedAt: NOW - 5_000 }),
    ];
    render(<JobsPanel jobs={jobs} api={mk()} now={NOW} labelOf={labelOf} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Freebuff");
    expect(rows[1]).toHaveTextContent("Claude Sonnet");
    expect(rows[1]).toHaveTextContent("do thing");
    expect(rows[1]).not.toHaveTextContent("more detail");
    expect(rows[1]).toHaveTextContent("done");
    expect(rows[1]).toHaveTextContent("1m 0s");
    expect(rows[1]).toHaveTextContent("2 files");
  });
  it("unrestricted jobs (and freebuff) show a warning badge", () => {
    render(<JobsPanel jobs={[job({ id: "aaaa", unrestricted: true }), job({ id: "bbbb", worker: "freebuff" }), job({ id: "cccc" })]} api={mk()} now={NOW} labelOf={labelOf} />);
    expect(screen.getAllByText("unrestricted")).toHaveLength(2);
  });
  it("shows the chosen Freebuff model on the row and in the job view", async () => {
    const j = job({ id: "abcd", worker: "freebuff", model: "GLM 5.3 Flash" });
    const { rerender } = render(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} />);
    expect(screen.getByText("GLM 5.3 Flash")).toBeInTheDocument();
    rerender(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} sel={j.id} />);
    expect(await screen.findByRole("region", { name: "Job view" })).toHaveTextContent("GLM 5.3 Flash");
  });

  it("marks a job whose CLI ran another model than the one asked for (3.1.7 N1)", () => {
    render(<JobsPanel jobs={[job({ id: "abcd", worker: "freebuff", model: "MiMo 2.6 Pro", modelActive: "DeepSeek V4.1 Flash Fast" }), job({ id: "bcde", worker: "freebuff", model: "GLM 5.3 Flash", modelActive: "GLM 5.3 Flash" })]} api={mk()} now={NOW} labelOf={labelOf} />);
    expect(screen.getAllByText(/^ran /)).toHaveLength(1);
    expect(screen.getByText("ran DeepSeek V4.1 Flash Fast")).toHaveAttribute("title", "Asked for MiMo 2.6 Pro; the Freebuff footer showed DeepSeek V4.1 Flash Fast");
  });
  it("queued jobs show as queued and have a Cancel button; finished ones do not", () => {
    render(<JobsPanel jobs={[job({ id: "aaaa", state: "queued", mode: "edit" }), job({ id: "bbbb", state: "done" })]} api={mk()} now={NOW} labelOf={labelOf} />);
    expect(screen.getByText("queued")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /cancel/i })).toHaveLength(1);
  });
  // 19 Dec: one stray click cancelled a running job; Cancel now asks once more before it acts.
  it("cancel asks for a second click, then calls api.jobsCancel(id)", async () => {
    const api = mk();
    render(<JobsPanel jobs={[job({ id: "abcd" })]} api={api} now={NOW} labelOf={labelOf} />);
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(api.jobsCancel).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Confirm cancel" }));
    expect(api.jobsCancel).toHaveBeenCalledWith("abcd");
  });
  it("clicking a job shows its output read-only, escaping HTML", async () => {
    const api = mk("<b>x</b>");
    render(<JobsPanel jobs={[job({ id: "abcd" })]} api={api} now={NOW} labelOf={labelOf} />);
    await userEvent.click(screen.getByRole("button", { name: /Claude Sonnet/ }));
    const pre = await screen.findByText("<b>x</b>");
    expect(pre.tagName).toBe("PRE");
    expect(pre.querySelector("b")).toBeNull();
    expect(api.jobsOutput).toHaveBeenCalledWith("abcd");
  });
  it("refreshes the output when the running job updates", async () => {
    const api = mk();
    const { rerender } = render(<JobsPanel jobs={[job({ id: "abcd" })]} api={api} now={NOW} labelOf={labelOf} />);
    await userEvent.click(screen.getByRole("button", { name: /Claude Sonnet/ }));
    await screen.findByText("out text");
    rerender(<JobsPanel jobs={[job({ id: "abcd", lastLine: "next" })]} api={api} now={NOW} labelOf={labelOf} />);
    await vi.waitFor(() => expect(api.jobsOutput).toHaveBeenCalledTimes(2));
  });
  describe("job view", () => {
    const open = (j: Job, api = mk()) => render(<JobsPanel jobs={[j]} api={api} now={NOW} labelOf={labelOf} sel={j.id} />);
    it("shows worker, state, elapsed, changed files and the full task, both collapsed by default", async () => {
      open(job({ id: "abcd", task: "line one\nline two", changedFiles: ["a.ts", "b.ts"], state: "done", endedAt: NOW }));
      const view = await screen.findByRole("region", { name: "Job view" });
      expect(view).toHaveTextContent("Claude Sonnet");
      expect(view).toHaveTextContent("done");
      expect(view).toHaveTextContent("1m 5s");
      const files = screen.getByText(/2 changed files/).closest("details")!;
      const task = screen.getByText("Task").closest("details")!;
      expect(files.open).toBe(false);
      expect(task.open).toBe(false);
      expect(files).toHaveTextContent("a.ts");
      expect(task).toHaveTextContent("line two");
      expect(screen.queryByRole("list", { name: /./ })).toBeNull();
    });
    it("shows the failure reason when a failed job produced no output", () => {
      open(job({ id: "abcd", worker: "antigravity", state: "error", endedAt: NOW, error: "antigravity asked for a tool approval", lastLine: "" }), mk(""));
      const pre = screen.getByLabelText("Job output");
      expect(pre).toHaveAttribute("role", "alert");
      expect(pre).toHaveTextContent("No output was captured");
      expect(pre).toHaveTextContent("antigravity asked for a tool approval");
      expect(screen.getAllByText(/antigravity asked for a tool approval/)).toHaveLength(1);
    });
    it("shows a placeholder when a finished job produced no output", async () => {
      open(job({ id: "abcd", state: "done", endedAt: NOW }), mk(""));
      expect(await screen.findByLabelText("Job output")).toHaveTextContent("No output was captured for this job.");
    });
    it("a back button returns to the job list", async () => {
      const onSel = vi.fn();
      render(<JobsPanel jobs={[job({ id: "abcd" })]} api={mk()} now={NOW} labelOf={labelOf} sel="abcd" onSel={onSel} />);
      await userEvent.click(await screen.findByRole("button", { name: /back/i }));
      expect(onSel).toHaveBeenCalledWith(null);
    });
    it("sticks to the bottom while running unless the user scrolled up", async () => {
      const api = mk("one");
      const dims = { scrollHeight: 1000, clientHeight: 100 };
      const sh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
      const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => dims.scrollHeight });
      Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => dims.clientHeight });
      try {
        const j = job({ id: "abcd" });
        const { rerender } = render(<JobsPanel jobs={[j]} api={api} now={NOW} labelOf={labelOf} sel="abcd" />);
        const pre = await screen.findByLabelText("Job output");
        await screen.findByText("one");
        expect(pre.scrollTop).toBe(1000);
        // user scrolls up
        pre.scrollTop = 0;
        fireEvent.scroll(pre);
        api.jobsOutput.mockResolvedValue("one\ntwo");
        dims.scrollHeight = 2000;
        await act(async () => { rerender(<JobsPanel jobs={[{ ...j, lastLine: "two" }]} api={api} now={NOW} labelOf={labelOf} sel="abcd" />); });
        await screen.findByText(/two/);
        expect(pre.scrollTop).toBe(0);
        // back near the bottom: sticks again
        pre.scrollTop = 1900;
        fireEvent.scroll(pre);
        api.jobsOutput.mockResolvedValue("one\ntwo\nthree");
        dims.scrollHeight = 3000;
        await act(async () => { rerender(<JobsPanel jobs={[{ ...j, lastLine: "three" }]} api={api} now={NOW} labelOf={labelOf} sel="abcd" />); });
        await screen.findByText(/three/);
        expect(pre.scrollTop).toBe(3000);
      } finally {
        if (sh) Object.defineProperty(HTMLElement.prototype, "scrollHeight", sh); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
        if (ch) Object.defineProperty(HTMLElement.prototype, "clientHeight", ch); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
      }
    });
  });
  it("job view shows tokens, cost and out-of-scope files", () => {
    const j = job({ id: "aaaa", state: "done", usage: { inputTokens: 12345, outputTokens: 450, costUsd: 0.0123 }, outOfScope: ["stray.txt"] });
    render(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} sel="aaaa" />);
    expect(screen.getByText("12.3k in / 450 out · $0.0123")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("stray.txt");
  });
  it("shows Copilot AIU and premium requests with explicit labels", () => {
    const j = job({ id: "cp", worker: "copilot", state: "done", endedAt: NOW, usage: { totalNanoAiu: 208039500, premiumRequests: 1 } });
    render(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} sel="cp" />);
    expect(screen.getByText("1 premium request · 0.208 AIU")).toBeInTheDocument();
  });
  it("shows usage unavailable for a Freebuff job with no per-job spend", () => {
    const j = job({ id: "fb", worker: "freebuff", state: "done", endedAt: NOW, usageStatus: "unavailable" });
    render(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} sel="fb" />);
    expect(screen.getByText("usage unavailable")).toBeInTheDocument();
  });
  it("shows Freebuff bridge, turn, completion, recovery and concurrency diagnostics", () => {
    const j = job({ id: "fb", worker: "freebuff", state: "done", endedAt: NOW, diagnostics: {
      start: { returnedAt: NOW - 64_000 },
      turn: { started: true, firstEventAt: NOW - 63_000, returnedAt: NOW - 60_000, completionProven: true, recoveredAt: NOW - 62_000 },
      cortexConcurrent: true,
    } });
    render(<JobsPanel jobs={[j]} api={mk()} now={NOW} labelOf={labelOf} sel="fb" />);
    const diag = screen.getByLabelText("Freebuff live diagnostics");
    expect(diag).toHaveTextContent(/Bridge ready\s*1s/);
    expect(diag).toHaveTextContent(/Turn started\s*2s/);
    expect(diag).toHaveTextContent(/Completion marker\s*yes/);
    expect(diag).toHaveTextContent(/Response recovered\s*yes/);
    expect(diag).toHaveTextContent(/Cortex \+ worker\s*yes/);
  });
});

describe("usageText", () => {
  it("shows token and cost usage, and no plan-hours reading", () => {
    expect(usageText({ durationMs: 5000 })).toBe("");
    expect(usageText({ inputTokens: 12345, outputTokens: 450, costUsd: 0.0123 })).toBe("12.3k in / 450 out · $0.0123");
  });
  it("labels Copilot AIU and premium requests explicitly", () => {
    expect(usageText({ totalNanoAiu: 208039500, premiumRequests: 1 })).toBe("1 premium request · 0.208 AIU");
    expect(usageText({ totalNanoAiu: 208039500, premiumRequests: 2 })).toBe("2 premium requests · 0.208 AIU");
  });
});

describe("JobsPanel worker outcome", () => {
  it("shows blocked or partial instead of done, and flags a quiet running job", () => {
    render(<JobsPanel jobs={[
      job({ id: "aaaa", state: "done", endedAt: NOW, report: { status: "blocked" } }),
      job({ id: "bbbb", state: "running", startedAt: NOW - 300000 }),
    ]} api={mk()} now={NOW} labelOf={labelOf} />);
    expect(screen.getByText("blocked")).toBeTruthy();
    expect(screen.getByText("no output 5m")).toBeTruthy();
    expect(screen.queryByText("done")).toBeNull();
  });
});

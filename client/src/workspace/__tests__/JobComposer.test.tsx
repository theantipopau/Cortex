import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { JobComposer } from "../JobComposer";
import type { WorkerInfo } from "../api";

const workers = [{ id: "copilot", label: "Copilot", enabled: true }] as unknown as WorkerInfo[];

afterEach(() => { try { localStorage.removeItem("cortex.draft.job"); } catch { /* storage unavailable */ } });

// 29 Nov: the unsent task is kept across remounts and cleared once the job starts.
describe("JobComposer draft", () => {
  it("restores an unsent task and clears it after the job starts", async () => {
    const jobsStart = vi.fn(async () => ({ jobId: "j1" }));
    const view = render(<JobComposer workers={workers} api={{ jobsStart } as never} now={0} onStarted={() => {}} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "review the diff" } });
    view.unmount();
    render(<JobComposer workers={workers} api={{ jobsStart } as never} now={0} onStarted={() => {}} />);
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("review the diff");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start job" })); });
    expect(jobsStart).toHaveBeenCalledWith(expect.objectContaining({ task: "review the diff" }));
    expect(localStorage.getItem("cortex.draft.job")).toBeNull();
  });
});

// 30 Nov: Antigravity and Copilot jobs started from the composer can pick a model too.
describe("JobComposer models", () => {
  it("offers Antigravity's models, defaults to the cheap one and sends the choice", async () => {
    const jobsStart = vi.fn(async () => ({ jobId: "j2" }));
    const ag = [{ id: "antigravity", label: "Antigravity", enabled: true, models: ["gemini-3.8-flash-low", "gemini-4-hydrogen-high"] }] as unknown as WorkerInfo[];
    render(<JobComposer workers={ag} api={{ jobsStart } as never} now={0} onStarted={() => {}} />);
    const pick = screen.getByRole("combobox", { name: "Antigravity model" });
    expect(pick).toHaveValue("gemini-3.8-flash-low");
    fireEvent.change(pick, { target: { value: "gemini-4-hydrogen-high" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), { target: { value: "research the cache" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start job" })); });
    expect(jobsStart).toHaveBeenCalledWith(expect.objectContaining({ worker: "antigravity", model: "gemini-4-hydrogen-high" }));
  });
});

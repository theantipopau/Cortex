import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ModelComparison, ResourceFlow, modelRows } from "./reports";
import type { Job, WorkerInfo } from "../api";

const now = 10 * 3_600_000;
const job = (id: string, worker: string, extra: Partial<Job> = {}): Job =>
  ({ id, worker, task: "t", mode: "read", state: "done", startedAt: now - 60_000, endedAt: now - 30_000, ...extra } as Job);
const workers = [{ id: "claude-sonnet", label: "Claude Sonnet" }, { id: "freebuff", label: "Freebuff" }, { id: "groq", label: "Groq" }] as WorkerInfo[];

describe("reports", () => {
  it("names the fixed model of Claude workers instead of Unavailable", () => {
    const rows = modelRows({ jobs: [job("a", "claude-sonnet"), job("b", "freebuff", { model: "DeepSeek V4.1 Flash" })], workers, now, range: "24h" });
    expect(rows.map((r) => r.model).sort()).toEqual(["DeepSeek V4.1 Flash", "Sonnet 5.5"]);
    render(<ModelComparison jobs={[job("a", "claude-sonnet")]} workers={workers} now={now} />);
    expect(screen.getByRole("table")).toHaveTextContent("Sonnet 5.5");
  });

  it("collapses workers with no jobs into one idle line", () => {
    render(<ResourceFlow telemetry={null} jobs={[job("a", "freebuff")]} workers={workers} snaps={{}} now={now} onOpenWorker={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Open Freebuff jobs/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open Groq jobs/ })).toBeNull();
    expect(screen.getByLabelText("Idle workers: 2")).toHaveTextContent("Groq");
  });
});

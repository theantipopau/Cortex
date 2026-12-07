import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { UsageTab, routingShare } from "../UsageTab";
import type { Snapshot } from "../../overlay/types";

const NOW = Date.parse("2026-11-02T12:00:00Z");
const snap = (source: string, data: unknown): Snapshot => ({ source, health: "ok", at: NOW, data });

describe("UsageTab", () => {
  // 29 Nov: a routing share bar shows how the last 7 days of jobs split across workers.
  it("shows the last 7 days of jobs per worker, busiest first", () => {
    const day = 24 * 3600_000;
    const jobs = [
      { worker: "freebuff", startedAt: NOW - day }, { worker: "freebuff", startedAt: NOW - 2 * day },
      { worker: "freebuff", startedAt: NOW - 3 * day }, { worker: "copilot", startedAt: NOW - day },
      { worker: "groq", startedAt: NOW - 8 * day },
    ];
    expect(routingShare(jobs, NOW)).toEqual([{ worker: "freebuff", n: 3 }, { worker: "copilot", n: 1 }]);
    render(<UsageTab snaps={{}} now={NOW} jobs={jobs} />);
    expect(screen.getByRole("img", { name: "freebuff 3, copilot 1" })).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("shows each source's windows with used percent, amounts, model and reset", () => {
    const snaps = {
      "claude-pane-usage": snap("claude-pane-usage", {
        windows: [{ label: "Claude · week", percentUsed: 86.4, resetsAt: new Date(NOW + 2 * 3600_000).toISOString() }],
      }),
      "codex-usage": snap("codex-usage", {
        windows: [{ label: "Codex · month", percentUsed: 82, resetsAt: new Date(NOW + 3 * 3600_000).toISOString(), note: "Free plan" }],
      }),
      "antigravity-usage": snap("antigravity-usage", {
        windows: [{ label: "Gemini · week", percentUsed: 12, resetsAt: new Date(NOW + 30 * 60_000).toISOString() }],
      }),
      "freebuff-usage": snap("freebuff-usage", {
        windows: [{ label: "Freebuff · session hours", used: 41, limit: 53, unit: "h", model: "GLM 5.3 Flash" }],
      }),
    };
    render(<UsageTab snaps={snaps} now={NOW} />);
    expect(screen.getByText("Claude · week")).toBeInTheDocument();
    expect(screen.getByText("86%")).toBeInTheDocument();
    expect(screen.getByText("resets in 2h 0m")).toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Claude · week" })).toHaveAttribute("aria-valuenow", "86");
    expect(screen.getByText("Codex · month")).toBeInTheDocument();
    expect(screen.getByText("82%")).toBeInTheDocument();
    expect(screen.getByText("resets in 3h 0m")).toBeInTheDocument();
    expect(screen.getByText("Free plan")).toBeInTheDocument();
    expect(screen.getByText("41/53 h · GLM 5.3 Flash")).toBeInTheDocument();
    expect(screen.getByText("77%")).toBeInTheDocument();
    expect(screen.getByText("resets in 30m")).toBeInTheDocument();
  });

  it("shows an empty state per source when no snapshot has windows", () => {
    render(<UsageTab snaps={{}} now={NOW} />);
    expect(screen.getAllByText("No usage data yet")).toHaveLength(3);
    expect(screen.getByText(/Run a Groq job/)).toBeInTheDocument();
    expect(screen.getByText(/No reading yet/)).toBeInTheDocument();
    expect(screen.getByText(/no monthly balance from Copilot/)).toBeInTheDocument();
  });
});

  it("shows the age of a Freebuff reading", () => {
    const snaps = { "freebuff-usage": snap("freebuff-usage", { capturedAt: new Date(NOW - 120_000).toISOString(), windows: [{ label: "Freebuff · session hours", used: 41, limit: 53, unit: "h" }] }) };
    render(<UsageTab snaps={snaps} now={NOW} />);
    expect(screen.getByText(/as of 2m ago/)).toBeInTheDocument();
  });

  it("prefers the daily Freebuff balance over session hours", () => {
    const snaps = {
      "freebuff-balance": snap("freebuff-balance", { capturedAt: new Date(NOW - 60_000).toISOString(), windows: [{ label: "Freebuff · daily freebucks", used: 60, limit: 265, unit: "FB", resetsAt: new Date(NOW + 3 * 3600_000).toISOString() }] }),
      "freebuff-usage": snap("freebuff-usage", { windows: [{ label: "Freebuff · session hours", used: 41, limit: 53, unit: "h" }] }),
    };
    render(<UsageTab snaps={snaps} now={NOW} />);
    expect(screen.getByText(/60\/265 FB/)).toBeInTheDocument();
    expect(screen.getByText(/resets in 3h 0m/)).toBeInTheDocument();
    expect(screen.queryByText(/41\/53 h/)).toBeNull();
  });

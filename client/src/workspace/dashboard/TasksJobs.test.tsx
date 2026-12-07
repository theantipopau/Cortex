import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Job, OverlayApi, TaskJobSummary, TaskSnapshot, TaskStatus, TaskView } from "../api";
import { TasksJobsPanel, taskSpend } from "./TasksJobs";

const NOW = Date.parse("2026-11-06T12:00:00.000Z");

const summaryJob = (over: Partial<TaskJobSummary> & Pick<TaskJobSummary, "id" | "worker" | "state">): TaskJobSummary => ({
  mode: "edit", startedAt: NOW - 600_000, endedAt: NOW - 300_000, ...over,
});

const task = (over: Partial<TaskView> & Pick<TaskView, "id" | "title" | "status">): TaskView => ({
  projectId: "p1", description: "", acceptanceCriteria: [], dependencyIds: [], dependencies: [],
  linkedJobIds: [], linkedJobCount: 0, jobs: [], latestJob: null, activeJob: null, worker: null,
  reason: "", nextAction: "", blockedBy: [], warnings: [],
  review: { state: "pending", evidence: [], createdAt: NOW - 3_600_000 },
  resultReadAt: null, archived: false, createdAt: NOW - 3_600_000, updatedAt: NOW - 60_000,
  ...over,
});

const snapshot = (tasks: TaskView[]): TaskSnapshot => {
  const count = (status: TaskStatus) => tasks.filter((entry) => !entry.archived && entry.status === status).length;
  return {
    summary: {
      ready: count("ready"), running: count("running"), blocked: count("blocked"),
      awaiting_review: count("awaiting_review"), completed: count("completed"),
      total: tasks.filter((entry) => !entry.archived).length, archived: tasks.filter((entry) => entry.archived).length,
    },
    tasks, recent: [],
  };
};

const job = (over: Partial<Job> & Pick<Job, "id" | "worker">): Job => ({
  task: "Review the API contract", mode: "read", state: "done", startedAt: NOW - 900_000,
  endedAt: NOW - 600_000, lastLine: "", unrestricted: false, ...over,
});

const api = {
  tasksList: vi.fn(async () => null),
  tasksCreate: vi.fn(async () => null),
  taskAccept: vi.fn(async () => null),
  taskRequestChanges: vi.fn(async () => null),
  taskMarkBlocked: vi.fn(async () => null),
  taskReopen: vi.fn(async () => null),
  taskArchive: vi.fn(async () => null),
  taskAttachJob: vi.fn(async () => null),
  jobsOutput: vi.fn(async () => ""),
  jobsCancel: vi.fn(async () => undefined),
} as unknown as OverlayApi;

const base = {
  api, snapshot: snapshot([]), jobs: [] as Job[], workers: [], now: NOW,
  tab: "tasks" as const, onTab: vi.fn(), selectedTaskId: null, onSelectTask: vi.fn(),
  selectedJobId: null, onSelectJob: vi.fn(), onOpenJobOutput: vi.fn(), onRefresh: vi.fn(),
};

describe("tasks and jobs panel", () => {
  it("shows a clean empty state and does not launch work when creating a task", async () => {
    const user = userEvent.setup();
    render(<TasksJobsPanel {...base} />);
    expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /new task/i }));
    expect(screen.getByLabelText("New task")).toBeInTheDocument();
    expect(screen.getByText(/does not start a worker or schedule anything/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
  });

  it("groups mixed task states and collapses completed tasks", async () => {
    const user = userEvent.setup();
    const completed = Array.from({ length: 5 }, (_, i) => task({
      id: `tsk_completed${i}`, title: `Completed outcome ${i + 1}`, status: "completed",
      review: { state: "accepted", acceptedAt: NOW - i * 1000, reviewedBy: "Alex", evidence: [], createdAt: NOW - 5000 },
    }));
    const tasks = [
      task({ id: "tsk_ready", title: "Draft the docs", status: "ready", nextAction: "Delegate a job when this step is next." }),
      task({ id: "tsk_running", title: "Wire the projection", status: "running", worker: "codex", linkedJobCount: 1, reason: "codex is running" }),
      task({ id: "tsk_blocked", title: "Ship the installer", status: "blocked", reason: "Waiting on the release checklist", nextAction: "Finish the prerequisite task first." }),
      task({ id: "tsk_review", title: "Review the result", status: "awaiting_review", reason: "Result ready for review" }),
      ...completed,
    ];
    const onSelectTask = vi.fn();
    render(<TasksJobsPanel {...base} snapshot={snapshot(tasks)} onSelectTask={onSelectTask} />);
    expect(screen.getByRole("region", { name: "Ready tasks" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Running tasks" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Blocked tasks" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Awaiting review tasks" })).toBeInTheDocument();
    expect(screen.getByText(/1 running · 1 blocked · 1 awaiting review/)).toBeInTheDocument();
    expect(screen.getByText("Completed outcome 1")).toBeInTheDocument();
    expect(screen.queryByText("Completed outcome 5")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /view completed \(5\)/i }));
    expect(screen.getByText("Completed outcome 5")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Ship the installer/ }));
    expect(onSelectTask).toHaveBeenCalledWith("tsk_blocked");
  });

  it("keeps a long title and blocker readable and activates a card from the keyboard", async () => {
    const user = userEvent.setup();
    const longTitle = "Prepare a complete handoff of the task board including every dependency, review decision and known limitation";
    const longBlocker = "Waiting on the release checklist because the installer smoke test needs a runner that is not available in this workspace";
    const onSelectTask = vi.fn();
    render(<TasksJobsPanel {...base} snapshot={snapshot([task({
      id: "tsk_long", title: longTitle, status: "blocked", reason: longBlocker, nextAction: "Finish the prerequisite task first.",
    })])} onSelectTask={onSelectTask} />);
    const card = screen.getByRole("button", { name: new RegExp(longTitle.slice(0, 30)) });
    expect(card).toHaveTextContent(longBlocker);
    card.focus();
    expect(card).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onSelectTask).toHaveBeenCalledWith("tsk_long");
  });

  it("separates claims, observed evidence and the decision, and requires a note for warnings", async () => {
    const user = userEvent.setup();
    const latest = summaryJob({
      id: "job2", worker: "codex", state: "done", summary: "I updated the board and tests pass.",
      changedFiles: ["src/board.tsx", "src/board.test.tsx"], changedFilesError: true,
      validators: [],
    });
    const reviewTask = task({
      id: "tsk_review", title: "Review the board result", status: "awaiting_review",
      acceptanceCriteria: [],
      linkedJobIds: ["job1", "job2"], linkedJobCount: 2,
      jobs: [summaryJob({ id: "job1", worker: "codex", state: "error", error: "first attempt failed" }), latest],
      latestJob: latest, worker: "codex", reason: "Result ready for review", nextAction: "Review the evidence and accept or request changes.",
      warnings: [
        { code: "changedFilesError", severity: "action", title: "File change detection was limited", detail: "The app could not compare the worktree reliably." },
        { code: "no_acceptance_criteria", severity: "info", title: "No acceptance criteria recorded", detail: "Acceptance needs a short completion note." },
      ],
      review: { state: "pending", evidence: [], createdAt: NOW - 5000 },
    });
    render(<TasksJobsPanel {...base} snapshot={snapshot([reviewTask])} selectedTaskId="tsk_review" />);
    expect(screen.getByRole("heading", { name: "Claims, evidence and decision" })).toBeInTheDocument();
    expect(screen.getByText("Worker-reported claims")).toBeInTheDocument();
    expect(screen.getByText("App-observed evidence")).toBeInTheDocument();
    expect(screen.getByText("Your review decision")).toBeInTheDocument();
    expect(screen.getByText(/Opening a result is not acceptance/)).toBeInTheDocument();
    expect(screen.getByText(/No validator results were recorded/)).toBeInTheDocument();
    expect(screen.getByText("File change detection was limited")).toBeInTheDocument();
    expect(screen.getAllByText("Attempt 1").length + screen.getAllByText("Attempt 2").length).toBe(2);
    expect(screen.getAllByRole("button", { name: "Open full job output" })).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Accept result" }));
    const accept = screen.getByRole("button", { name: "Accept and complete" });
    expect(accept).toBeDisabled();
    await user.type(screen.getByLabelText(/Completion note/), "I checked the board and the two edited files by hand.");
    expect(accept).toBeEnabled();
    await user.click(accept);
    await waitFor(() => expect(api.taskAccept).toHaveBeenCalledWith("tsk_review", { note: "I checked the board and the two edited files by hand." }));
  });

  it("shows accepted tasks with reopen and archive, and no accept action", async () => {
    const user = userEvent.setup();
    const completed = task({
      id: "tsk_done", title: "Accepted outcome", status: "completed", resultReadAt: NOW - 1000,
      review: {
        state: "accepted", acceptedAt: NOW - 500, reviewedBy: "Alex", note: "Verified the output.",
        evidence: [{ jobId: "job1", worker: "codex", state: "done", endedAt: NOW - 600 }], createdAt: NOW - 5000,
      },
    });
    render(<TasksJobsPanel {...base} snapshot={snapshot([completed])} selectedTaskId="tsk_done" />);
    expect(screen.getByText(/Accepted by Alex/)).toBeInTheDocument();
    expect(screen.getByText(/Verified the output/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept result" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(api.taskArchive).toHaveBeenCalledWith("tsk_done"));
  });

  it("offers attach for unlinked jobs and opens full output from an attempt", async () => {
    const user = userEvent.setup();
    const onOpenJobOutput = vi.fn();
    const latest = summaryJob({ id: "job2", worker: "codex", state: "done", summary: "Done." });
    const linked = task({
      id: "tsk_linked", title: "Link evidence", status: "awaiting_review", latestJob: latest,
      jobs: [latest], linkedJobIds: ["job2"], linkedJobCount: 1,
    });
    const attachable = job({ id: "job3", worker: "freebuff", state: "done" });
    render(<TasksJobsPanel {...base} snapshot={snapshot([linked])} jobs={[attachable]} selectedTaskId="tsk_linked" onOpenJobOutput={onOpenJobOutput} />);
    expect(screen.getByRole("option", { name: /freebuff/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open full job output" }));
    expect(onOpenJobOutput).toHaveBeenCalledWith("job2");
  });

  it("keeps archived tasks out of active groups and preserves their evidence", async () => {
    const user = userEvent.setup();
    const archived = task({
      id: "tsk_arch", title: "Archived outcome", status: "completed", archived: true, archivedAt: NOW - 1000,
      review: { state: "accepted", acceptedAt: NOW - 2000, reviewedBy: "Alex", evidence: [{ jobId: "job1", worker: "codex", state: "done" }], createdAt: NOW - 5000 },
    });
    const onSelectTask = vi.fn();
    const { rerender } = render(<TasksJobsPanel {...base} snapshot={snapshot([archived])} onSelectTask={onSelectTask} />);
    expect(screen.queryByText("Archived outcome")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show archived" }));
    expect(screen.getByText("Archived outcome")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Archived outcome/ }));
    expect(onSelectTask).toHaveBeenCalledWith("tsk_arch");
    rerender(<TasksJobsPanel {...base} snapshot={snapshot([archived])} selectedTaskId="tsk_arch" />);
    expect(screen.getByText("Accepted evidence references (1)")).toBeInTheDocument();
  });

  it("presents a failed latest attempt as a failure and makes Request changes primary", async () => {
    const user = userEvent.setup();
    const latest = summaryJob({ id: "job_fail", worker: "freebuff", state: "no_output", summary: "no output: turn-not-started" });
    const failed = task({
      id: "tsk_fail", title: "Summarise README.md", status: "awaiting_review", acceptanceCriteria: ["Three bullets"],
      latestJob: latest, jobs: [latest], linkedJobIds: ["job_fail"], linkedJobCount: 1, worker: "freebuff",
      nextAction: "Inspect the job, then retry or route to another worker.",
    });
    render(<TasksJobsPanel {...base} snapshot={snapshot([failed])} selectedTaskId="tsk_fail" />);
    expect(screen.getByText(/Attempt failed: no output/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request changes" })).toHaveClass("task-primary");
    expect(screen.queryByRole("button", { name: "Accept result" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Accept anyway" }));
    const accept = screen.getByRole("button", { name: "Accept and complete" });
    expect(accept).toBeDisabled();
    await user.type(screen.getByLabelText(/Completion note/), "I checked the job output and accept that no work was done.");
    expect(accept).toBeEnabled();
  });

  it("shows the failed attempt on the task card", () => {
    const latest = summaryJob({ id: "job_fail", worker: "freebuff", state: "error", error: "bridge crashed" });
    const failed = task({
      id: "tsk_fail", title: "Summarise README.md", status: "awaiting_review",
      latestJob: latest, jobs: [latest], linkedJobIds: ["job_fail"], linkedJobCount: 1,
    });
    render(<TasksJobsPanel {...base} snapshot={snapshot([failed])} />);
    expect(screen.getByText("Attempt failed: error")).toBeInTheDocument();
  });

  it("shows the jobs execution list under the Jobs tab", async () => {
    render(<TasksJobsPanel {...base} tab="jobs" jobs={[job({ id: "job1", worker: "codex" })]} snapshot={snapshot([])} />);
    const jobsTab = screen.getByRole("tab", { name: /Jobs/ });
    expect(jobsTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("region", { name: "Jobs" })).toBeInTheDocument();
  });
});

// 29 Nov: a task's spend sums usage over every linked job, across attempts.
describe("taskSpend", () => {
  it("sums tokens and costs over linked jobs only", () => {
    const jobs = [
      { id: "a", usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.01 } },
      { id: "b", usage: { inputTokens: 500, premiumRequests: 1 } },
      { id: "c", usage: { inputTokens: 9999 } },
      { id: "d" },
    ];
    expect(taskSpend(["a", "b", "d"], jobs)).toEqual({ inputTokens: 1500, outputTokens: 200, costUsd: 0.01, premiumRequests: 1 });
    expect(taskSpend(["d"], jobs)).toBeNull();
  });

  // 6 Dec render audit: the Jobs tab ended with "1 running · 1 blocked · ... Task counts", which read as job counts.
  it("shows task counts under the Tasks tab only", () => {
    const { rerender } = render(<TasksJobsPanel {...base} />);
    expect(screen.getByText(/Task counts, not a work estimate/)).toBeInTheDocument();
    rerender(<TasksJobsPanel {...base} tab="jobs" jobs={[job({ id: "job1", worker: "codex" })]} />);
    expect(screen.queryByText(/Task counts, not a work estimate/)).toBeNull();
  });
});

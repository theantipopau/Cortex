import { describe, expect, it } from "vitest";
import type { Job, TaskView } from "../api";
import { attentionItems } from "./attention";

const NOW = Date.parse("2026-11-06T12:00:00.000Z");
const job = (over: Partial<Job> = {}): Job => ({
  id: "job1", worker: "codex", task: "Implement the board", mode: "edit", state: "done",
  startedAt: NOW - 60_000, endedAt: NOW - 30_000, lastLine: "", result: "done", unrestricted: false, ...over,
});
const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: "tsk_abcdef123456", projectId: "p1", title: "Board result", description: "", acceptanceCriteria: ["Board renders"],
  dependencyIds: [], dependencies: [], linkedJobIds: ["job1"], linkedJobCount: 1, jobs: [], latestJob: null,
  activeJob: null, worker: "codex", status: "awaiting_review", reason: "Result ready for review", nextAction: "Review it.",
  blockedBy: [], warnings: [], review: { state: "pending", evidence: [], createdAt: NOW - 60_000 },
  resultReadAt: null, archived: false, createdAt: NOW - 60_000, updatedAt: NOW - 30_000, ...over,
});
const build = (tasks: TaskView[], jobs: Job[] = [job()]) => attentionItems({
  gauges: [], nodes: [], jobs, snaps: {}, allowed: null, workers: [], exitNotice: null, tasks, now: NOW,
});

describe("task attention deduplication", () => {
  it("replaces the unread job result with one task review item", () => {
    const items = build([task()]);
    expect(items.map((item) => item.id)).toEqual(["task-review:tsk_abcdef123456"]);
    expect(items[0]).toMatchObject({ kind: "task", severity: "action", category: "Task" });
    expect(items[0]!.action).toEqual({ label: "Review task", target: "task", taskId: "tsk_abcdef123456" });
    expect(items[0]!.detail).toMatch(/result not opened yet/i);
  });

  it("distinguishes a read result that is still awaiting a decision and never escalates it to critical", () => {
    const items = build([task({ resultReadAt: NOW - 10_000 })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "task-review:tsk_abcdef123456", severity: "info" });
    expect(items[0]!.detail).toMatch(/review decision is still pending/i);
  });

  it("suppresses a linked job failure already represented by its task", () => {
    const failed = job({ state: "no_output", result: undefined });
    const items = build([task()], [failed]);
    expect(items.some((item) => item.id === "no_output:job1")).toBe(false);
    expect(items.map((item) => item.id)).toEqual(["task-review:tsk_abcdef123456"]);
  });

  it("keeps an unlinked job result as its own attention item", () => {
    const items = build([], [job({ id: "job2" })]);
    expect(items.map((item) => item.id)).toEqual(["review:job2"]);
    expect(items[0]!.action.target).toBe("job");
  });

  it("does not emit a task review item for completed or archived tasks", () => {
    expect(build([task({ status: "completed", review: { state: "accepted", acceptedAt: NOW, evidence: [], createdAt: NOW } })])).toEqual([]);
    expect(build([task({ archived: true, archivedAt: NOW })])).toEqual([]);
  });
});

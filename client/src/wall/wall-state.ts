import type { CortexActivityInfo } from "../workspace/cortexActivity";
import { parsePlan, type PlanStep } from "../workspace/dashboard/model";
import type { WallState } from "./wall-types";

/** Subscribe first, then hydrate: a response older than an already-seen update is stale. */
export function acceptWallState(previous: WallState | null, incoming: WallState | null | undefined): WallState | null {
  if (!incoming || !Number.isInteger(incoming.revision) || incoming.revision < 0) return previous;
  if (previous && incoming.revision <= previous.revision) return previous;
  return incoming;
}

export function wallCortex(state: WallState): CortexActivityInfo {
  const advisor = state.project?.panes.find((pane) => pane.kind === "advisor");
  const open = state.jobs.filter((job) => job.state === "queued" || job.state === "running").length;
  if (!advisor) return { state: "off", label: "offline", open, working: false };
  const pane = advisor.state ?? "starting";
  if (pane === "starting") return { state: "starting", label: "starting", open, working: false };
  if (pane === "exited" || pane === "error") return { state: pane, label: pane, open, working: false };
  const startup = state.engine?.startup;
  if (startup === "starting" || startup === "initialising" || startup === "retrying" || startup === "uncertain") {
    return { state: "starting", label: "starting", open, working: false };
  }
  if (startup === "blocked" || startup === "error") return { state: "error", label: "error", open, working: false };
  if (open > 0) return { state: "running", label: "delegating", open, working: false };
  return { state: "idle", label: "ready", open, working: false };
}

export interface WallActivityItem {
  id: string;
  at: number;
  title: string;
  detail: string;
  state: string;
  worker: string | null;
}

/** Derived from the existing job, delegate and Attention records; nothing is invented. */
export function wallActivity(state: WallState, limit = 30): WallActivityItem[] {
  const items: WallActivityItem[] = [];
  const workerName = (id: string | null | undefined) => state.workers.find((w) => w.id === id)?.label ?? id ?? "Cortex";
  for (const job of state.jobs) {
    const at = job.endedAt ?? job.startedAt;
    if (!Number.isFinite(at)) continue;
    items.push({
      id: `job:${job.id}`,
      at,
      title: `${workerName(job.worker)} ${job.state === "running" || job.state === "queued" ? "started" : job.state}`,
      detail: job.task,
      state: job.state,
      worker: job.worker,
    });
  }
  for (const attempt of state.delegates) {
    items.push({
      id: `delegate:${attempt.id}`,
      at: attempt.at,
      title: `${workerName(attempt.worker)} delegate ${attempt.accepted ? "accepted" : "rejected"}`,
      detail: attempt.accepted ? "Job accepted by the router." : attempt.rejectionReason || "No rejection reason was recorded.",
      state: attempt.accepted ? "accepted" : "rejected",
      worker: attempt.worker,
    });
  }
  for (const item of state.attention.items) {
    items.push({
      id: `attention:${item.id}`,
      at: item.updatedAt || item.detectedAt,
      title: item.title,
      detail: item.detail,
      state: item.severity,
      worker: item.sourceId || null,
    });
  }
  return items.sort((a, b) => b.at - a.at).slice(0, Math.max(1, limit));
}

export interface WallPlan {
  parsed: PlanStep | null;
  steps: { text: string; done: boolean }[];
}

/** A display-only checklist parser; it never writes or infers plan progress. */
export function planChecklist(plan: string | null | undefined): WallPlan {
  const parsed = parsePlan(plan);
  if (typeof plan !== "string" || !plan.trim()) return { parsed, steps: [] };
  const steps = plan.split(/\r?\n/).map((line) => {
    const match = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    return match && match[2]!.trim() ? { done: match[1]!.toLowerCase() === "x", text: match[2]!.trim() } : null;
  }).filter((step): step is { done: boolean; text: string } => !!step);
  return { parsed, steps };
}

export function jobLocks(job: { powers?: string[] }): string[] {
  return (job.powers ?? []).filter((power) => power === "unreal" || power === "blender");
}

export function jobScope(job: { files?: string[] }): string {
  return job.files?.length ? job.files.join(" · ") : "Unscoped";
}

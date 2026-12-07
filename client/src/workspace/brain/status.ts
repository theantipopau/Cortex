import type { Job } from "../api";

/** working = running job, queued = only queued jobs, idle = available (no manual pane, or its pane running) with no job, else the manual pane's state (starting/exited/error). */
export function workerStatus(workerId: string, paneState: string | undefined, jobs: Job[]): string {
  const mine = jobs.filter((j) => j.worker === workerId);
  if (mine.some((j) => j.state === "running")) return "working";
  if (mine.some((j) => j.state === "queued")) return "queued";
  return paneState === undefined || paneState === "running" ? "idle" : paneState;
}

/** The most telling of several worker statuses: working > queued > worst pane state > idle. */
export function bestStatus(states: string[]): string {
  const order = ["working", "queued", "error", "exited", "starting", "idle"];
  return order.find((s) => states.includes(s)) ?? states[0] ?? "off";
}

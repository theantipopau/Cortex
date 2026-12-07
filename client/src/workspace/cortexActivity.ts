import type { Job, PaneInfo, PtyState } from "./api";
import { PULSE_MS, type ActivitySnapshot } from "./brain/activity";

export type CortexActivityState = "off" | "starting" | "exited" | "error" | "idle" | "running";

export interface CortexActivityInfo {
  /** StatusStrip-compatible state: idle means the pane is alive but the agent is not working. */
  state: CortexActivityState;
  /** Single vocabulary used by the terminal badge, map core and footer. */
  label: "offline" | "starting" | "ready" | "working" | "delegating" | "exited" | "error";
  open: number;
  /** True only while the advisor is actively producing output. */
  working: boolean;
}

/** One source of truth for what Cortex is doing; PTY liveness is not the same as agent activity. */
export function cortexActivity({
  advisor,
  pty,
  jobs = [],
  activity = {},
  now = Date.now(),
}: {
  advisor?: PaneInfo;
  pty?: PtyState;
  jobs?: Job[];
  activity?: ActivitySnapshot;
  now?: number;
}): CortexActivityInfo {
  const open = jobs.filter((j) => j.state === "queued" || j.state === "running").length;
  if (!advisor) return { state: "off", label: "offline", open, working: false };

  const pane = pty ?? "starting";
  if (pane === "starting") return { state: "starting", label: "starting", open, working: false };
  if (pane === "exited" || pane === "error") return { state: pane === "exited" ? "exited" : "error", label: pane, open, working: false };
  if (open > 0) return { state: "running", label: "delegating", open, working: false };

  const last = activity[advisor.paneId]?.lastAt ?? 0;
  if (last && now - last <= PULSE_MS) return { state: "running", label: "working", open, working: true };
  return { state: "idle", label: "ready", open, working: false };
}

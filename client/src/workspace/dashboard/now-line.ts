import type { Decision, EngineInfo, Job, TaskView, WorkerInfo } from "../api";
import { jobModel } from "./worker-model";

export type NowTone = "you" | "down" | "busy" | "idle";
export interface NowLine { tone: NowTone; text: string; target: "input" | "cortex" | "jobs" | null }

const mins = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

/**
 * One plain sentence about what Cortex is doing right now, built only from
 * state the app already holds (engine, jobs, decisions, run). No model call.
 * Order: what needs the user, then what is broken, then work, then idle.
 */
/** Cut on a word and mark the cut, so a goal never ends mid-word. */
export const clip = (text: string, max: number) => {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max * 0.6 ? cut.lastIndexOf(" ") : max).replace(/[ ,;:.-]+$/, "")}…`;
};

export function nowLine({ eng, working, jobs, reviews, workers, run, now, planSteps = 0 }: {
  /** Open plan.md steps addressed to the user. */
  planSteps?: number;
  eng: EngineInfo; working: boolean; jobs: Job[]; decisions: Decision[]; reviews: TaskView[];
  workers: WorkerInfo[]; run: { goal: string; remainingMs: number } | null; now: number;
}): NowLine {
  const label = (id: string) => workers.find((w) => w.id === id)?.label ?? id;
  // Decisions are not repeated here: the Your input tile and the chat card already show them (6 Dec, D-12 three times).
  if (eng.cortexDown) return { tone: "down", text: "Cortex is not running. Open the Cortex pane or pick another engine.", target: "cortex" };
  if (eng.startup === "blocked" || eng.startup === "error") return { tone: "down", text: `Cortex is stuck at startup${eng.startupDetail ? `: ${eng.startupDetail}` : ""}. Answer it in the Cortex pane.`, target: "cortex" };
  const live = jobs.filter((j) => j.state === "running" || j.state === "queued");
  // The Claude CLI prints its own 5-hour warning in the pane footer; repeat it where it is seen.
  const limit = typeof eng.sessionPct === "number" && eng.sessionPct >= 90 && String(eng.engine).startsWith("claude") ? ` Claude 5-hour limit at ${Math.round(eng.sessionPct)}%.` : "";
  // Goals often start with "Autopilot:" already (13 Nov: "Autopilot: Autopilot: Packaged bot cost").
  const runText = `${run ? ` Autopilot: ${clip(String(run.goal).replace(/^\s*autopilot\s*:\s*/i, ""), 70)}, ${mins(run.remainingMs)} left.` : ""}${limit}`;
  if (live.length) {
    const named = (j: Job) => { const m = jobModel(j); return m && !label(j.worker).toLowerCase().includes(m.toLowerCase()) ? ` (${m})` : ""; };
    const parts = live.slice(0, 3).map((j) => `${label(j.worker)}${named(j)} ${j.state === "queued" ? "queued" : `${mins(now - j.startedAt)}`}`);
    return { tone: "busy", text: `Running ${live.length} job${live.length === 1 ? "" : "s"}: ${parts.join(", ")}${live.length > 3 ? ", ..." : ""}.${runText}`, target: "jobs" };
  }
  if (working) return { tone: "busy", text: `Cortex is thinking.${runText}`, target: "cortex" };
  if (reviews.length) return { tone: "you", text: `${reviews.length} task${reviews.length === 1 ? "" : "s"} waiting for your review.`, target: "input" };
  if (planSteps) return { tone: "you", text: `${planSteps} plan step${planSteps === 1 ? " is" : "s are"} waiting on you.${runText}`, target: "input" };
  const last = jobs.filter((j) => j.endedAt !== undefined).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
  return { tone: "idle", text: `Idle.${last ? ` Last job finished ${mins(now - (last.endedAt ?? now))} ago (${label(last.worker)}).` : ""}${runText}`, target: null };
}

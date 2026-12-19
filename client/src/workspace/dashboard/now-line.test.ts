import { describe, expect, it } from "vitest";
import { nowLine } from "./now-line";
import type { Decision, EngineInfo, Job, TaskView, WorkerInfo } from "../api";

const eng = { engine: "claude", auto: true, suggest: null, startup: "ready" } as EngineInfo;
const workers = [{ id: "freebuff", label: "Freebuff" }, { id: "claude-sonnet", label: "Claude Sonnet" }] as WorkerInfo[];
const now = 5 * 3_600_000;
const base = { eng, working: false, jobs: [] as Job[], decisions: [] as Decision[], reviews: [] as TaskView[], workers, run: null, now };
const dec = (id: string, at: number) => ({ id, question: "Commit the PIE evidence?", createdAt: at, options: [], recommended: null, blocking: false, state: "open", context: "" }) as Decision;

describe("nowLine", () => {
  // 6 Dec: D-12 showed three times (Your input tile, this line, the chat card). The tile owns decisions;
  // this line says what Cortex is doing.
  it("leaves waiting decisions to the Your input tile", () => {
    const l = nowLine({ ...base, decisions: [dec("D-30", now - 5 * 60000), dec("D-29", now - 27 * 60000)], jobs: [{ id: "a", worker: "freebuff", state: "running", startedAt: now } as Job] });
    expect(l.tone).toBe("busy");
    expect(l.text).not.toContain("D-29");
    expect(l.text).toContain("Freebuff");
    expect(nowLine({ ...base, decisions: [dec("D-30", now)] }).tone).toBe("idle");
  });
  // 19 Dec: "Claude Sonnet (Sonnet) 4 min" repeated the model the worker name already says.
  it("drops a model the worker name already contains", () => {
    const l = nowLine({ ...base, jobs: [{ id: "a", worker: "claude-sonnet", model: "sonnet", state: "running", startedAt: now - 4 * 60000 } as Job] });
    expect(l.text).toBe("Running 1 job: Claude Sonnet 4 min.");
  });
  it("says when Cortex is down or stuck", () => {
    expect(nowLine({ ...base, eng: { ...eng, cortexDown: true } }).tone).toBe("down");
    expect(nowLine({ ...base, eng: { ...eng, startup: "blocked", startupDetail: "repository trust confirmation" } }).text).toContain("repository trust confirmation");
  });
  it("names running jobs with worker and model, and the run", () => {
    const l = nowLine({ ...base, run: { goal: "Fix bots", remainingMs: 40 * 60000 }, jobs: [{ id: "a", worker: "claude-sonnet", state: "running", startedAt: now - 3 * 60000 } as Job, { id: "b", worker: "freebuff", model: "DeepSeek V4.1 Flash", state: "queued", startedAt: now } as Job] });
    expect(l.text).toBe("Running 2 jobs: Claude Sonnet (Sonnet 5.5) 3 min, Freebuff (DeepSeek V4.1 Flash) queued. Autopilot: Fix bots, 40 min left.");
    const dup = nowLine({ ...base, run: { goal: "Autopilot: Fix bots", remainingMs: 40 * 60000 } });
    expect(dup.text).toContain("Autopilot: Fix bots, 40 min left.");
    expect(dup.text).not.toContain("Autopilot: Autopilot");
  });
  it("is idle with the last finished job", () => {
    expect(nowLine({ ...base, jobs: [{ id: "a", worker: "freebuff", state: "done", startedAt: 0, endedAt: now - 10 * 60000 } as Job] }).text).toBe("Idle. Last job finished 10 min ago (Freebuff).");
  });
});

describe("nowLine details", () => {
  it("cuts a long goal on a word, mirrors the 5-hour warning, and counts plan steps for the user", async () => {
    const { clip } = await import("./now-line");
    expect(clip("continue working and improving the game amongst our priorities for the week", 60)).toBe("continue working and improving the game amongst our…");
    const hot = nowLine({ ...base, working: true, eng: { ...eng, sessionPct: 93 } });
    expect(hot.text).toBe("Cortex is thinking. Claude 5-hour limit at 93%.");
    const plan = nowLine({ ...base, planSteps: 3 });
    expect(plan.tone).toBe("you");
    expect(plan.text).toBe("3 plan steps are waiting on you.");
  });
});

import { describe, it, expect } from "vitest";
import { workerStatus, bestStatus } from "../status";

const job = (state: "queued" | "running" | "done") => ({ id: "a", worker: "w", task: "t", mode: "read", state, startedAt: 1, lastLine: "", unrestricted: false });

describe("workerStatus", () => {
  it("a worker without a pane is idle (available), not off", () => {
    expect(workerStatus("w", undefined, [])).toBe("idle");
  });
  it("jobs win: working over queued over idle", () => {
    expect(workerStatus("w", undefined, [job("queued"), job("running")])).toBe("working");
    expect(workerStatus("w", undefined, [job("queued")])).toBe("queued");
    expect(workerStatus("w", undefined, [job("done")])).toBe("idle");
  });
  it("an open manual pane keeps its non-running state when no job runs", () => {
    expect(workerStatus("w", "running", [])).toBe("idle");
    expect(workerStatus("w", "exited", [])).toBe("exited");
    expect(workerStatus("w", "starting", [])).toBe("starting");
  });
  it("bestStatus of nothing is off", () => { expect(bestStatus([])).toBe("off"); });
});

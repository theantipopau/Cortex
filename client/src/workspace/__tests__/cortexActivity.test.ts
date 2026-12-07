import { describe, expect, it } from "vitest";
import { cortexActivity } from "../cortexActivity";
import type { Job, PaneInfo } from "../api";

const advisor: PaneInfo = { paneId: "cortex", workerId: "cortex", label: "Cortex", kind: "advisor" };
const job = (state: Job["state"]): Job => ({ id: "j", worker: "freebuff", task: "x", mode: "read", state, startedAt: 1, lastLine: "", unrestricted: false });

describe("cortexActivity", () => {
  it("reports offline without an advisor and starting before its pty is live", () => {
    expect(cortexActivity({})).toMatchObject({ state: "off", label: "offline" });
    expect(cortexActivity({ advisor, pty: "starting" })).toMatchObject({ state: "starting", label: "starting" });
  });

  it("says ready for a live idle pane, not running", () => {
    expect(cortexActivity({ advisor, pty: "running" })).toMatchObject({ state: "idle", label: "ready" });
  });

  it("shows working only for recent advisor output", () => {
    expect(cortexActivity({ advisor, pty: "running", now: 10_000, activity: { cortex: { lastAt: 9_000, lastLine: "thinking" } } })).toMatchObject({ state: "running", label: "working" });
    expect(cortexActivity({ advisor, pty: "running", now: 20_000, activity: { cortex: { lastAt: 9_000, lastLine: "thinking" } } })).toMatchObject({ state: "idle", label: "ready" });
  });

  it("delegating wins over working while jobs are queued or running", () => {
    expect(cortexActivity({ advisor, pty: "running", now: 10_000, jobs: [job("queued"), job("running"), job("done")], activity: { cortex: { lastAt: 9_900, lastLine: "x" } } })).toMatchObject({ state: "running", label: "delegating", open: 2 });
  });

  it("keeps terminal failures visible", () => {
    expect(cortexActivity({ advisor, pty: "exited" })).toMatchObject({ state: "exited", label: "exited" });
  });
});

import { describe, expect, it } from "vitest";
import { acceptWallState, jobScope, planChecklist, wallActivity, wallCortex } from "../wall-state";
import { denseJobs, NOW, wallState } from "./fixtures";

describe("wall state", () => {
  it("accepts only newer revisions, so a late hydrate cannot roll the wall back", () => {
    const first = wallState({ revision: 3 });
    const newer = wallState({ revision: 4 });
    expect(acceptWallState(null, first)).toBe(first);
    expect(acceptWallState(first, newer)).toBe(newer);
    expect(acceptWallState(newer, first)).toBe(newer);
    expect(acceptWallState(newer, wallState({ revision: 4 }))).toBe(newer);
    expect(acceptWallState(newer, null)).toBe(newer);
  });

  it("derives the Cortex state from the shared pane and engine without inventing work", () => {
    expect(wallCortex(wallState())).toMatchObject({ label: "ready", open: 0 });
    expect(wallCortex(wallState({ jobs: [denseJobs[denseJobs.length - 3]!] }))).toMatchObject({ label: "delegating", open: 1 });
    expect(wallCortex(wallState({ project: { project: { id: "p", name: "p" }, panes: [] } }))).toMatchObject({ label: "offline" });
    expect(wallCortex(wallState({ engine: { engine: "claude", auto: false, suggest: null, startup: "blocked" } }))).toMatchObject({ label: "error" });
    expect(wallCortex(wallState({ engine: { engine: "claude", auto: false, suggest: null, startup: "retrying" } }))).toMatchObject({ label: "starting" });
  });

  it("keeps at most 30 activity events and orders them newest first", () => {
    const items = wallActivity(wallState({ jobs: denseJobs, delegates: [] }), 30);
    expect(items).toHaveLength(30);
    for (let i = 1; i < items.length; i++) expect(items[i - 1]!.at).toBeGreaterThanOrEqual(items[i]!.at);
    expect(items.map((item) => item.title)).toContain("Codex started");
  });

  it("parses the existing plan checklist without writing progress", () => {
    const plan = planChecklist("- [x] Inspect\n- [ ] Build wall\n- [ ] Audit");
    expect(plan.parsed).toMatchObject({ current: "Build wall", done: 1, total: 3 });
    expect(plan.steps).toEqual([{ text: "Inspect", done: true }, { text: "Build wall", done: false }, { text: "Audit", done: false }]);
    expect(planChecklist(null)).toEqual({ parsed: null, steps: [] });
  });

  it("labels an unscoped job rather than inferring its files", () => {
    expect(jobScope({})).toBe("Unscoped");
    expect(jobScope({ files: ["a.ts", "b.ts"] })).toBe("a.ts · b.ts");
    expect(NOW).toBeGreaterThan(0);
  });
});

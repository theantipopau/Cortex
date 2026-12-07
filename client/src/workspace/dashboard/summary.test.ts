import { describe, expect, it } from "vitest";
import { buildSummary, plain, sessionGoal } from "./summary";
import type { Decision, Job, WorkerInfo } from "../api";

const workers = [{ id: "freebuff", label: "Freebuff" }, { id: "claude-sonnet", label: "Claude Sonnet" }] as WorkerInfo[];
const job = (p: Partial<Job>) => ({ id: "j", worker: "freebuff", task: "TASK: x", state: "done", startedAt: 0, ...p }) as Job;

describe("plain", () => {
  it("drops job IDs, paths, line refs and brackets, keeping one plain sentence", () => {
    expect(plain("freebuff fe63ddb8: phase-aware audit (diff reviewed; audit_phase_check.py 14 pass) -> merged. Extra detail here."))
      .toBe("Freebuff phase-aware audit, then merged.");
    expect(plain("D-61 Alex: change fiction, ADF airframe (3 ACR's S-70A down)")).toBe("Change fiction, ADF airframe");
    expect(plain("Fix spawn in Source/Game/Spawn.cpp :120")).toBe("Fix spawn in");
    // A plan.md line: a lone "/" between choices stays.
    expect(plain("D-60 (open): build greybox L_Meadow_01 now (rec) / scripts only / park. [x] D-61 Alex: change fiction"))
      .toBe("Build greybox L_Meadow_01 now / scripts only / park.");
  });
});

describe("buildSummary", () => {
  it("uses Cortex's summary.md, with live jobs and decisions on top", () => {
    const s = buildSummary({
      summaryMd: "# Summary\n## Done\n- [x] Saved the Testland map\n## Now\n- [ ] stale line\n## Next\n- [ ] Build the Meadow greybox",
      planText: "- [ ] Alex: pick the VFX route", userName: "Alex",
      jobs: [job({ id: "a", worker: "claude-sonnet", state: "running", task: "TASK: Rebuild navigation on Wandarra" })],
      decisions: [{ id: "D-1", question: "Commit the two maps?" } as Decision], workers,
    });
    expect(s.fromCortex).toBe(true);
    expect(s.sections.map((x) => x.title)).toEqual(["Waiting on you", "Working on now", "Done lately", "Coming next"]);
    expect(s.sections[0]!.items.map((i) => i.text)).toEqual(["Commit the two maps?", "Pick the VFX route"]);
    expect(s.sections[1]!.items[0]).toMatchObject({ jobId: "a", text: "Rebuild navigation on Wandarra (Claude Sonnet)" });
    expect(s.sections[2]!.items[0]).toEqual({ done: true, text: "Saved the Testland map" });
  });

  it("falls back to job summaries and open plan steps, marking failures", () => {
    const s = buildSummary({
      summaryMd: null, planText: "- [x] old\n- [ ] Meadow greybox (rec)", decisions: [], workers,
      jobs: [job({ id: "a", summary: "Big Oak and Testland are fully measured. More.", endedAt: 2 }), job({ id: "b", state: "error", task: "TASK: Bake nav", endedAt: 3 })],
    });
    expect(s.fromCortex).toBe(false);
    expect(s.sections[0]!.items).toEqual([
      { done: false, jobId: "b", text: "Did not finish: Bake nav" },
      { done: true, jobId: "a", text: "Big Oak and Testland are fully measured. More." },
    ]);
    expect(s.sections[1]!.items).toEqual([{ done: false, text: "Meadow greybox" }]);
  });
  it("shows Problems first, then Cortex's sections, then the latest job reports", () => {
    const s = buildSummary({
      summaryMd: "## Done\n- [x] Saved the maps\n## Problems\n- [ ] Wandarra still has no navigation", planText: null, decisions: [], workers,
      jobs: [job({ id: "a", summary: "Audits ran. Two maps pass. One fails.", endedAt: 2 })],
    });
    expect(s.sections.map((x) => x.title)).toEqual(["Problems and risks", "Done lately", "Latest job reports"]);
    expect(s.sections[2]!.items[0]).toEqual({ done: true, jobId: "a", text: "Audits ran. Two maps pass." });
  });
});

describe("sessionGoal (3.1.2)", () => {
  const plan = "# Autopilot 2026-11-30 run fa6060d8: fork sweep (NVIDIA) + optimise\n- [x] F0. fetched\n- [ ] F1. port";
  it("prefers the running Autopilot goal", () => {
    expect(sessionGoal({ runGoal: "Get the city to 30 fps", summaryMd: "## Goal\nSomething else", planText: plan }))
      .toEqual({ text: "Get the city to 30 fps", source: "autopilot" });
  });
  it("then the Goal Cortex wrote in summary.md", () => {
    expect(sessionGoal({ runGoal: null, summaryMd: "## Goal\n- Faster frames in the city, sound without pops.\n## Done\n- [x] a", planText: plan }))
      .toEqual({ text: "Faster frames in the city, sound without pops.", source: "cortex" });
  });
  it("then the plan's title, without the Autopilot run prefix", () => {
    expect(sessionGoal({ runGoal: null, summaryMd: "## Done\n- [x] a", planText: plan })).toEqual({ text: "Fork sweep (NVIDIA) + optimise", source: "plan" });
    expect(sessionGoal({ runGoal: null, summaryMd: null, planText: "- [ ] no heading" })).toBeNull();
  });
  it("keeps the Goal section out of the checklists", () => {
    const s = buildSummary({ summaryMd: "## Goal\nShip it\n## Done\n- [x] a", planText: null, jobs: [], decisions: [], workers });
    expect(s.sections.map((x) => x.id)).toEqual(["done"]);
  });
});

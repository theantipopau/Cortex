import { describe, expect, it } from "vitest";
import { usageGauges } from "../ProjectBar";
import type { Snapshot } from "../../overlay/types";

const NOW = Date.parse("2026-11-03T12:00:00Z");
const snap = (source: string, data: unknown): Snapshot => ({ source, health: "ok", at: NOW, data });

describe("usageGauges", () => {
  it("labels unknown sources with an actionable hint", () => {
    const g = usageGauges({}, NOW);
    expect(g.find((x) => x.id === "groq")).toMatchObject({ pct: null, emptyHint: "run a job" });
    expect(g.find((x) => x.id === "copilot")).toMatchObject({ pct: null, emptyHint: "no source" });
    expect(g.find((x) => x.id === "codex")).toMatchObject({ emptyHint: "run once" });
  });

  it("keeps Freebuff's ring in used-percent terms and explains it", () => {
    const g = usageGauges({
      "freebuff-usage": snap("freebuff-usage", { windows: [{ label: "Freebuff · session hours", used: 10, limit: 265, unit: "FB" }] }),
    }, NOW);
    const fb = g.find((x) => x.id === "freebuff")!;
    expect(fb.pct).toBeCloseTo(3.8, 1);
    expect(fb.text).toBe("4% used");
    expect(fb.reset).toContain("255");
  });

  it("does not show a reading after its reset time", () => {
    const g = usageGauges({
      "codex-usage": snap("codex-usage", { windows: [{ label: "Codex · month", percentUsed: 82, resetsAt: new Date(NOW - 1000).toISOString() }] }),
    }, NOW);
    expect(g.find((x) => x.id === "codex")).toMatchObject({ pct: null, emptyHint: "expired" });
  });
});

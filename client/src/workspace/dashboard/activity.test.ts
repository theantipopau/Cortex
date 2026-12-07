import { describe, expect, it } from "vitest";
import { activityGrid } from "./activity";

// 29 Nov: the Timeline heatmap counts jobs per local hour for the last 7 days.
describe("activityGrid", () => {
  it("buckets jobs by day and hour and ignores older or future jobs", () => {
    const now = new Date(2026, 10, 29, 15, 30).getTime();
    const at = (d: number, h: number) => new Date(2026, 10, d, h, 10).getTime();
    const grid = activityGrid([{ startedAt: at(29, 9) }, { startedAt: at(29, 9) }, { startedAt: at(23, 0) }, { startedAt: at(22, 5) }, { startedAt: now + 60_000 }], now);
    expect(grid).toHaveLength(7);
    expect(grid[6]!.counts[9]).toBe(2);
    expect(grid[0]!.counts[0]).toBe(1);
    expect(grid.flatMap((r) => r.counts).reduce((a, b) => a + b, 0)).toBe(3);
  });
});

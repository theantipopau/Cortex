import { describe, expect, it } from "vitest";
import { addSample, forecastFull, forecastText, type Sample } from "./forecast";

const H = 3_600_000;
describe("quota forecast", () => {
  it("projects 100% at the recent linear rate", () => {
    let s: Sample[] = [];
    for (let i = 0; i <= 4; i++) s = addSample(s, { at: i * H, used: 50 + i * 5 });
    expect(forecastFull(s)).toBe(10 * H);
  });
  it("says nothing with too little data, a flat meter, or a reset first", () => {
    expect(forecastFull([{ at: 0, used: 10 }, { at: 60_000, used: 11 }, { at: 120_000, used: 12 }])).toBeNull();
    expect(forecastFull([{ at: 0, used: 40 }, { at: H, used: 40 }, { at: 2 * H, used: 40 }])).toBeNull();
    const s = [{ at: 0, used: 50 }, { at: H, used: 60 }, { at: 2 * H, used: 70 }];
    expect(forecastText(s, 3 * H)).toBeNull();
    expect(forecastText(s, 10 * H)).toMatch(/\(estimate\)$/);
  });
  it("a drop in usage is a reset and starts a new series", () => {
    const s = addSample([{ at: 0, used: 90 }, { at: H, used: 95 }], { at: 2 * H, used: 3 });
    expect(s).toEqual([{ at: 2 * H, used: 3 }]);
  });
});

import { describe, expect, it } from "vitest";
import { fanLayout } from "../layout";

const sub = { w: 144, h: 26 };
const hit = (a: { x: number; y: number }, b: { x: number; y: number }, bw: number, bh: number) => Math.abs(a.x - b.x) < bw && Math.abs(a.y - b.y) < bh;

describe("fanLayout", () => {
  for (const [W, H] of [[640, 420], [420, 380]] as const) {
    for (const n of [2, 3]) {
      it(`${n} sub-nodes in ${W}x${H}: inside bounds, no overlaps`, () => {
        const core = { x: W / 2, y: H * 0.46 };
        for (const parent of [{ x: W * 0.8, y: H * 0.25 }, { x: W * 0.2, y: H * 0.7 }, { x: W * 0.5, y: H * 0.1 }]) {
          const ps = fanLayout(core, parent, n, W, H, { w: Math.min(144, W * 0.3), h: 26 }, { w: Math.min(168, W * 0.29), h: 56 });
          ps.forEach((p) => {
            expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(W);
            expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(H);
            expect(hit(p, parent, (Math.min(144, W * 0.3) + Math.min(168, W * 0.29)) / 2, (sub.h + 56) / 2)).toBe(false);
          });
          for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) expect(hit(ps[i]!, ps[j]!, Math.min(144, W * 0.3), 26)).toBe(false);
        }
      });
    }
  }
});

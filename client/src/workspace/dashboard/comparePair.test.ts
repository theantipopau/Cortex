import { describe, expect, it } from "vitest";
import { comparePair, evidenceUrl } from "./EvidenceRuns";

const item = (rel: string, kind: "image" | "gif" | "video" = "image") => ({ rel, at: 1, thumb: null, kind });

describe("evidence runs", () => {
  it("finds a before/after pair by file name only", () => {
    expect(comparePair([item("d/decal_before.png"), item("d/x.png"), item("d/decal_after.png")])?.map((i) => i.rel)).toEqual(["d/decal_before.png", "d/decal_after.png"]);
    expect(comparePair([item("d/before.png"), item("d/after.png")])).not.toBeNull();
    expect(comparePair([item("d/beforehand.png"), item("d/aftermath.png")])).toBeNull();
    expect(comparePair([item("d/before.png"), item("d/after.mp4", "video")])).toBeNull();
  });
  it("builds protocol URLs that keep the path but escape names", () => {
    expect(evidenceUrl("Docs/evidence/s1/a b#1.png")).toBe("cortex-evidence://file/Docs/evidence/s1/a%20b%231.png");
  });
});

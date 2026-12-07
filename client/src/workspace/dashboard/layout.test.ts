import { describe, expect, it } from "vitest";
import {
  CARD_W, COMPACT_BADGE, STATUS_BADGE_R, armGeometry, brainScale, compactBadgeSize, compactDisplayName, compactParts, layoutBrain,
  layoutHasOverlaps, nodeRect, orbitLayout, paddedRect, rectCircleIntersects, rectsIntersect, ringLabelPlacement, type LayoutNode,
  shortModelName,
} from "./layout";

const LABEL: Record<string, string> = {
  claude: "Claude", "claude-sonnet": "Sonnet", codex: "Codex", copilot: "Copilot", freebuff: "Freebuff",
  "claude-haiku": "Haiku", antigravity: "Antigravity", "local-llm": "Local", zai: "Z.AI", alibaba: "Alibaba", groq: "Groq",
  openrouter: "OpenRouter", "local-helper": "Local helper",
};
const engine = (id: string): LayoutNode => ({ id, label: LABEL[id], engine: true, kind: "engine" });
const worker = (id: string, kind: "worker" | "helper" = "worker"): LayoutNode => ({ id, label: LABEL[id], engine: false, kind });
const engines = ["claude", "claude-sonnet", "codex", "copilot", "freebuff"].map(engine);
const outer = [worker("claude-haiku"), worker("antigravity"), worker("local-llm"), worker("groq", "helper")];
const six: LayoutNode[] = [
  ...engines,
  ...["claude-haiku", "antigravity", "local-llm", "alibaba", "zai"].map((id) => worker(id)),
  worker("groq", "helper"),
];
const many = [...engines, ...outer];
const stress: LayoutNode[] = [
  ...["claude", "claude-sonnet", "codex", "copilot", "freebuff", "antigravity"].map(engine),
  ...["claude-haiku", "local-llm", "openrouter"].map((id) => worker(id)),
  ...["groq", "local-helper"].map((id) => worker(id, "helper")),
];
const sizes = [[1366, 768], [1600, 900], [1920, 1080]] as const;
const canvases = [[729, 461], [1002, 590], [1302, 760], [1830, 1060]] as const;
const labelledCanvases = [
  { width: 729, height: 461, window: "1366" },
  { width: 547, height: 551, window: "live-1366-panel" },
  { width: 545, height: 448, window: "live-1366-console" },
  { width: 951, height: 383, window: "fixture-1166-drawer" },
  { width: 1002, height: 590, window: "1600" },
  { width: 1302, height: 760, window: "1920" },
  { width: 1830, height: 1060, window: "2560" },
] as const;

const angleDelta = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe("layoutBrain ellipse", () => {
  it("keeps compact badges inside the canvas and clear of the core", () => {
    const layout = layoutBrain(many, { width: 1600, height: 900 });
    expect(layout.compact).toBe(true);
    expect(layout.engineRy).toBeGreaterThanOrEqual(layout.coreRadius + compactBadgeSize(layout.scale) / 2 + 12);
    for (const p of Object.values(layout.nodes)) {
      const box = nodeRect(p, false);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(1600);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(900);
    }
  });

  it("fills the canvas evenly: top and bottom card gaps differ by at most 24 px", () => {
    for (const [width, height] of canvases) {
      const layout = layoutBrain(many, { width, height });
      const rects = Object.values(layout.nodes).map((p) => ({
        top: p.y - compactBadgeSize(p.scale) / 2,
        bottom: p.y + compactBadgeSize(p.scale) / 2,
      }));
      const top = Math.min(...rects.map((r) => r.top));
      const bottom = height - Math.max(...rects.map((r) => r.bottom));
      expect(Math.abs(top - bottom)).toBeLessThanOrEqual(24);
    }
  });

  it.each([...sizes, ...canvases])("has no overlaps at %ix%i", (width, height) => {
    const layout = layoutBrain(many, { width, height });
    expect(layoutHasOverlaps(layout)).toBe(false);
    expect(layout.scale).toBeGreaterThanOrEqual(0.8);
  });

  // 3.1.6 Orbit replaces Radial: the ring is "inner" for a node with a running job, "outer" otherwise (was: engine/worker by role).
  it("puts working nodes on the inner ring and resting ones on the outer orbit", () => {
    const layout = layoutBrain(many, { width: 1600, height: 900 }, "orbit", { codex: "inner", groq: "inner" });
    for (const id of ["codex", "groq"]) {
      const p = layout.nodes[id]!;
      expect(p.ring).toBe("engine");
      expect(Math.hypot((p.x - layout.center.x) / layout.engineRx, (p.y - layout.center.y) / layout.engineRy)).toBeCloseTo(1, 4);
    }
    for (const id of ["claude", "claude-sonnet", "copilot", "freebuff", "claude-haiku", "antigravity", "local-llm"]) {
      const p = layout.nodes[id]!;
      expect(p.ring).toBe("worker");
      expect(Math.hypot((p.x - layout.center.x) / layout.workerRx, (p.y - layout.center.y) / layout.workerRy)).toBeCloseTo(1, 4);
    }
  });

  // 3.1.6 Orbit replaces Radial: one fixed order around the whole orbit, first node at 12 o'clock.
  it("starts the orbit at 12 o'clock in the given order and never reuses an angle", () => {
    const layout = layoutBrain(stress, { width: 1600, height: 900 });
    const ordered = Object.values(layout.nodes).sort((a, b) => a.index - b.index);
    expect(ordered[0]!.id).toBe(stress[0]!.id);
    expect(ordered[0]!.angle).toBeCloseTo(-Math.PI / 2, 6);
    const all = Object.values(layout.nodes);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) expect(angleDelta(all[i]!.angle, all[j]!.angle)).toBeGreaterThan(0.02);
    }
  });

  it("is deterministic for repeated calls", () => {
    const a = layoutBrain(many, { width: 1600, height: 900 });
    const b = layoutBrain(many, { width: 1600, height: 900 });
    expect(a).toEqual(b);
  });
});

describe("compact Brain", () => {
  it("keeps compact badges and ring labels at scale 1 and above", () => {
    const small = layoutBrain(many, { width: 729, height: 461 });
    const edge = layoutBrain(many, { width: 729, height: 560 });
    expect(brainScale({ width: 729, height: 461 })).toBeLessThan(1);
    expect(small.compact).toBe(true);
    expect(edge.scale).toBe(0.8);
    expect(edge.compact).toBe(true);
    const large = layoutBrain(many, { width: 1830, height: 1060 });
    expect(ringLabelPlacement(large, "worker", "workers")).not.toBeNull();
  });

  // 3.1.6 Orbit replaces Radial: the inner ring clears the core and its name stack; the outer orbit clears the inner ring.
  it("derives the orbit radii from the badge size", () => {
    const layout = layoutBrain(many, { width: 729, height: 461 });
    const badge = compactBadgeSize(layout.scale);
    const minRing = layout.coreRadius + badge / 2 + 10 * layout.scale + 22;
    expect(badge).toBeCloseTo(COMPACT_BADGE * layout.scale, 5);
    expect(layout.engineRx).toBeGreaterThanOrEqual(minRing - 0.01);
    expect(layout.engineRy).toBeGreaterThanOrEqual(minRing - 0.01);
    expect(layout.workerRx - layout.engineRx).toBeGreaterThanOrEqual(badge - 0.01);
    expect(layout.workerRy).toBeGreaterThanOrEqual(layout.engineRy);
  });

  it.each(labelledCanvases)("has no badge, label or core overlaps at $window px ($width×$height)", ({ width, height }) => {
    const layout = layoutBrain(many, { width, height });
    expect(layoutHasOverlaps(layout)).toBe(false);
    for (const p of Object.values(layout.nodes)) {
      const badge = compactBadgeSize(layout.scale);
      const badgeBox = { left: p.x - badge / 2, right: p.x + badge / 2, top: p.y - badge / 2, bottom: p.y + badge / 2 };
      expect(rectCircleIntersects(badgeBox, layout.center.x, layout.center.y, layout.coreRadius)).toBe(false);
      expect(rectCircleIntersects(nodeRect(p, layout.compact), layout.center.x, layout.center.y, layout.coreRadius)).toBe(false);
      const box = nodeRect(p, layout.compact);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(height);
    }
    const active = layout.nodes.claude!;
    const activeBadge = compactBadgeSize(layout.scale);
    const activeBottom = active.y + activeBadge / 2;
    expect(layout.center.y - layout.coreRadius - activeBottom).toBeGreaterThanOrEqual(12 - 0.01);
  });

  it.each(labelledCanvases)("keeps every compact centre on its ring at $window px", ({ width, height }) => {
    const layout = layoutBrain(many, { width, height });
    if (!layout.compact) return;
    for (const p of Object.values(layout.nodes)) {
      const rx = p.ring === "engine" ? layout.engineRx : layout.workerRx;
      const ry = p.ring === "engine" ? layout.engineRy : layout.workerRy;
      expect(Math.hypot((p.x - layout.center.x) / rx, (p.y - layout.center.y) / ry)).toBeCloseTo(1, 4);
    }
  });

  it.each(labelledCanvases)("keeps every arm clear of every non-target node at $window px", ({ width, height }) => {
    const layout = layoutBrain(many, { width, height });
    const placements = Object.values(layout.nodes);
    for (const p of placements) {
      const obstacles = placements
        .filter((o) => o.id !== p.id)
        .map((o) => paddedRect(nodeRect(o, layout.compact), 4 * layout.scale));
      const arm = armGeometry(p, layout.center, layout.coreRadius, p.index, obstacles, layout.compact);
      expect(arm.path).toContain("Q");
      // Arms are drawn under labels, so the hard rule is the badge circle:
      // no path may enter another worker's badge.
      for (const other of placements) {
        if (other.id === p.id) continue;
        for (let i = 0; i <= 80; i++) {
          const u = 1 - i / 80, t = i / 80;
          const x = u * u * arm.start.x + 2 * u * t * arm.control.x + t * t * arm.end.x;
          const y = u * u * arm.start.y + 2 * u * t * arm.control.y + t * t * arm.end.y;
          const distance = Math.hypot(x - other.x, y - other.y);
          expect(distance, `${p.id} crosses ${other.id}'s badge`).toBeGreaterThan(compactBadgeSize(other.scale) / 2 - 0.5);
        }
      }
      expect(Math.hypot(arm.start.x - layout.center.x, arm.start.y - layout.center.y)).toBeCloseTo(layout.coreRadius, 4);
      expect(Math.hypot(arm.end.x - p.x, arm.end.y - p.y)).toBeCloseTo(compactBadgeSize(p.scale) / 2, 4);
      const chordCross = (arm.end.x - arm.start.x) * (arm.control.y - arm.start.y)
        - (arm.end.y - arm.start.y) * (arm.control.x - arm.start.x);
      expect(chordCross).toBeGreaterThan(0);
      expect(arm.bendAngle).toBeCloseTo(9.09, 1);
    }
  });

  it.each([[956, 522], [709, 462], [1051, 620], [1547, 932]] as const)("keeps the six-worker API ring clear at %ix%i", (width, height) => {
    const layout = layoutBrain(six, { width, height });
    expect(layoutHasOverlaps(layout)).toBe(false);
    const placements = Object.values(layout.nodes);
    for (const p of placements) {
      const obstacles = placements
        .filter((o) => o.id !== p.id)
        .map((o) => paddedRect(nodeRect(o, layout.compact), 4 * layout.scale));
      const arm = armGeometry(p, layout.center, layout.coreRadius, p.index, obstacles, layout.compact);
      expect(arm.clear, `${p.id} arm hits a node`).toBe(true);
      for (const other of placements) {
        if (other.id === p.id) continue;
        for (let i = 0; i <= 80; i++) {
          const u = 1 - i / 80, t = i / 80;
          const x = u * u * arm.start.x + 2 * u * t * arm.control.x + t * t * arm.end.x;
          const y = u * u * arm.start.y + 2 * u * t * arm.control.y + t * t * arm.end.y;
          expect(Math.hypot(x - other.x, y - other.y), `${p.id} crosses ${other.id}'s badge`).toBeGreaterThan(compactBadgeSize(other.scale) / 2 - 0.5);
        }
      }
    }
  });

  // 3.1.6 Orbit replaces Radial: every node keeps its own slot, so inner and outer nodes never share an angle.
  it("gives every node its own evenly spaced slot whichever ring it is on", () => {
    const layout = layoutBrain(many, { width: 1600, height: 900 }, "orbit", { codex: "inner" });
    const angles = Object.values(layout.nodes).sort((a, b) => a.index - b.index).map((p) => p.angle);
    for (let i = 1; i < angles.length; i++) expect(angleDelta(angles[i]!, angles[i - 1]!)).toBeCloseTo((Math.PI * 2) / angles.length, 6);
  });

  it.each(labelledCanvases)("puts status, CORTEX and the name outside the badge ring at $window px", ({ width, height }) => {
    const layout = layoutBrain(many, { width, height });
    for (const p of Object.values(layout.nodes)) {
      const parts = compactParts(p);
      const badge = parts[0]!;
      const status = parts[1]!;
      const tag = parts[2]!;
      const label = parts[3]!;
      const r = compactBadgeSize(p.scale) / 2;
      const statusCenter = { x: (status.left + status.right) / 2, y: (status.top + status.bottom) / 2 };
      const statusGap = Math.hypot(statusCenter.x - p.x, statusCenter.y - p.y) - (status.right - status.left) / 2 - r;
      expect(statusGap).toBeGreaterThanOrEqual(2 - 0.01);
      expect(tag.top - (p.y + r)).toBeGreaterThanOrEqual(2 - 0.01);
      expect(label.top - tag.bottom).toBeGreaterThanOrEqual(2 - 0.01);
      expect(rectsIntersect(status, tag)).toBe(false);
      expect(rectsIntersect(status, label)).toBe(false);
      expect(rectsIntersect(tag, label)).toBe(false);
      expect(Math.abs(Math.atan2(statusCenter.y - p.y, statusCenter.x - p.x) * 180 / Math.PI + 45)).toBeLessThan(1);
      expect(Math.abs((status.right - status.left) / 2 - STATUS_BADGE_R * p.scale)).toBeLessThan(0.01);
      expect(rectCircleIntersects(badge, layout.center.x, layout.center.y, layout.coreRadius)).toBe(false);
    }
  });

  it("keeps labels and badges apart for the live worker order at 545×448", () => {
    const layout = layoutBrain(many, { width: 545, height: 448 });
    expect(layout.compact).toBe(true);
    expect(layoutHasOverlaps(layout)).toBe(false);
  });
});

// 3.1.6 Orbit: the routing-reason card and its leader are gone (the reason is the arm tooltip), so their placement tests went with them.
describe("short labels", () => {
  // 3.1.6 Orbit: the two-line core type (coreTextLines) is gone; the core shows the mark and one STATE · MODEL line.
  it("uses short node labels and strips the DeepSeek provider prefix from the core model line", () => {
    expect(["Claude Sonnet", "Claude Haiku", "GitHub Copilot", "Groq (GPT-OSS 120B)", "Codex (GPT-5.6 Terra)", "Local LLM (llama.cpp)"]
      .map(compactDisplayName)).toEqual(["Sonnet", "Haiku", "Copilot", "Groq", "Codex", "Local LLM"]);
    expect(shortModelName("DeepSeek V4.1 Flash")).toBe("V4.1 Flash");
    expect(shortModelName("GPT-5.6 Terra")).toBe("5.6 Terra");
    expect(shortModelName("Opus 5.5")).toBe("Opus 5.5");
  });
});

describe("orbitLayout", () => {
  const vp = { width: 1166, height: 942 };
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);

  it("spaces 6 ids evenly, starting at the top", () => {
    const pos = orbitLayout(ids(6), {}, vp);
    const list = ids(6).map((id) => pos[id]!);
    expect(list[0]!.angle).toBeCloseTo(-Math.PI / 2, 6);
    expect(list[0]!.x).toBeCloseTo(vp.width / 2, 6);
    expect(list[0]!.y).toBeLessThan(vp.height / 2);
    for (let i = 1; i < 6; i++) expect(angleDelta(list[i]!.angle, list[i - 1]!.angle)).toBeCloseTo(Math.PI / 3, 6);
    for (const p of list) expect(p.ring).toBe("outer");
  });

  it("moving one id to the inner ring keeps its angle and only shortens its radius", () => {
    const before = orbitLayout(ids(6), {}, vp);
    const after = orbitLayout(ids(6), { p2: "inner" }, vp);
    const c = { x: vp.width / 2, y: vp.height / 2 };
    expect(after.p2!.ring).toBe("inner");
    expect(after.p2!.angle).toBe(before.p2!.angle);
    expect(Math.atan2(after.p2!.y - c.y, after.p2!.x - c.x)).toBeCloseTo(Math.atan2(before.p2!.y - c.y, before.p2!.x - c.x), 6);
    expect(Math.hypot(after.p2!.x - c.x, after.p2!.y - c.y)).toBeLessThan(Math.hypot(before.p2!.x - c.x, before.p2!.y - c.y));
    for (const id of ["p0", "p1", "p3", "p4", "p5"]) expect(after[id]).toEqual(before[id]);
  });

  it("14 ids at 1166x942 produce label boxes that do not overlap", () => {
    const nodes: LayoutNode[] = ids(14).map((id, i) => ({ id, label: `Provider ${i}`, engine: false, kind: "worker" }));
    const layout = layoutBrain(nodes, vp);
    expect(Object.keys(layout.nodes)).toHaveLength(14);
    expect(layoutHasOverlaps(layout)).toBe(false);
  });
});

describe("role layout", () => {
  it("builds a three-column layout with the same card width", () => {
    const layout = layoutBrain(many, { width: 1366, height: 768 }, "role");
    expect(layout.nodes["claude"]!.x).toBeLessThan(layout.center.x);
    expect(layout.nodes["groq"]!.x).toBeGreaterThan(layout.center.x);
    expect(CARD_W).toBe(168);
    expect(layoutHasOverlaps(layout)).toBe(false);
  });
});


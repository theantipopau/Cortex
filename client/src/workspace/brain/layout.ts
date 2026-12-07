export interface Pt { x: number; y: number }
interface Box { x: number; y: number; w: number; h: number }
const hit = (a: Box, b: Box, gap = 4) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + gap && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + gap;

/**
 * Fan of n sub-node centres (px) beyond `parent`, continuing the core->parent direction, spread +-SPREAD deg.
 * Stem grows until no sub box overlaps the parent or another sub; centres are clamped inside the w x h region.
 * ponytail: after clamping a very small region can still overlap; shrink the labels by CSS then.
 */
export const SPREAD = 35;
export function fanLayout(core: Pt, parent: Pt, n: number, W: number, H: number, sub = { w: 144, h: 26 }, par = { w: 168, h: 56 }): Pt[] {
  const base = Math.atan2(parent.y - core.y, parent.x - core.x);
  const pbox: Box = { ...parent, ...par };
  const clampPt = (p: Pt): Pt => ({ x: Math.min(W - sub.w / 2, Math.max(sub.w / 2, p.x)), y: Math.min(H - sub.h / 2, Math.max(sub.h / 2, p.y)) });
  const at = (len: number, rot: number) => Array.from({ length: n }, (_, k) => {
    const a = base + (rot * Math.PI) / 180 + ((n === 1 ? 0 : (k / (n - 1) - 0.5) * 2 * SPREAD) * Math.PI) / 180;
    return clampPt({ x: parent.x + len * Math.cos(a), y: parent.y + len * Math.sin(a) });
  });
  const ok = (ps: Pt[]) => ps.every((p, i) => !hit({ ...p, ...sub }, pbox) && ps.every((q, j) => j <= i || !hit({ ...p, ...sub }, { ...q, ...sub })));
  // straight away from the core first; if the edge blocks it, rotate the fan (smallest turn first)
  let best = at(90, 0);
  for (const rot of [0, 25, -25, 50, -50, 75, -75, 100, -100, 130, -130, 180]) {
    for (let len = 90; len <= 260; len += 10) {
      const ps = at(len, rot);
      if (ok(ps)) return ps;
    }
  }
  return best;
}

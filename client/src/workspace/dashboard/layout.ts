import type { BrainNode } from "./model";

export const CARD_W = 168;
export const CARD_H = 84;
export const CARD_GAP = 4;
export const MIN_SCALE = 0.8;
export const MAX_SCALE = 1.8;
export const BASE_CORE_RADIUS = 72;
export const BODY_TEXT_MIN = 12;
export const CAPTION_TEXT_MIN = 11;
export const COMPACT_BADGE = 56;
export const COMPACT_PAD = 24;
export const COMPACT_LABEL_MAX = 96;
export const COMPACT_LABEL_H = 16;
export const COMPACT_LABEL_GAP = 2;
export const COMPACT_TAG_W = 40;
export const COMPACT_TAG_H = 10;
export const COMPACT_TAG_GAP = 2;
export const STATUS_BADGE_R = 7;
export const STATUS_BADGE_GAP = 2;
export const statusBadgeCenter = (scale: number): number => (COMPACT_BADGE / 2 + STATUS_BADGE_R) * scale + STATUS_BADGE_GAP;
export const statusBadgeExtent = (scale: number): number => (statusBadgeCenter(scale) + STATUS_BADGE_R * scale) * Math.SQRT1_2;

export type BrainMode = "orbit" | "role";
export type BrainRing = "engine" | "worker";

export interface LayoutViewport { width: number; height: number }
export type LayoutNode = Pick<BrainNode, "id" | "kind" | "engine"> & { label?: string };

export interface NodePlacement {
  id: string;
  x: number;
  y: number;
  angle: number;
  ring: BrainRing;
  scale: number;
  index: number;
  label?: string;
}

export interface BrainLayout {
  width: number;
  height: number;
  center: { x: number; y: number };
  coreRadius: number;
  /** Inner ring: Cortex-capable engines. Fitted so scaled cards clear the core. */
  engineRx: number;
  engineRy: number;
  /** Outer ring: workers and helpers. The taller ellipse clears the inner cards. */
  workerRx: number;
  workerRy: number;
  scale: number;
  compact: boolean;
  /** Short, wide canvases use one badge ring instead of two overlapping circles. */
  short?: boolean;
  badgeSize: number;
  nodes: Record<string, NodePlacement>;
}

export interface Rect { left: number; right: number; top: number; bottom: number }
export interface ReasonPlacement {
  x: number;
  y: number;
  corner: "top-right" | "top-left" | "bottom-right" | "bottom-left";
  leader: { x1: number; y1: number; x2: number; y2: number };
}

export interface RingLabelPlacement {
  x: number;
  y: number;
  angle: number;
  fontSize: number;
  width: number;
  height: number;
  box: Rect;
}

export interface ArmGeometry {
  start: { x: number; y: number };
  end: { x: number; y: number };
  mid: { x: number; y: number };
  control: { x: number; y: number };
  normal: { x: number; y: number };
  path: string;
  reverse: string;
  bendAngle: number;
  clear: boolean;
  hits: number;
}

const TAU = Math.PI * 2;
const isEngine = (n: LayoutNode) => n.engine || n.kind === "engine";
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The compact label is the same short name the node card uses. */
export function compactDisplayName(label: string): string {
  const value = String(label || "").trim();
  if (/^GitHub\s+Copilot$/i.test(value)) return "Copilot";
  if (/^Local(?:\s+LLM)?(?:\s+\(llama\.cpp\))?$/i.test(value)) return "Local LLM";
  return value.replace(/^Claude\s+/i, "").replace(/^(Groq|Codex|Freebuff)\s+\(.+\)$/i, "$1");
}

/** Core model line: the provider prefix is already carried by the engine line. */
export function shortModelName(model: string): string {
  return String(model || "").trim().replace(/^DeepSeek\s+/i, "").replace(/^GPT-/i, "");
}

/** Measured worst-case width for the 12 px one-line compact label. */
export function compactLabelWidth(label: string | undefined): number {
  return clamp(compactDisplayName(label || "").length * 6.6 + 4, COMPACT_BADGE, COMPACT_LABEL_MAX);
}

/** Square size of a compact badge in screen pixels. */
export function compactBadgeSize(scale: number): number {
  return COMPACT_BADGE * scale;
}

/** Canvas-driven card scale. Short side 560 is the 1× reference. */
export function brainScale(viewport: LayoutViewport): number {
  return Math.round(clamp(Math.min(viewport.width / 1100, viewport.height / 620), MIN_SCALE, MAX_SCALE) * 1000) / 1000;
}

/** Screen-pixel font size, never below the body/caption minimum. */
export function textPx(base: number, min: number, scale: number): number {
  return Math.max(min, base * scale);
}

/** Font size inside an SVG group already transformed by scale. */
export function localTextPx(base: number, min: number, scale: number): number {
  return textPx(base, min, scale) / Math.max(scale, 0.001);
}

export function cardRect(p: NodePlacement, scale = p.scale): Rect {
  const hw = (CARD_W * scale) / 2;
  const hh = (CARD_H * scale) / 2;
  return { left: p.x - hw, right: p.x + hw, top: p.y - hh, bottom: p.y + hh };
}

/** Collision and clipping box for a node: full card, or the badge, status chip,
 *  CORTEX tag and one-line name. The tag and name always sit below the badge. */
export function nodeRect(p: NodePlacement, compact = false): Rect {
  if (!compact) return cardRect(p);
  const badge = compactBadgeSize(p.scale);
  const labelWidth = compactLabelWidth(p.label);
  const tagBottom = badge / 2 + COMPACT_TAG_GAP + COMPACT_TAG_H * p.scale;
  const labelBottom = tagBottom + COMPACT_LABEL_GAP + COMPACT_LABEL_H;
  const statusExtent = statusBadgeExtent(p.scale);
  const half = Math.max(badge / 2, labelWidth / 2, statusExtent);
  return {
    left: p.x - half,
    right: p.x + half,
    top: p.y - Math.max(badge / 2, statusExtent),
    bottom: p.y + Math.max(badge / 2, labelBottom),
  };
}

/** The compact badge, status chip, CORTEX tag and name are separate elements;
 *  keep their collision boxes separate so the optimizer does not treat the
 *  label's width as if it also occupied the badge's full-height band. */
export function compactParts(p: NodePlacement): Rect[] {
  const badge = compactBadgeSize(p.scale);
  const labelWidth = compactLabelWidth(p.label);
  const tagTop = p.y + badge / 2 + COMPACT_TAG_GAP;
  const tagBottom = tagTop + COMPACT_TAG_H * p.scale;
  const labelTop = tagBottom + COMPACT_LABEL_GAP;
  const statusCenter = statusBadgeCenter(p.scale);
  const statusR = STATUS_BADGE_R * p.scale;
  const statusX = statusCenter * Math.SQRT1_2;
  const statusY = -statusX;
  return [
    { left: p.x - badge / 2, right: p.x + badge / 2, top: p.y - badge / 2, bottom: p.y + badge / 2 },
    {
      left: p.x + statusX - statusR, right: p.x + statusX + statusR,
      top: p.y + statusY - statusR, bottom: p.y + statusY + statusR,
    },
    {
      left: p.x - (COMPACT_TAG_W * p.scale) / 2, right: p.x + (COMPACT_TAG_W * p.scale) / 2,
      top: tagTop, bottom: tagBottom,
    },
    {
      left: p.x - labelWidth / 2, right: p.x + labelWidth / 2,
      top: labelTop, bottom: labelTop + COMPACT_LABEL_H,
    },
  ];
}

export function paddedRect(r: Rect, pad: number): Rect {
  return { left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function rectCircleIntersects(r: Rect, cx: number, cy: number, radius: number): boolean {
  const nx = clamp(cx, r.left, r.right);
  const ny = clamp(cy, r.top, r.bottom);
  return (nx - cx) ** 2 + (ny - cy) ** 2 < radius ** 2;
}

export function placementsOverlap(a: NodePlacement, b: NodePlacement, scale = Math.min(a.scale, b.scale)): boolean {
  return Math.abs(a.x - b.x) < CARD_W * scale + CARD_GAP && Math.abs(a.y - b.y) < CARD_H * scale + CARD_GAP;
}

function overlapCount(nodes: Record<string, NodePlacement>, compact = false): number {
  const list = Object.values(nodes);
  let hits = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      const overlaps = compact
        ? compactParts(a).some((x) => compactParts(b).some((y) => rectsIntersect(x, y)))
        : rectsIntersect(cardRect(a), cardRect(b));
      if (overlaps) hits++;
    }
  }
  return hits;
}

export function layoutHasOverlaps(layout: BrainLayout): boolean {
  return overlapCount(layout.nodes, layout.compact) > 0;
}

const pointOn = (center: { x: number; y: number }, rx: number, ry: number, angle: number) => ({
  x: center.x + Math.cos(angle) * rx,
  y: center.y + Math.sin(angle) * ry,
});

export type OrbitRing = "inner" | "outer";
export interface OrbitPlacement { x: number; y: number; angle: number; ring: OrbitRing }

/** Orbit geometry for a canvas: the core, the inner ring (working nodes) and the outer orbit (resting nodes). */
function orbitRadii(viewport: LayoutViewport, outerShare = 0.8) {
  const width = Math.max(320, viewport.width);
  const height = Math.max(240, viewport.height);
  const center = { x: width / 2, y: height / 2 };
  const scale = brainScale({ width, height });
  const coreRadius = BASE_CORE_RADIUS * scale;
  const badge = compactBadgeSize(scale);
  // The name stack hangs below every badge: CORTEX tag, gap and the 16 px name.
  const stackBottom = badge / 2 + COMPACT_TAG_GAP + COMPACT_TAG_H * scale + COMPACT_LABEL_GAP + COMPACT_LABEL_H;
  const minRing = coreRadius + stackBottom + 2;
  const maxRx = Math.max(minRing, width / 2 - COMPACT_PAD - Math.max(badge / 2, COMPACT_LABEL_MAX / 2));
  const maxRy = Math.max(minRing, height / 2 - COMPACT_PAD - Math.max(stackBottom, statusBadgeExtent(scale)));
  const inner = { rx: Math.max(minRing, 0.45 * maxRx), ry: Math.max(minRing, 0.45 * maxRy) };
  const outer = {
    rx: Math.min(maxRx, Math.max(outerShare * maxRx, inner.rx + 1.25 * badge)),
    ry: Math.min(maxRy, Math.max(outerShare * maxRy, inner.ry + 1.25 * badge)),
  };
  return { width, height, center, scale, coreRadius, badge, inner, outer };
}

function orbitPositions(ids: string[], ring: Record<string, OrbitRing>, geo: ReturnType<typeof orbitRadii>): Record<string, OrbitPlacement> {
  const out: Record<string, OrbitPlacement> = {};
  ids.forEach((id, i) => {
    const angle = -Math.PI / 2 + (i * TAU) / Math.max(1, ids.length);
    const r = ring[id] === "inner" ? "inner" : "outer";
    const p = pointOn(geo.center, geo[r].rx, geo[r].ry, angle);
    out[id] = { x: p.x, y: p.y, angle, ring: r };
  });
  return out;
}

/**
 * Orbit positions: angles evenly spaced over the fixed `ids` order from 12 o'clock. A node keeps its
 * angle whichever ring it is on; working nodes sit on the inner ring (about 0.45 of the free half-size),
 * resting ones on the outer orbit (about 0.8, widened up to the canvas edge if the labels would touch).
 */
export function orbitLayout(ids: string[], ring: Record<string, OrbitRing>, viewport: LayoutViewport): Record<string, OrbitPlacement> {
  return orbitPositions(ids, ring, orbitFit(ids, viewport));
}

/** The first outer share whose all-outer arrangement has no touching badges or labels. */
function orbitFit(ids: string[], viewport: LayoutViewport, labels: Record<string, string> = {}) {
  let geo = orbitRadii(viewport);
  for (const share of [0.8, 0.9, 1]) {
    geo = orbitRadii(viewport, share);
    const pos = orbitPositions(ids, {}, geo);
    const nodes = Object.fromEntries(ids.map((id, index) => [id, { id, ...pos[id]!, ring: "worker" as BrainRing, scale: geo.scale, index, label: labels[id] ?? id }]));
    if (!overlapCount(nodes, true)) break;
  }
  return geo;
}

function orbitBrain(nodes: LayoutNode[], viewport: LayoutViewport, ring: Record<string, OrbitRing>): BrainLayout {
  const ids = nodes.map((n) => n.id);
  const labels = Object.fromEntries(nodes.map((n) => [n.id, n.label ?? n.id]));
  const geo = orbitFit(ids, viewport, labels);
  const pos = orbitPositions(ids, ring, geo);
  const out: Record<string, NodePlacement> = {};
  nodes.forEach((n, index) => {
    const p = pos[n.id]!;
    // BrainRing keeps its two values: "engine" is the inner (working) ring, "worker" the outer orbit.
    out[n.id] = { id: n.id, x: p.x, y: p.y, angle: p.angle, ring: p.ring === "inner" ? "engine" : "worker", scale: geo.scale, index, label: labels[n.id] };
  });
  return {
    width: geo.width, height: geo.height, center: geo.center, coreRadius: geo.coreRadius,
    engineRx: geo.inner.rx, engineRy: geo.inner.ry, workerRx: geo.outer.rx, workerRy: geo.outer.ry,
    scale: geo.scale, compact: true, badgeSize: geo.badge, nodes: out,
  };
}

function roleLayout(engines: LayoutNode[], workers: LayoutNode[], viewport: LayoutViewport): BrainLayout {
  const width = Math.max(620, viewport.width);
  const height = Math.max(320, viewport.height);
  const center = { x: width / 2, y: height / 2 };
  const columns = [Math.max(CARD_W / 2 + 18, width * 0.16), Math.min(width - CARD_W / 2 - 18, width * 0.84)];
  const count = Math.max(engines.length, workers.length, 1);
  const scale = Math.max(MIN_SCALE, Math.min(brainScale({ width, height }), (height - 48) / (count * CARD_H + (count - 1) * CARD_GAP)));
  const compact = true;
  const row = (i: number, n: number) => (n <= 1 ? center.y : 36 + ((height - 108) * i) / (n - 1));
  const out: Record<string, NodePlacement> = {};
  engines.forEach((n, i) => {
    const x = columns[0]!;
    const y = row(i, engines.length);
    out[n.id] = { id: n.id, x, y, angle: Math.atan2(y - center.y, x - center.x), ring: "engine", scale, index: i, label: n.label ?? n.id };
  });
  workers.forEach((n, i) => {
    const x = columns[1]!;
    const y = row(i, workers.length);
    out[n.id] = { id: n.id, x, y, angle: Math.atan2(y - center.y, x - center.x), ring: "worker", scale, index: i, label: n.label ?? n.id };
  });
  return {
    width, height, center, coreRadius: BASE_CORE_RADIUS * scale,
    engineRx: 0, engineRy: 0, workerRx: 0, workerRy: 0, scale, compact, badgeSize: compactBadgeSize(scale), nodes: out,
  };
}

/** Pure deterministic layout. Orbit keeps the given node order around the ring; By role splits engines and workers. */
export function layoutBrain(nodes: LayoutNode[], viewport: LayoutViewport, mode: BrainMode = "orbit", ring: Record<string, OrbitRing> = {}): BrainLayout {
  if (mode === "orbit") return orbitBrain(nodes, viewport, ring);
  return roleLayout(nodes.filter(isEngine), nodes.filter((n) => !isEngine(n)), viewport);
}

/** Label centred on the largest gap between card-centre angles on its track. */
export function ringLabelPlacement(layout: BrainLayout, ring: BrainRing, text: string, scale = layout.scale): RingLabelPlacement | null {
  const angles = Object.values(layout.nodes).filter((p) => p.ring === ring).map((p) => p.angle).sort((a, b) => a - b);
  if (!angles.length) return null;
  const gaps = angles.map((current, i) => {
    const next = angles[(i + 1) % angles.length]! + (i === angles.length - 1 ? TAU : 0);
    return { current, next, size: next - current };
  }).sort((a, b) => b.size - a.size);
  const rx = ring === "engine" ? layout.engineRx : layout.workerRx;
  const ry = ring === "engine" ? layout.engineRy : layout.workerRy;
  const fontSize = Math.max(CAPTION_TEXT_MIN, 11 * scale);
  const width = text.length * fontSize * 0.62;
  const height = fontSize + 4;
  const cards = Object.values(layout.nodes).map((p) => nodeRect(p, true));
  const at = (angle: number) => {
    const x = layout.center.x + Math.cos(angle) * rx;
    const y = layout.center.y + Math.sin(angle) * ry;
    const box = { left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
    return { x, y, angle, fontSize, width, height, box };
  };
  // Prefer the middle of the largest gap, but slide within that gap until the
  // whole label clears every card. A hidden label is better than an overlapping one.
  for (const gap of gaps) {
    const pad = Math.min(gap.size * 0.18, 0.18);
    const start = gap.current + pad;
    const end = gap.next - pad;
    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const angle = start + ((end - start) * i) / steps;
      const label = at(angle);
      if (label.box.left >= 0 && label.box.right <= layout.width && label.box.top >= 0 && label.box.bottom <= layout.height && cards.every((card) => !rectsIntersect(label.box, card))) return label;
    }
  }
  return null;
}

/** Nearest point on the card's axis-aligned box along the line from the core. */
export function cardEdgePoint(place: NodePlacement, center: { x: number; y: number }, scale = place.scale, compact = false): { x: number; y: number } {
  const dx = place.x - center.x;
  const dy = place.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  if (compact) {
    const r = compactBadgeSize(scale) / 2;
    return { x: place.x - ux * r, y: place.y - uy * r };
  }
  const tx = Math.abs(ux) > 1e-6 ? (CARD_W * scale) / 2 / Math.abs(ux) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(uy) > 1e-6 ? (CARD_H * scale) / 2 / Math.abs(uy) : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);
  return { x: place.x - ux * t, y: place.y - uy * t };
}

function qPoint(start: { x: number; y: number }, control: { x: number; y: number }, end: { x: number; y: number }, t: number) {
  const u = 1 - t;
  return { x: u * u * start.x + 2 * u * t * control.x + t * t * end.x, y: u * u * start.y + 2 * u * t * control.y + t * t * end.y };
}

function pathHits(start: { x: number; y: number }, control: { x: number; y: number }, end: { x: number; y: number }, obstacles: Rect[]): number {
  if (!obstacles.length) return 0;
  let hits = 0;
  for (const box of obstacles) {
    for (let i = 0; i <= 64; i++) {
      const p = qPoint(start, control, end, i / 64);
      if (p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom) { hits++; break; }
    }
  }
  return hits;
}

/**
 * One gentle clockwise quadratic from the core's outer ring to the badge's
 * outer edge. The control point sits at the chord midpoint with an 8% lateral
 * offset, so every arm has the same sweep direction and no S-bends. Layout
 * selection rotates the whole outer ring when this path would cross a badge.
 */
export function armGeometry(
  place: NodePlacement,
  center: { x: number; y: number },
  coreRadius: number,
  _index: number,
  obstacles: Rect[] = [],
  compact = false,
): ArmGeometry {
  const end = cardEdgePoint(place, center, place.scale, compact);
  const baseAngle = Math.atan2(place.y - center.y, place.x - center.x);
  const build = (startAngle: number, factor: number): ArmGeometry => {
    const start = { x: center.x + Math.cos(startAngle) * coreRadius, y: center.y + Math.sin(startAngle) * coreRadius };
    const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy) || 1;
    const normal = { x: -dy / chord, y: dx / chord };
    const offset = chord * factor;
    const control = { x: mid.x + normal.x * offset, y: mid.y + normal.y * offset };
    const hits = pathHits(start, control, end, obstacles);
    return {
      start, end, mid, control, normal,
      path: `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} Q ${control.x.toFixed(2)} ${control.y.toFixed(2)} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`,
      reverse: `M ${end.x.toFixed(2)} ${end.y.toFixed(2)} Q ${control.x.toFixed(2)} ${control.y.toFixed(2)} ${start.x.toFixed(2)} ${start.y.toFixed(2)}`,
      bendAngle: (Math.atan2(2 * offset, chord) * 180) / Math.PI,
      clear: hits === 0,
      hits,
    };
  };
  // The direct anchor is the intended look. When an inner badge blocks it,
  // slide the core anchor by a few degrees, then keep the first collision-free
  // route. The 8% clockwise sweep stays identical for every arm.
  const shifts = [0, -0.08, 0.08, -0.16, 0.16, -0.24, 0.24, -0.32, 0.32, -0.4, 0.4];
  let best: ArmGeometry | null = null;
  for (const shift of shifts) {
    const arm = build(baseAngle + shift, 0.08);
    if (arm.clear) return arm;
    if (!best || arm.hits < best.hits) best = arm;
  }
  // 26 Nov: with six engines the Antigravity arm went through Sonnet's badge at about a quarter of canvas
  // sizes, every 8% route was blocked. A deeper bend, still clockwise, goes round the badge instead.
  const wide = [...shifts, -0.5, 0.5, -0.6, 0.6, -0.7, 0.7, -0.8, 0.8];
  for (const factor of [0.08, 0.14, 0.2, 0.26]) {
    for (const shift of wide) {
      const arm = build(baseAngle + shift, factor);
      if (arm.clear) return arm;
    }
  }
  return best!;
}


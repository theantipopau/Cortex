import { useDismiss } from "./useDismiss";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Activity, AlertTriangle, Check, ChevronDown, Clock3, Power } from "lucide-react";
import { CortexMark } from "../CortexMark";
import type { Job } from "../api";
import { agoShort, orbitOrder, type BrainLink, type BrainModel, type BrainNode } from "./model";
import { ProviderLogo } from "./icons";
import { BrainPanel } from "./BrainPanel";
import {
  COMPACT_LABEL_GAP, COMPACT_LABEL_H, COMPACT_TAG_GAP, COMPACT_TAG_H,
  STATUS_BADGE_R, armGeometry, statusBadgeCenter,
  compactDisplayName, compactLabelWidth, layoutBrain, nodeRect, paddedRect,
  rectCircleIntersects, rectsIntersect, shortModelName, type NodePlacement, type Rect,
} from "./layout";

export type BrainLayout = "orbit" | "role";
type Point = { x: number; y: number };
/** One of Cortex's own Claude subagents (counted on the core). */
export type Subagent = { id: string; type: string; description: string; finished: boolean; at: number };

const STATUS_ICON = { idle: Check, busy: Activity, cooldown: Clock3, exhausted: AlertTriangle, off: Power } as const;
/** Cut on a word to at most `max` characters, ending in "…". */
function cutOnWord(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // A cut that lands just before a space keeps the whole last word ("Review the API…", not "Review the…").
  const head = t.slice(0, max);
  const space = t[max] === " " ? max : head.lastIndexOf(" ");
  return `${(space > 0 ? head.slice(0, space) : head.slice(0, max - 1)).trimEnd()}…`;
}

/** The one label an arm carries: its job's task and running time, or "N jobs · newest task". */
export function armLabel(jobs: Job[], now: number): string {
  if (!jobs.length) return "";
  if (jobs.length === 1) return `${cutOnWord(jobs[0]!.task || "job", 32)} · ${agoShort(now - jobs[0]!.startedAt).replace(" ago", "")}`;
  const newest = jobs.reduce((a, b) => (b.startedAt > a.startedAt ? b : a));
  return `${jobs.length} jobs · ${cutOnWord(newest.task || "job", 24)}`;
}

/** 3.2.2: with nothing running, each arm says what its agent did last: result, task and age. */
export function lastJobLabels(jobs: Job[], worker: string, now: number): { tries: string[]; bad: boolean; tip: string } | null {
  if (jobs.some((j) => j.state === "running" || j.state === "queued")) return null;
  const last = jobs.filter((j) => j.worker === worker).reduce<Job | null>((a, j) => (!a || (j.endedAt ?? j.startedAt) > (a.endedAt ?? a.startedAt) ? j : a), null);
  if (!last) return null;
  const word = JOB_TIP[last.state] ?? last.state;
  const result = word[0]!.toUpperCase() + word.slice(1);
  const age = agoShort(now - (last.endedAt ?? last.startedAt)).replace(" ago", "");
  const text = (max: number) => `${result} · ${cutOnWord(last.task || "job", max)} · ${age}`;
  return { tries: [text(28), text(16), `${result} · ${age}`], bad: !["done", "no_changes", "cancelled"].includes(last.state), tip: `Last job: ${text(80)}` };
}

/** 3.2.1: an agent's job tentacles: running jobs first, then today's newest finished ones, at most five. */
export function jobTentacles(jobs: Job[], worker: string, now: number, max = 5): { shown: Job[]; more: number } {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const mine = jobs.filter((j) => j.worker === worker && (j.state === "running" || j.state === "queued" || (j.endedAt ?? j.startedAt) >= day.getTime()));
  const live = mine.filter((j) => j.state === "running" || j.state === "queued").sort((a, b) => b.startedAt - a.startedAt);
  const done = mine.filter((j) => !live.includes(j)).sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));
  const all = [...live, ...done];
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}

const JOB_TIP: Record<string, string> = { running: "running", queued: "queued", done: "done", no_changes: "no changes", no_output: "no output", error: "failed", timeout: "timed out", cancelled: "cancelled" };
/** Short tentacles fanning out from an agent, away from the core: one per job, tip coloured by its state. */
function JobTentacles({ worker, accent, jobs, more, placement, center, now, dim, onOpen }: {
  worker: string; accent: string; jobs: Job[]; more: number; placement: NodePlacement; center: Point; now: number; dim: boolean; onOpen?: (id: string) => void;
}) {
  if (!jobs.length) return null;
  const s = placement.scale;
  let base = Math.atan2(placement.y - center.y, placement.x - center.x);
  // The name sits under the badge: a fan pointing down swings up and to the side instead.
  if (Math.sin(base) > 0.55) base += Math.cos(base) >= 0 ? -1.1 : 1.1;
  const step = 0.44; const len = 50 * s; const r0 = 30 * s;
  const tips: Point[] = [];
  const arms = jobs.map((j, i) => {
    const a = base + (i - (jobs.length - 1) / 2) * step;
    const dir = { x: Math.cos(a), y: Math.sin(a) }; const nrm = { x: -dir.y, y: dir.x };
    const start = { x: placement.x + dir.x * r0, y: placement.y + dir.y * r0 };
    const end = { x: start.x + dir.x * len, y: start.y + dir.y * len };
    const curl = (i % 2 ? 1 : -1) * 11 * s;
    const control = { x: (start.x + end.x) / 2 + nrm.x * curl, y: (start.y + end.y) / 2 + nrm.y * curl };
    tips.push(end);
    const state = j.state === "running" || j.state === "queued" ? "running" : j.state === "done" || j.state === "no_changes" ? "ok" : "bad";
    const age = agoShort(now - (j.endedAt ?? j.startedAt));
    return (
      <g key={j.id} className={`brain-job is-${state}${state === "running" ? " is-running" : ""}`} data-worker={worker}
        style={{ transformOrigin: `${start.x}px ${start.y}px`, animationDelay: `${-i * 0.7}s` } as CSSProperties}
        {...(onOpen ? { role: "button", tabIndex: 0, "aria-label": `Open job: ${cutOnWord(j.task || "job", 60)}`, onClick: () => onOpen(j.id), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(j.id); } } } : {})}>
        <title>{`${cutOnWord(j.task || "job", 80)}\n${JOB_TIP[j.state] ?? j.state} · ${age}`}</title>
        <path className="brain-job-body" d={taperPath(start, control, end, 4.2 * s, 1 * s, 10)} />
        <circle className="brain-job-tip" cx={end.x} cy={end.y} r={4 * s} />
        <circle className="brain-job-hit" cx={end.x} cy={end.y} r={10 * s} />
      </g>
    );
  });
  const last = tips[tips.length - 1]!;
  const out = { x: last.x + Math.cos(base) * 6 * s, y: last.y + Math.sin(base) * 6 * s };
  return (
    <g className={`brain-jobs${dim ? " is-dim" : ""}`} style={{ "--arm-color": accent } as CSSProperties}>
      {arms}
      {more > 0 && <text className="brain-job-more" data-worker={worker} x={out.x + 8 * s} y={out.y} dominantBaseline="central">{`+${more}`}</text>}
    </g>
  );
}

/** The `selected` value that opens Cortex's own panel. */
const CORE_PANEL = "@core";
const timeLabel = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function CompactNode({ node, interactive = true, placement, selected, dim, now, onSelect, onHover }: {
  node: BrainNode; interactive?: boolean; placement: NodePlacement; selected: boolean; dim: boolean; now: number; onSelect: () => void; onHover?: (on: boolean) => void;
}) {
  const scale = placement.scale;
  const quota = node.quota.leftPct;
  const labelWidth = compactLabelWidth(node.label) / scale;
  const variant = node.id === "claude-sonnet" ? "S" : node.id === "claude-haiku" ? "H" : null;
  const status = node.active ? "CORTEX" : node.statusLabel;
  // A worker failing job after job must not wear a green tick (Freebuff, 22 Nov): idle turns amber with a warning.
  const warn = node.degraded && node.status === "idle";
  const Icon = warn ? AlertTriangle : STATUS_ICON[node.status];
  const circumference = 2 * Math.PI * 26;
  // CORTEX sits in the 2 px gap below the badge; the name follows below it.
  const labelY = 28 + COMPACT_TAG_H + (COMPACT_TAG_GAP + COMPACT_LABEL_GAP) / scale;
  // statusBadgeCenter is in screen pixels; this group is already scaled.
  const statusX = (statusBadgeCenter(scale) / scale) * Math.SQRT1_2;
  const statusY = -statusX;
  const cooldown = node.cooldownUntil > now ? ` · cooldown ${timeLabel(node.cooldownStart)}–${timeLabel(node.cooldownUntil)}` : "";
  return (
    <g
      className={`brain-node brain-compact${selected ? " is-selected" : ""}${dim ? " is-dim" : ""}${node.active ? " is-active" : ""} status-${node.status}`}
      {...(interactive ? { role: "button", tabIndex: 0 } : {})}
      aria-label={`${node.label}, ${node.model}, ${status}, ${quota === null ? "quota unknown" : `${Math.round(quota)} percent left`}`}
      data-node-id={node.id}
      {...(interactive ? { onClick: onSelect, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(); } } } : {})}
      onMouseEnter={() => onHover?.(true)} onMouseLeave={() => onHover?.(false)} onFocus={() => onHover?.(true)} onBlur={() => onHover?.(false)}
      transform={`translate(${placement.x} ${placement.y}) scale(${scale})`}
    >
      <title>{`${node.label} · ${node.model}\n${status}${quota === null ? "" : ` · ${Math.round(quota)}% left`}${cooldown}${node.reason ? `\n${node.reason}` : ""}${node.degraded ? `\nDEGRADED: ${node.degradedReason}` : ""}`}</title>
      {node.active && <circle className="brain-badge-active" r="31" />}
      <circle className="brain-badge-bg" r="28" />
      <circle className="brain-badge-quota-track" r="26" />
      {quota !== null && (
        <circle
          className={`brain-badge-quota lvl-${node.status}`} r="26" stroke={node.provider.accent}
          strokeDasharray={circumference} strokeDashoffset={circumference * (1 - quota / 100)}
          transform="rotate(-90)"
        />
      )}
      <foreignObject x="-16.8" y="-16.8" width="33.6" height="33.6">
        <div className="brain-badge-logo"><ProviderLogo id={node.id} size={33.6} /></div>
      </foreignObject>
      {variant && (
        <g className="brain-badge-variant-chip" transform="translate(-25 21.5)" aria-hidden="true">
          <rect x="-7.5" y="-7" width="15" height="14" rx="7" />
          <text x="0" y="3.2" textAnchor="middle" fill={node.provider.accent}>{variant}</text>
        </g>
      )}
      <circle className={`brain-badge-status ${warn ? "degraded" : node.status}`} cx={statusX} cy={statusY} r={STATUS_BADGE_R} />
      <foreignObject x={statusX - STATUS_BADGE_R} y={statusY - STATUS_BADGE_R} width={STATUS_BADGE_R * 2} height={STATUS_BADGE_R * 2}>
        <div className="brain-badge-status-icon"><Icon size={9} /></div>
      </foreignObject>
      <foreignObject
        x={-labelWidth / 2} y={labelY}
        width={labelWidth} height={COMPACT_LABEL_H / scale}
      >
        <div className="brain-compact-name" style={{ fontSize: 12 / scale, lineHeight: `${COMPACT_LABEL_H / scale}px` }}>{compactDisplayName(node.label)}</div>
      </foreignObject>
    </g>
  );
}

type Pt = { x: number; y: number };
/** A tentacle body: the quadratic arm as a filled shape, wide at the core and thin at the agent. */
export function taperPath(start: Pt, control: Pt, end: Pt, w0: number, w1: number, steps = 12): string {
  const left: string[] = []; const right: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; const u = 1 - t;
    const x = u * u * start.x + 2 * u * t * control.x + t * t * end.x;
    const y = u * u * start.y + 2 * u * t * control.y + t * t * end.y;
    const dx = 2 * u * (control.x - start.x) + 2 * t * (end.x - control.x);
    const dy = 2 * u * (control.y - start.y) + 2 * t * (end.y - control.y);
    const len = Math.hypot(dx, dy) || 1;
    const w = (w0 + (w1 - w0) * t) / 2;
    left.push(`${(x - (dy / len) * w).toFixed(1)} ${(y + (dx / len) * w).toFixed(1)}`);
    right.push(`${(x + (dy / len) * w).toFixed(1)} ${(y - (dx / len) * w).toFixed(1)}`);
  }
  return `M ${left.join(" L ")} L ${right.reverse().join(" L ")} Z`;
}

function Arm({ node, link, live, last, taken, placement, center, coreRadius, index, now, dim, obstacles, compact }: {
  node: BrainNode; link?: BrainLink; live: Job[]; last: ReturnType<typeof lastJobLabels>; taken: Rect[]; placement: NodePlacement; center: Point;
  coreRadius: number; index: number; now: number; dim: boolean; obstacles: Rect[]; compact: boolean;
}) {
  const g = armGeometry(placement, center, coreRadius, index, obstacles, compact);
  const scale = placement.scale;
  const accent = node.provider.accent;
  const busy = node.status === "busy";
  const unavailable = node.status === "exhausted" || node.status === "cooldown" || node.status === "off";
  const w0 = (busy ? 7 : unavailable ? 2 : 4.5) * scale; const w1 = (busy ? 1.6 : 0.8) * scale;
  const body = taperPath(g.start, g.control, g.end, w0, w1);
  const style = { "--arm-color": accent, "--arm-scale": scale } as CSSProperties;
  // 3.1.6 Orbit: one label per arm; the routing reason, scope and locks move into its tooltip.
  const full = armLabel(live, now);
  const tip = [full || last?.tip, link?.reason, link?.scope, link?.locked.length ? `locks ${link.locked.join(" + ")}` : ""].filter(Boolean).join(" · ");
  // The label sits beside the arm where it clears every badge, name and the core; failing that it
  // drops to the running time, then to the tooltip alone. It also keeps more room from every other worker than from its own arm, so it never reads as a neighbour's. ponytail: 12 px mono width estimate.
  const solids = [...obstacles, paddedRect(nodeRect(placement, compact), 4 * scale)];
  const spot = (text: string) => {
    const w = text.length * 7.3 + 6;
    for (const t of [0.5, 0.3, 0.7]) for (const off of [14, 30, 48, 70]) for (const side of [1, -1]) for (const anchor of ["middle", "start", "end"] as const) {
      const u = 1 - t;
      const x = u * u * g.start.x + 2 * u * t * g.control.x + t * t * g.end.x + g.normal.x * side * off;
      const y = u * u * g.start.y + 2 * u * t * g.control.y + t * t * g.end.y + g.normal.y * side * off;
      const left = anchor === "middle" ? x - w / 2 : anchor === "start" ? x : x - w;
      const rect = { left, right: left + w, top: y - 9, bottom: y + 9 };
      if (rectCircleIntersects(rect, center.x, center.y, coreRadius + 6) || [...solids, ...taken].some((r) => rectsIntersect(rect, r)) || obstacles.some((r) => rectsIntersect(rect, paddedRect(r, off)))) continue;
      taken.push(rect);
      return { x, y, anchor };
    }
    return null;
  };
  // A bare "4m" said nothing about the job; a short task name comes before it.
  const time = full.split(" · ").pop() ?? "";
  const tries = !full ? last?.tries ?? [] : live.length > 1 ? [full, `${live.length} jobs`] : [full, `${cutOnWord(live[0]!.task || "job", 14)} · ${time}`, time];
  let pick: { text: string; at: { x: number; y: number; anchor: "middle" | "start" | "end" } } | undefined;
  for (const text of tries) { const a = spot(text); if (a) { pick = { text, at: a }; break; } }
  const label = pick?.text ?? ""; const at = pick?.at ?? { x: 0, y: 0, anchor: "middle" as const };
  return (
    <g className={`brain-arm${busy ? " is-busy" : ""}${unavailable ? " is-unavailable" : ""}${node.active ? " is-active" : ""}${link?.mode === "read" ? " is-read" : ""}${dim ? " is-dim" : ""}`} style={style} data-node-id={node.id}>
      {tip && <title>{tip}</title>}
      <path className="brain-arm-glow" d={g.path} />
      <path className="brain-arm-body" d={body} />
      <path
        className="brain-arm-line" d={g.path}
        {...(busy && link?.mode === "read" ? { strokeDasharray: "6 4" } : {})}
      />
      <circle className="brain-arm-dot" cx={g.start.x} cy={g.start.y} r={3 * scale} fill={accent} />
      <circle className="brain-arm-dot" cx={g.end.x} cy={g.end.y} r={3 * scale} fill={accent} />
      {live.map((j, i) => (
        <circle
          key={j.id} className="brain-pulse" r={3 * scale} fill={accent}
          style={{ offsetPath: `path("${g.path}")`, animationDelay: `${(-i * 2.7) / live.length}s`, offsetDistance: `${Math.round(((i + 1) / (live.length + 1)) * 100)}%` } as CSSProperties}
        />
      ))}
      {label && <text className={`brain-arm-label${full ? "" : ` is-last${last?.bad ? " is-bad" : ""}`}`} x={at.x} y={at.y} textAnchor={at.anchor} dominantBaseline="central" {...(full ? { fill: accent } : {})}>{label}</text>}
    </g>
  );
}

/** A faint, slowly twinkling field behind the map. Deterministic positions, so renders and screenshots match. */
function BrainStars({ width, height }: { width: number; height: number }) {
  const stars = useMemo(() => {
    let seed = 7;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    return Array.from({ length: 46 }, (_, i) => ({ i, x: rnd() * width, y: rnd() * height, r: 0.6 + rnd() * 1.1, d: rnd() * 6 }));
  }, [width, height]);
  return <g className="brain-stars" aria-hidden="true">{stars.map((s) => <circle key={s.i} cx={s.x} cy={s.y} r={s.r} style={{ animationDelay: `${-s.d}s` }} />)}</g>;
}

/**
 * Cost halo: a ring around each agent whose thickness is its share of today's
 * recorded input tokens, so the expensive agents look hot. Only recorded usage counts.
 */
export function haloShares(jobs: Job[], now: number): Record<string, number> {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const tokens: Record<string, number> = {};
  for (const j of jobs) {
    if ((j.endedAt ?? j.startedAt) < day.getTime()) continue;
    const t = j.usage?.inputTokens ?? 0;
    if (t > 0) tokens[j.worker] = (tokens[j.worker] ?? 0) + t;
  }
  const total = Object.values(tokens).reduce((a, b) => a + b, 0);
  return total ? Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, v / total])) : {};
}
function BrainHalos({ placements, jobs, now, scale }: { placements: Record<string, NodePlacement>; jobs: Job[]; now: number; scale: number }) {
  const shares = haloShares(jobs, now);
  return (
    <g className="brain-halos" aria-hidden="true">
      {Object.entries(shares).map(([id, share]) => {
        const p = placements[id];
        if (!p || share < 0.02) return null;
        return <circle key={id} className={`brain-halo${share > 0.5 ? " is-hot" : ""}`} cx={p.x} cy={p.y} r={40 * scale} strokeWidth={2 + share * 14 * scale}><title>{`${Math.round(share * 100)}% of today's recorded tokens`}</title></circle>;
      })}
    </g>
  );
}

function Core({ engine, model, status, radius, busy, center, onOpen, ping = 0 }: {
  engine: string; model: string; status: string; radius: number; busy: boolean; center: Point; onOpen?: () => void;
  /** Bumped when the user sends Cortex a chat message: one ripple goes out from the core. */
  ping?: number;
}) {
  const mark = Math.round(radius * 1.15);
  return (
    <g className={`brain-core${onOpen ? " is-clickable" : ""}`} transform={`translate(${center.x} ${center.y})`} aria-label={`Cortex core: ${engine} ${model}, ${status}`}
      {...(onOpen ? { role: "button", tabIndex: 0, onClick: onOpen, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } } } : {})}>
      <title>{`${engine} · ${model}${onOpen ? "\nCortex details" : ""}`}</title>
      <circle className={`brain-core-halo${busy ? "" : " is-breathing"}`} r={radius + 10} />
      {/* keyed on the engine: an engine switch remounts it and plays one shockwave */}
      <circle key={engine} className="brain-core-shock" r={radius} />
      {ping > 0 && [0, 1].map((i) => <circle key={`ping-${ping}-${i}`} className="brain-core-ping" r={radius} style={{ animationDelay: `${i * 0.35}s` }} />)}
      <circle className="brain-core-ring" r={radius} />
      {/* glows with the spoken voice (--voice-level) */}
      <circle className={`brain-core-arc is-a${busy ? " is-busy" : ""}`} r={radius + 9} />
      <foreignObject x={-mark / 2} y={-mark / 2} width={mark} height={mark}>
        <div className="brain-core-inner"><CortexMark className="brain-core-mark" size={mark} label="" /></div>
      </foreignObject>
    </g>
  );
}

/** The core's state line, drawn after the arms so an arm running below the core never strikes through it. */
function CoreCaption({ model, status, radius, center, scale, subagents = 0 }: { model: string; status: string; radius: number; center: Point; scale: number; subagents?: number }) {
  const font = Math.max(12, 11 * scale);
  return (
    <g className="brain-core-caption" transform={`translate(${center.x} ${center.y})`} aria-hidden="true">
      <text className="brain-core-state" y={radius + 14 + font} textAnchor="middle" fontSize={font}>{`${status} · ${shortModelName(model)}`.toUpperCase()}</text>
      {subagents > 0 && (
        <text className="brain-core-subagents" y={radius + 18 + font * 2.2} textAnchor="middle" fontSize={font}>{`${subagents} subagent${subagents === 1 ? "" : "s"}`}</text>
      )}
    </g>
  );
}

function legendItems() {
  return [
    ["idle", "idle"], ["busy", "busy"], ["cooldown", "cooldown"], ["exhausted", "exhausted"], ["off", "off"],
  ] as const;
}

export function BrainView({ model: fullModel, core, now, reducedMotion = false, readOnly = false, onStartJob, onTerminal, onOpenJob, onOpenCortex, jobs = [], subagents = [], ping = 0 }: {
  model: BrainModel;
  core: { engine: string; model: string; status: string; working?: boolean; contextTokens?: number | null; compactAt?: number };
  now: number;
  reducedMotion?: boolean;
  /** The wall gets details without a drawer, start button, terminal link or job action. */
  readOnly?: boolean;
  onStartJob: (id: string) => void;
  onTerminal: (id: string) => void;
  onOpenJob: (id: string) => void;
  /** Clicking the core: the Cortex chat (or its terminal). */
  onOpenCortex?: () => void;
  /** Running and recent jobs grow branches off their agent. */
  jobs?: Job[];
  /** Cortex's own Claude subagents hang off the core. */
  subagents?: Subagent[];
  /** Bumped on each chat message the user sends: the core ripples once. */
  ping?: number;
}) {
  const [mode, setMode] = useState<BrainLayout>("orbit");
  const [focus, setFocus] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const legendBtn = useRef<HTMLSpanElement>(null);
  useDismiss(legendOpen, legendBtn, () => setLegendOpen(false));
  // 3.2.1: agents that are off, not connected or out of quota step aside by default and come back with a job.
  const [showUnused, setShowUnusedState] = useState(() => { try { return localStorage.getItem("cortex.brain.hideUnused") === "0"; } catch { return false; } });
  const setShowUnused = (fn: (v: boolean) => boolean) => setShowUnusedState((v) => { const next = fn(v); try { localStorage.setItem("cortex.brain.hideUnused", next ? "0" : "1"); } catch { /* storage unavailable */ } return next; });
  const unused = useMemo(() => fullModel.nodes.filter((n) => n.kind !== "engine" && !n.active && (n.status === "off" || n.status === "exhausted" || n.state === "off" || n.authFailed)
    && !jobs.some((j) => j.worker === n.id && (j.state === "running" || j.state === "queued"))), [fullModel.nodes, jobs]);
  const model = useMemo(() => (showUnused || !unused.length ? fullModel : { ...fullModel, nodes: fullModel.nodes.filter((n) => !unused.includes(n)) }), [fullModel, unused, showUnused]);
  const [reduced, setReduced] = useState(reducedMotion);
  const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));
  const [viewport, setViewport] = useState({ width: 960, height: 540 });
  const canvasRef = useRef<HTMLDivElement>(null);
  // Zoom and pan: wheel zooms around the pointer, dragging the background pans, double-click resets.
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const [hover, setHover] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const toSvg = (clientX: number, clientY: number) => {
    const el = svgRef.current; const r = el?.getBoundingClientRect();
    if (!el || !r || !r.width || !el.viewBox?.baseVal) return { x: 0, y: 0, s: 1 };
    const vb = el.viewBox.baseVal; const s = Math.max(vb.width / r.width, vb.height / r.height);
    return { x: (clientX - r.left) * s, y: (clientY - r.top) * s, s };
  };
  const zoomAt = (factor: number, px: number, py: number) => setView((v) => {
    const k = Math.min(4, Math.max(0.6, v.k * factor));
    const f = k / v.k;
    return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
  });
  useEffect(() => {
    const el = svgRef.current;
    if (!el || readOnly) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); const pt = toSvg(e.clientX, e.clientY); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, pt.x, pt.y); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  useEffect(() => {
    if (reducedMotion) { setReduced(true); return; }
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!m) return;
    const change = () => setReduced(m.matches);
    change();
    m.addEventListener?.("change", change);
    return () => m.removeEventListener?.("change", change);
  }, [reducedMotion]);
  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const width = Math.max(320, Math.round(r.width || 960));
      const height = Math.max(240, Math.round(r.height || 540));
      setViewport((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 100);
    });
    ro.observe(el);
    return () => { if (timer) clearTimeout(timer); ro.disconnect(); };
  }, []);
  const effectiveMode = mode;
  // 3.1.6 Calm order: fixed when the Brain opens (most-used in 7 days, then name); providers added later join at the end.
  const order = useRef<string[]>([]);
  const nodes = useMemo(() => {
    if (!order.current.length) order.current = orbitOrder(model.nodes.map((n) => n.id), jobs, now);
    for (const n of model.nodes) if (!order.current.includes(n.id)) order.current.push(n.id);
    return [...model.nodes].sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.nodes]);
  const rings = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n.state === "running" ? "inner" as const : "outer" as const])), [nodes]);
  const layout = useMemo(() => layoutBrain(nodes, viewport, effectiveMode, rings), [nodes, viewport, effectiveMode, rings]);
  const compact = layout.compact;
  const focusedNode = focus === "all" ? null : model.nodes.find((n) => n.id === focus);
  const isDim = (id: string) => !!focusedNode && focusedNode.id !== id;
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const hasToday = model.nodes.some((n) => n.jobs.some((j) => j.startedAt >= dayStart.getTime()));

  // Arm labels claim their spot in draw order, so two arms never print over each other.
  // The core's own caption ("DELEGATING · OPUS") is there first.
  const capFont = Math.max(12, 11 * layout.scale); const capHalf = `${core.status} · ${shortModelName(core.model)}`.length * capFont * 0.34 + 6;
  const labelsTaken: Rect[] = [{ left: layout.center.x - capHalf, right: layout.center.x + capHalf, top: layout.center.y + layout.coreRadius + 10, bottom: layout.center.y + layout.coreRadius + 18 + capFont }];
  return (
    <section className="brain-view" aria-label="Brain View" data-testid="brain-view">
      <header className="brain-toolbar">
        <div>
          <h2>Brain View</h2>
          <p>{model.links.length ? `${model.links.length} live ${model.links.length === 1 ? "arm" : "arms"}` : core.working ? "Cortex is thinking · no job running" : core.status !== "READY" ? `Cortex is ${core.status.toLowerCase()} · no job running` : (jobs.some((j) => j.endedAt !== undefined) ? `${jobs.filter((j) => j.endedAt !== undefined).length} recent jobs · none running` : "Idle arms · no job running")}</p>
        </div>
        <div className="brain-controls">
          {compact && (
            <span ref={legendBtn} className="brain-legend-anchor"><button type="button" className="brain-legend-btn" aria-expanded={legendOpen} onClick={() => setLegendOpen((v) => !v)}>
              Legend
            </button>
              {compact && legendOpen && (
                <div className="brain-legend-popover" role="dialog" aria-label="Status legend">
                  {legendItems().map(([key, label]) => <span key={key}><i className={`brain-legend-icon ${key}`} />{label}</span>)}
                  <span><i className="brain-legend-icon read" />read</span>
                  <span><i className="brain-legend-icon edit" />edit</span>
                  <span><i className="brain-legend-icon ring" />fallback engines</span>
                  <span><i className="brain-legend-icon ring" />workers</span>
                </div>
              )}
            </span>
          )}
          {unused.length > 0 && (
            <button type="button" className="brain-legend-btn" aria-pressed={showUnused} onClick={() => setShowUnused((v) => !v)} title={unused.map((n) => `${n.label}: ${n.reason || n.statusLabel}`).join(" · ")}>
              {showUnused ? `Hide offline (${unused.length})` : `Show all (+${unused.length})`}
            </button>
          )}
          <label>Layout <span className="dash-select-wrap"><select aria-label="Brain layout" value={effectiveMode} onChange={(e) => setMode(e.target.value === "role" ? "role" : "orbit")}><option value="orbit">Orbit</option><option value="role">By role</option></select><ChevronDown size={12} /></span></label>
          <label>Focus <span className="dash-select-wrap"><select aria-label="Brain focus" value={focus} onChange={(e) => setFocus(e.target.value)}><option value="all">Cortex (all)</option>{model.nodes.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select><ChevronDown size={12} /></span></label>
        </div>
      </header>
      <div ref={canvasRef} className={`brain-canvas-wrap${reduced || !visible ? " is-static" : ""}${effectiveMode === "role" ? " is-role" : ""}`}>
        <svg ref={svgRef} className={`brain-svg${view.k !== 1 || view.x || view.y ? " is-zoomed" : ""}`} viewBox={`0 0 ${layout.width} ${layout.height}`}
          onPointerDown={(e) => { if (readOnly || (e.target as Element).closest(".brain-node, .brain-core, .brain-job, a, button, .brain-hover")) return; drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; (e.currentTarget as Element).setPointerCapture?.(e.pointerId); }}
          onPointerMove={(e) => { const d = drag.current; if (!d) return; const sc = toSvg(0, 0).s; setView((v) => ({ ...v, x: d.vx + (e.clientX - d.x) * sc, y: d.vy + (e.clientY - d.y) * sc })); }}
          onPointerUp={() => { drag.current = null; }} onDoubleClick={(e) => { if (!readOnly && !(e.target as Element).closest(".brain-node, .brain-core")) setView({ k: 1, x: 0, y: 0 }); }} data-layout={`${layout.width}x${layout.height}`} data-rings={`${layout.engineRx},${layout.engineRy},${layout.workerRx},${layout.workerRy}`} role="img" aria-label="Cortex routing map">
          <defs>
            <linearGradient id="brain-core-stroke" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#A78BFA" /><stop offset="100%" stopColor="#5EEAD4" /></linearGradient>
            <radialGradient id="brain-core-fill" cx="50%" cy="42%" r="65%">
              <stop offset="0%" stopColor="#A78BFA" stopOpacity=".2" />
              <stop offset="100%" stopColor="#0C0D10" stopOpacity=".96" />
            </radialGradient>
          </defs>
          <BrainStars width={layout.width} height={layout.height} />
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <BrainHalos placements={layout.nodes} jobs={jobs} now={now} scale={layout.scale} />
          {effectiveMode === "orbit" && (
            <>
              <ellipse className="brain-track engine" cx={layout.center.x} cy={layout.center.y} rx={layout.engineRx} ry={layout.engineRy} />
              <ellipse className="brain-track worker" cx={layout.center.x} cy={layout.center.y} rx={layout.workerRx} ry={layout.workerRy} />
            </>
          )}
          {readOnly && effectiveMode === "orbit" && <BrainSilhouette center={layout.center} coreRadius={layout.coreRadius} />}
          <Core engine={core.engine} model={core.model} status={core.status} radius={layout.coreRadius} busy={core.status !== "READY" || model.links.length > 0} center={layout.center} onOpen={readOnly ? undefined : () => setSelected((s) => (s === CORE_PANEL ? null : CORE_PANEL))} ping={ping} />
          {nodes.map((n) => {
            const p = layout.nodes[n.id];
            if (!p) return null;
            const obstacles = Object.values(layout.nodes).filter((other) => other.id !== n.id).map((other) => paddedRect(nodeRect(other, compact), 4 * layout.scale));
            // Availability already has the dashed/gray treatment; only focus mode
            // should fade an arm. Applying both made exhausted arms disappear.
            return <Arm key={n.id} node={n} link={model.links.find((l) => l.worker === n.id)} live={jobs.filter((j) => j.worker === n.id && j.state === "running")} last={lastJobLabels(jobs, n.id, now)} taken={labelsTaken} placement={p} center={layout.center} coreRadius={layout.coreRadius} index={p.index} now={now} dim={isDim(n.id)} obstacles={obstacles} compact={compact} />;
          })}
          {nodes.map((n) => {
            const p = layout.nodes[n.id];
            if (!p) return null;
            const t = jobTentacles(jobs, n.id, now);
            return <JobTentacles key={n.id} worker={n.id} accent={n.provider.accent} jobs={t.shown} more={t.more} placement={p} center={layout.center} now={now} dim={isDim(n.id)} onOpen={readOnly ? undefined : onOpenJob} />;
          })}
          <CoreCaption model={core.model} status={core.status} radius={layout.coreRadius} center={layout.center} scale={layout.scale} subagents={subagents.filter((a) => !a.finished).length} />
          {nodes.map((n) => {
            const p = layout.nodes[n.id];
            return p ? <CompactNode key={n.id} node={n} interactive={!readOnly} placement={p} selected={n.id === selected} dim={n.dimmed || isDim(n.id)} now={now} onSelect={() => { if (!readOnly) setSelected(n.id === selected ? null : n.id); }} onHover={(on) => setHover((h) => (on ? n.id : h === n.id ? null : h))} /> : null;
          })}
          {!hasToday && effectiveMode === "role" && (
            <foreignObject x={layout.center.x - 150} y={layout.center.y + layout.coreRadius + 16} width="300" height="34">
              <div className="brain-empty-hint">Delegate a job to see the arms light up</div>
            </foreignObject>
          )}
          {hover && !readOnly && (() => {
            const n = model.nodes.find((x) => x.id === hover); const pl = layout.nodes[hover];
            if (!n || !pl) return null;
            const w = 230; const left = pl.x + 36 * pl.scale + w > layout.width ? pl.x - 36 * pl.scale - w : pl.x + 36 * pl.scale;
            return (
              <foreignObject x={left} y={pl.y - 46} width={w} height={110} className="brain-hover">
                <div className="brain-hover-card" style={{ borderLeftColor: n.provider.accent }}>
                  <strong>{n.label}</strong><span>{n.model}</span>
                  <span>{n.active ? "Cortex engine" : n.statusLabel}{n.quota.leftPct === null ? "" : ` · ${Math.round(n.quota.leftPct)}% left`}</span>
                  {n.current ? <em>Running: {String(n.current.task || "").replace(/\s+/g, " ").slice(0, 90)}</em> : n.reason ? <em>{n.reason}</em> : <em>Click for details and actions</em>}
                </div>
              </foreignObject>
            );
          })()}
          </g>
        </svg>
        {!readOnly && (
          <div className="brain-zoom" role="group" aria-label="Zoom">
            <button type="button" aria-label="Zoom in" title="Zoom in (or scroll)" onClick={() => zoomAt(1.25, layout.width / 2, layout.height / 2)}>+</button>
            <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt(1 / 1.25, layout.width / 2, layout.height / 2)}>−</button>
            <button type="button" aria-label="Reset view" title="Reset (or double-click the background)" disabled={view.k === 1 && !view.x && !view.y} onClick={() => setView({ k: 1, x: 0, y: 0 })}>⟲</button>
          </div>
        )}

      </div>
      {!readOnly && selected && (
        <BrainPanel target={selected === CORE_PANEL ? { kind: "core" } : { kind: "worker", id: selected }} nodes={model.nodes} core={core} links={model.links} now={now}
          onClose={() => setSelected(null)} onStartJob={onStartJob} onTerminal={onTerminal} onOpenJob={onOpenJob} onOpenCortex={onOpenCortex} />
      )}
    </section>
  );
}

/** A stylised two-hemisphere outline drawn behind the core on the wall. */
export function BrainSilhouette({ center, coreRadius }: { center: Point; coreRadius: number }) {
  const w = coreRadius * 1.85; const h = coreRadius * 1.45;
  const { x, y } = center;
  const lobe = (side: 1 | -1) => {
    const ox = x + side * 4;
    return `M${ox},${y - h} C${ox + side * w * 0.9},${y - h * 1.05} ${ox + side * w * 1.15},${y - h * 0.2} ${ox + side * w},${y + h * 0.35}`
      + ` C${ox + side * w * 0.85},${y + h * 0.95} ${ox + side * w * 0.3},${y + h} ${ox},${y + h * 0.82}`;
  };
  const gyri = [-0.55, -0.1, 0.35].flatMap((t) => [1, -1].map((side) => {
    const sy = y + h * t;
    return `M${x + side * w * 0.18},${sy} q${side * w * 0.25},${-h * 0.18} ${side * w * 0.5},0 t${side * w * 0.38},${h * 0.05}`;
  }));
  return (
    <g className="brain-silhouette" aria-hidden="true">
      <path d={lobe(1)} />
      <path d={lobe(-1)} />
      {gyri.map((d, i) => <path key={i} className="brain-gyrus" d={d} />)}
    </g>
  );
}

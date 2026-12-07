/**
 * @file shared.tsx
 * @description Helpers shared by overlay panels: safe snapshot reading, row normalisation, time formatting, and the Frame wrapper that renders No data / stale states.
 */
import type { ReactNode } from "react";
import type { AntigravityData, ClaudeLogsData, Row, Snapshot } from "./types";

export const ACTIVE_MS = 10 * 60_000;
/** Window for idle cards and the Skills panel. */
export const IDLE_MS = 2 * 3600_000;

const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);

/** Epoch ms from a finite number or ISO string; 0 otherwise (collectors differ: claude-logs numeric, antigravity ISO/null). */
export function toMs(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }
  return 0;
}

/** True when the snapshot is usable (present and not no-data). */
export const hasData = (s?: Snapshot): s is Snapshot => !!s && s.health !== "no-data";

/** Never throws, whatever the collector sent. */
export function rowsFrom(snaps: Record<string, Snapshot>): Row[] {
  const rows: Row[] = [];
  const logs = snaps["claude-logs"];
  if (hasData(logs)) {
    const list = (logs.data as ClaudeLogsData | null)?.sessions;
    for (const s of Array.isArray(list) ? list : []) {
      if (!s) continue;
      rows.push({
        id: `c:${str(s.id)}`, source: "claude-logs", project: str(s.project, "unknown"),
        label: str(s.model, "unknown model"), lastActivity: toMs(s.lastActivity),
        subagents: num(s.subagents), skills: Array.isArray(s.skills) ? s.skills.filter((k) => typeof k === "string") : [],
      });
    }
  }
  const ag = snaps["antigravity"];
  if (hasData(ag)) {
    const list = (ag.data as AntigravityData | null)?.sessions;
    for (const s of Array.isArray(list) ? list : []) {
      if (!s) continue;
      rows.push({
        id: `a:${str(s.id)}`, source: "antigravity", project: str(s.project, "unknown"),
        label: str(s.agent, "antigravity"), lastActivity: toMs(s.lastActivity), subagents: 0, skills: [],
      });
    }
  }
  return rows;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const SOURCE_LABEL: Record<string, string> = { "claude-logs": "Claude", antigravity: "Antigravity" };

/** Panel/cell wrapper: greys out with "No data" when every source is missing or no-data; badges "stale" when any is degraded. */
export function Frame(props: {
  name: string; snaps: (Snapshot | undefined)[]; role?: "region" | "group"; className?: string; children: ReactNode;
}) {
  const none = props.snaps.every((s) => !hasData(s));
  const stale = props.snaps.some((s) => s?.health === "degraded");
  return (
    <section role={props.role ?? "region"} aria-label={props.name} className={`ov-frame ${props.className ?? ""} ${none ? "is-empty" : ""}`}>
      <h2 className="ov-h">
        {props.name}
        {stale && !none && <span className="ov-badge ov-stale">stale</span>}
      </h2>
      {none ? <p className="ov-none">No data</p> : props.children}
    </section>
  );
}

/** Claude log folder keys look like "E--SampleProject" or "C--Users-x-AppData-Local-Temp-claude-..."; show the last segment, scratch dirs as "temp". */
export function projectName(key: string): string {
  if (key.includes("AppData-Local-Temp")) return "temp";
  const parts = key.split(/[\\/]|-{2,}/).filter(Boolean);
  const last = parts[parts.length - 1] ?? key;
  return last || key;
}

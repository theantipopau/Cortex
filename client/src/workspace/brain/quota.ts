import type { Snapshot, UsageWindow } from "../../overlay/types";
import { pickClaude, pickFreebuff } from "../../overlay/panels/UsageBar";

const windowsOf = (snap?: Snapshot): UsageWindow[] => {
  const data = snap?.data as { windows?: UsageWindow[] } | undefined;
  return Array.isArray(data?.windows) ? data.windows : [];
};

const pctOf = (w: UsageWindow): number | null => {
  if (typeof w.percentUsed === "number" && Number.isFinite(w.percentUsed)) return Math.min(100, Math.max(0, w.percentUsed));
  if (typeof w.used === "number" && typeof w.limit === "number" && w.limit > 0) return Math.min(100, Math.max(0, (w.used / w.limit) * 100));
  return null;
};

/** Highest used percentage across a source's windows. */
const highest = (snap?: Snapshot): number | undefined => {
  const values = windowsOf(snap).map(pctOf).filter((n): n is number => n !== null);
  return values.length ? Math.max(...values) : undefined;
};

/** Claude shows the weekly window when present; the session window is a weaker signal. */
const claudePct = (snap?: Snapshot): number | undefined => {
  const weekly = windowsOf(snap).find((w) => /week/i.test(w.label));
  const value = weekly ? pctOf(weekly) : null;
  return value ?? highest(snap);
};

/** Worker id -> most constrained quota percentage for the Brain map. Missing sources stay absent. */
export function brainQuota(snaps: Record<string, Snapshot>): Record<string, number> {
  const out: Record<string, number> = {};
  const claude = claudePct(pickClaude(snaps));
  if (claude !== undefined) { out["claude-sonnet"] = claude; out["claude-haiku"] = claude; }
  const codex = highest(snaps["codex-usage"]);
  if (codex !== undefined) out.codex = codex;
  const antigravity = highest(snaps["antigravity-usage"]);
  if (antigravity !== undefined) out.antigravity = antigravity;
  const groq = highest(snaps["groq-usage"]);
  if (groq !== undefined) out.groq = groq;
  const copilot = highest(snaps["copilot-usage"]);
  if (copilot !== undefined) out.copilot = copilot;
  const freebuff = highest(pickFreebuff(snaps));
  if (freebuff !== undefined) out.freebuff = freebuff;
  return out;
}

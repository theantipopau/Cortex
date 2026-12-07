/** Shared severity thresholds for every usage surface (top strip, overlay, Usage tab). */
export type UsageLevel = "ok" | "warn" | "crit";

export const usageLevel = (pct: number): UsageLevel => (pct >= 85 ? "crit" : pct >= 60 ? "warn" : "ok");

/** A reading whose reset time has passed is no longer current; do not paint it as live. */
export function usageExpired(resetsAt: unknown, now = Date.now()): boolean {
  if (typeof resetsAt !== "string" || !resetsAt) return false;
  const t = Date.parse(resetsAt);
  return Number.isFinite(t) && t <= now;
}

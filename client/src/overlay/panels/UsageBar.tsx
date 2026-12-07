import { Frame, ago, hasData, toMs } from "../shared";
import { usageLevel } from "../usage-level";
import type { AntigravityData, ClaudeUsageData, Snapshot, UsageWindow } from "../types";

export const clampPct = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);

function resetText(iso: unknown, now: number): string {
  const t = typeof iso === "string" ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return "resets —";
  const mins = Math.max(0, Math.round((t - now) / 60_000));
  const left = mins >= 1440 ? `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h` : mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
  const at = new Date(t).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return `resets ${at} (in ${left})`;
}

function Meter({ w, now, capturedAt }: { w: UsageWindow; now: number; capturedAt: number }) {
  const known = typeof w.percentUsed === "number";
  const pct = Math.round(clampPct(w.percentUsed));
  const level = usageLevel(pct);
  const label = typeof w.label === "string" ? w.label : "Usage";
  const unit = typeof w.unit === "string" ? w.unit.trim() : "";
  const amount = typeof w.used === "number" && typeof w.limit === "number" ? `${w.used}/${w.limit}${unit ? ` ${unit}` : ""}` : null;
  const when = w.resetsAt ? resetText(w.resetsAt, now) : typeof w.resetText === "string" && w.resetText ? w.resetText : capturedAt ? `as of ${ago(Math.max(0, now - capturedAt))}` : resetText(null, now);
  return (
    <div className="ov-meter">
      <div className="ov-meter-label">{label}</div>
      <div className={`ov-big ov-num lvl-${level}`}>{known ? `${pct}%` : "\u2014"}</div>
      <div className="ov-track" role="meter" aria-label={label} aria-valuenow={known ? pct : undefined} aria-valuemin={0} aria-valuemax={100} aria-valuetext={known ? `${pct} percent used` : "unknown"}>
        <div className={`ov-fill lvl-${level}`} style={{ width: `${pct}%` }} />
      </div>
      {amount && <div className="ov-sub ov-num">{amount}</div>}
      <div className="ov-sub ov-num">{when}</div>
      {typeof w.note === "string" && w.note && <div className="ov-sub">{w.note}</div>}
    </div>
  );
}

function Source({ name, snap, now, className, extra, empty }: { name: string; snap?: Snapshot; now: number; className?: string; extra?: Snapshot; empty?: string }) {
  const d = hasData(snap) ? (snap.data as Partial<ClaudeUsageData> | null) : null;
  const windows = Array.isArray(d?.windows) ? d.windows.filter(Boolean) : [];
  const capturedAt = toMs(d?.capturedAt);
  return (
    <Frame name={name} role="group" snaps={[snap, extra]} className={className ?? "ov-cell"}>
      {windows.length === 0 && <p className="ov-none">{empty ?? (typeof (snap?.data as { reason?: unknown } | null | undefined)?.reason === "string" ? String((snap?.data as { reason: string }).reason) : "No usage data")}</p>}
      <div className="ov-meters">{windows.map((w, i) => <Meter key={i} w={w} now={now} capturedAt={capturedAt} />)}</div>
      {hasData(extra) && typeof (extra.data as AntigravityData | null)?.conversationsToday === "number" && (
        <div className="ov-sub"><span className="ov-num">{(extra.data as AntigravityData).conversationsToday}</span> conversations today</div>
      )}
    </Frame>
  );
}

/** Prefer windows scraped from the Claude pane; fall back to the claude-usage collector. */
export function pickClaude(snaps: Record<string, Snapshot>): Snapshot | undefined {
  const has = (s?: Snapshot) => hasData(s) && Array.isArray((s.data as Partial<ClaudeUsageData> | null)?.windows) && (s.data as ClaudeUsageData).windows.length > 0;
  const pane = snaps["claude-pane-usage"];
  if (has(pane)) return pane;
  // Keep a probe's no-data reason when there is no older collector reading.
  const reason = (pane?.data as { reason?: unknown } | null | undefined)?.reason;
  if (pane?.health === "no-data" && typeof reason === "string" && reason) return pane;
  return snaps["claude-usage"] ?? pane;
}

/** Prefer the daily freebucks balance; fall back to footer session hours. */
export function pickFreebuff(snaps: Record<string, Snapshot>): Snapshot | undefined {
  const withWindows = (s?: Snapshot) => hasData(s) && Array.isArray((s.data as Partial<ClaudeUsageData> | null)?.windows) && ((s.data as ClaudeUsageData).windows?.length ?? 0) > 0;
  return withWindows(snaps["freebuff-balance"]) ? snaps["freebuff-balance"] : snaps["freebuff-usage"];
}

export function UsageBar({ snapshots, now }: { snapshots: Record<string, Snapshot>; now: number }) {
  return (
    <section aria-label="Usage meters" className="ov-top">
      <Source name="Claude" snap={pickClaude(snapshots)} now={now} className="ov-cell ov-claude" />
      <Source name="Antigravity" snap={snapshots["antigravity-usage"]} extra={snapshots["antigravity"]} now={now} />
      <Source name="Groq" snap={snapshots["groq-usage"]} now={now} empty="Run a job for rate-limit headers" />
      <Source name="Copilot" snap={snapshots["copilot-usage"]} now={now} empty="No monthly balance source" />
      <Source name="Freebuff" snap={pickFreebuff(snapshots)} now={now} empty="No reading yet" />
    </section>
  );
}

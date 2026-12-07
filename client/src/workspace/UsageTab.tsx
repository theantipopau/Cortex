import type { Snapshot, UsageWindow } from "../overlay/types";
import { clampPct, pickClaude, pickFreebuff } from "../overlay/panels/UsageBar";
import { ago } from "../overlay/shared";
import { usageExpired, usageLevel } from "../overlay/usage-level";
import type { Job } from "./api";

const WEEK_MS = 7 * 24 * 3600 * 1000;
const SHARE_COLOURS = ["#5EEAD4", "#5AA9FF", "#B07CFF", "#F5B942", "#3DDC84", "#FF6E85", "#C9D6D4"];

/** Jobs per worker in the last 7 days, busiest first: shows when one worker carries the load (29 Nov). */
export function routingShare(jobs: Pick<Job, "worker" | "startedAt">[], now: number): { worker: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const j of jobs) if (Number.isFinite(j.startedAt) && now - j.startedAt <= WEEK_MS) counts.set(j.worker, (counts.get(j.worker) ?? 0) + 1);
  return [...counts].map(([worker, n]) => ({ worker, n })).sort((a, b) => b.n - a.n || a.worker.localeCompare(b.worker));
}

function Routing({ jobs, now }: { jobs: Pick<Job, "worker" | "startedAt">[]; now: number }) {
  const share = routingShare(jobs, now);
  const total = share.reduce((a, s) => a + s.n, 0);
  return (
    <section className="ws-usage-group" aria-label="Routing, last 7 days">
      <h3 className="ws-usage-h">Routing · last 7 days</h3>
      {total === 0 ? <p className="ov-none">No jobs in the last 7 days</p> : (
        <>
          <div className="ws-share-bar" role="img" aria-label={share.map((s) => `${s.worker} ${s.n}`).join(", ")}>
            {share.map((s, i) => <span key={s.worker} style={{ flexGrow: s.n, background: SHARE_COLOURS[i % SHARE_COLOURS.length] }} />)}
          </div>
          <ul className="ws-share-legend">
            {share.map((s, i) => (
              <li key={s.worker}><i style={{ background: SHARE_COLOURS[i % SHARE_COLOURS.length] }} />{s.worker}<b>{s.n}</b><small>{Math.round((s.n / total) * 100)}%</small></li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** used percent from percentUsed, else from used/limit (Freebuff reports used/limit this way too) */
const pctOf = (w: UsageWindow): number | null => {
  if (typeof w.percentUsed === "number" && Number.isFinite(w.percentUsed)) return clampPct(w.percentUsed);
  if (typeof w.used === "number" && typeof w.limit === "number" && w.limit > 0) return clampPct((w.used / w.limit) * 100);
  return null;
};

const resetsIn = (iso: unknown, now: number): string => {
  const t = typeof iso === "string" ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.round((t - now) / 60_000));
  if (mins >= 1440) return `resets in ${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  if (mins >= 60) return `resets in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `resets in ${mins}m`;
};

function Rows({ name, snap, now, empty }: { name: string; snap?: Snapshot; now: number; empty?: string }) {
  const d = snap?.data as { windows?: UsageWindow[]; capturedAt?: string } | undefined;
  const windows = Array.isArray(d?.windows) ? d.windows : [];
  const reason = typeof (d as { reason?: unknown } | undefined)?.reason === "string" ? String((d as { reason: string }).reason) : "";
  return (
    <section className="ws-usage-group" aria-label={`${name} usage`}>
      <h3 className="ws-usage-h">{name}</h3>
      {windows.length === 0 && <p className="ov-none">{empty ?? (reason || "No usage data yet")}</p>}
      {windows.map((w, i) => {
        const expired = usageExpired(w.resetsAt, now);
        const pct = expired ? null : pctOf(w);
        const level = pct === null ? "unknown" : usageLevel(pct);
        const unit = typeof w.unit === "string" ? w.unit.trim() : "";
        const amount = typeof w.used === "number" && typeof w.limit === "number" ? `${w.used}/${w.limit}${unit ? ` ${unit}` : ""}` : "";
        const capturedAt = typeof d?.capturedAt === "string" ? Date.parse(d.capturedAt) : NaN;
        const asOf = !w.resetsAt && Number.isFinite(capturedAt) ? `as of ${ago(Math.max(0, now - capturedAt))}` : "";
        const reset = expired ? "reset" : resetsIn(w.resetsAt, now) || (typeof w.resetText === "string" ? w.resetText : "");
        const detail = [amount, typeof w.model === "string" ? w.model : "", reset, asOf].filter(Boolean).join(" · ");
        return (
          <div key={i} className="ws-usage-row">
            <div className="ws-usage-top">
              <span className="truncate" title={w.label}>{w.label}</span>
              <span className={`ws-usage-pct ${level}`}>{pct === null ? "—" : `${Math.round(pct)}%`}</span>
            </div>
            <div className="ws-usage-bar" role="meter" aria-label={w.label} aria-valuenow={pct === null ? undefined : Math.round(pct)} aria-valuemin={0} aria-valuemax={100}
              aria-valuetext={pct === null ? (expired ? "reset; waiting for refresh" : "unknown") : `${Math.round(pct)} percent used`}>
              <div className={`ws-usage-fill ${level}`} style={{ width: `${pct ?? 0}%` }} />
            </div>
            {detail && <div className="ws-usage-det">{detail}</div>}
            {typeof w.note === "string" && w.note && <div className="ws-usage-det">{w.note}</div>}
          </div>
        );
      })}
    </section>
  );
}

/** Claude week/session, Antigravity and Freebuff headroom, from the same snapshots the status strip uses. */
export function UsageTab({ snaps, now, jobs }: { snaps: Record<string, Snapshot>; now: number; jobs?: Pick<Job, "worker" | "startedAt">[] }) {
  return (
    <div className="ws-usage-tab">
      {jobs && <Routing jobs={jobs} now={now} />}
      <Rows name="Claude" snap={pickClaude(snaps)} now={now} />
      <Rows name="Codex" snap={snaps["codex-usage"]} now={now} />
      <Rows name="Antigravity" snap={snaps["antigravity-usage"]} now={now} />
      <Rows name="Groq" snap={snaps["groq-usage"]} now={now} empty="Run a Groq job to load rate-limit headers" />
      <Rows name="Copilot" snap={snaps["copilot-usage"]} now={now} empty="no monthly balance from Copilot; per-job credits show in Jobs" />
      <Rows name="Freebuff" snap={pickFreebuff(snaps)} now={now} empty="No reading yet — Freebuff balance loads automatically." />
    </div>
  );
}

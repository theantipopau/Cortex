import { ago, hasData } from "../overlay/shared";
import { pickClaude, pickFreebuff } from "../overlay/panels/UsageBar";
import { usageExpired, usageLevel, type UsageLevel } from "../overlay/usage-level";
import type { ClaudeUsageData, Snapshot, UsageWindow } from "../overlay/types";
import type { Project } from "./api";
import { getProviderCatalog } from "./dashboard/model";

const wins = (s?: Snapshot): UsageWindow[] => (hasData(s) && Array.isArray((s.data as Partial<ClaudeUsageData> | null)?.windows) ? (s.data as ClaudeUsageData).windows.filter(Boolean) : []);
const find = (ws: UsageWindow[], re: RegExp) => ws.find((w) => typeof w.label === "string" && re.test(w.label));

export interface Gauge {
  id: string;
  label: string;
  pct: number | null;
  level?: UsageLevel;
  text: string;
  reset: string;
  hint: string;
  emptyHint: string;
}

const AUTO = "Loads automatically from the last project";
export const levelOf = usageLevel;

/** "4h 10m" within a day, weekday + time beyond; "" when unknown or past. */
export function resetIn(iso: string | null | undefined, now: number): string {
  const t = typeof iso === "string" ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.round((t - now) / 60_000));
  if (mins >= 1440) return new Date(t).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

export function usageGauges(snaps: Record<string, Snapshot>, now = Date.now()): Gauge[] {
  const c = wins(pickClaude(snaps));
  const mk = (id: string, label: string, w: UsageWindow | undefined, hint: string, text?: string, emptyHint = "no data"): Gauge => {
    const expired = usageExpired(w?.resetsAt, now);
    const known = typeof w?.percentUsed === "number" && !expired;
    const pct = known ? Math.min(100, Math.max(0, w!.percentUsed as number)) : null;
    return {
      id, label, pct,
      level: pct === null ? undefined : usageLevel(pct),
      text: known ? text ?? `${Math.round(pct!)}%` : "",
      reset: known ? resetIn(w?.resetsAt, now) : "",
      hint: expired ? "last reading has expired; waiting for refresh" : hint,
      emptyHint: expired ? "expired" : emptyHint,
    };
  };
  const cx = wins(snaps["codex-usage"]);
  // show whichever Codex window is closest to its cap (5-hour, weekly or monthly)
  const cxw = cx.reduce<UsageWindow | undefined>((best, w) => (typeof w.percentUsed === "number" && (!best || w.percentUsed > (best.percentUsed ?? -1)) ? w : best), undefined);
  const fbSnap = pickFreebuff(snaps);
  const f = find(wins(fbSnap), /./);
  const fbData = fbSnap?.data as { capturedAt?: string } | undefined;
  const fbAt = typeof fbData?.capturedAt === "string" ? Date.parse(fbData.capturedAt) : NaN;
  const fbAge = Number.isFinite(fbAt) ? `as of ${ago(Math.max(0, now - fbAt))}` : "";
  const fbPct = f && typeof f.used === "number" && typeof f.limit === "number" && f.limit > 0 ? (f.used / f.limit) * 100 : f?.percentUsed;
  const fbUnit = (f?.unit ?? "h").trim();
  const left = f && typeof f.used === "number" && typeof f.limit === "number" ? `${Math.max(0, f.limit - f.used)}${fbUnit === "h" ? "h" : ` ${fbUnit}`} left` : undefined;
  const fw = f && typeof fbPct === "number" ? { ...f, percentUsed: fbPct } : undefined;
  const groq = wins(snaps["groq-usage"]).reduce<UsageWindow | undefined>((best, w) =>
    (typeof w.percentUsed === "number" && (!best || w.percentUsed > (best.percentUsed ?? -1)) ? w : best), undefined);
  const groqLeft = groq && typeof groq.limit === "number" && typeof groq.used === "number"
    ? `${groq.unit === "tok" ? `${Math.max(0, Math.round(groq.limit - groq.used))} tokens` : `${Math.max(0, Math.round(groq.limit - groq.used))} requests`} left`
    : undefined;
  const zai = wins(snaps["zai-usage"]).reduce<UsageWindow | undefined>((best, w) =>
    (typeof w.percentUsed === "number" && (!best || w.percentUsed > (best.percentUsed ?? -1)) ? w : best), undefined);
  const alibaba = wins(snaps["alibaba-usage"]).reduce<UsageWindow | undefined>((best, w) =>
    (typeof w.percentUsed === "number" && (!best || w.percentUsed > (best.percentUsed ?? -1)) ? w : best), undefined);
  const copilot = wins(snaps["copilot-usage"])[0];
  const fb = mk("freebuff", "Freebuff", fw, "No reading yet — Freebuff balance loads automatically", typeof fbPct === "number" ? `${Math.round(fbPct)}% used` : undefined, "loading");
  if (fb.pct !== null && left) fb.reset = `${left}${fbAge ? ` · ${fbAge}` : ""}`;
  return [
    mk("claude-5h", "Claude 5h", find(c, /session|5-hour/i), AUTO, undefined, "no reading"),
    mk("claude-week", "Claude week", find(c, /week/i), AUTO, undefined, "no reading"),
    mk("gemini", "Gemini", find(wins(snaps["antigravity-usage"]), /gemini/i), AUTO, undefined, "no reading"),
    mk("codex", "Codex", cxw, "Run Codex once to load usage", undefined, "run once"),
    mk("groq", "Groq", groq, "Run a Groq job to load rate-limit headers", groqLeft, "run a job"),
    mk("zai", "Z.AI", zai, "Run a Z.AI job to load rate-limit headers; Z.AI publishes no limits", undefined, "no limits"),
    mk("alibaba", "Alibaba", alibaba, "Run an Alibaba job to load rate-limit headers; Model Studio publishes no limits", undefined, "no limits"),
    ...getProviderCatalog().filter((c) => !["groq", "zai", "alibaba"].includes(c.id) && snaps[`${c.id}-usage`]).map((c) =>
      mk(c.id, c.label, wins(snaps[`${c.id}-usage`]).reduce<UsageWindow | undefined>((best, w) =>
        (typeof w.percentUsed === "number" && (!best || w.percentUsed > (best.percentUsed ?? -1)) ? w : best), undefined),
      `Run a ${c.label} job to load rate-limit headers`, undefined, "no limits")),
    mk("copilot", "Copilot", copilot, "no usage source; Copilot CLI exposes no monthly balance (per-job credits are in Jobs)", undefined, "no source"),
    fb,
  ];
}

const R = 15, C = 2 * Math.PI * R;

function Ring({ g }: { g: Gauge }) {
  const known = g.pct !== null;
  const lvl = known ? (g.level ?? usageLevel(g.pct!)) : "none";
  const valueText = known ? (g.text.endsWith("%") ? `${g.text} used` : g.text) : "no data";
  const title = known ? `${g.label}: ${valueText}${g.reset ? ` · ${g.reset}` : ""}` : `${g.label}: no data. ${g.hint}`;
  return (
    <div className={`ws-gauge lvl-${lvl}`} role="meter" aria-label={`${g.label} usage`} aria-valuemin={0} aria-valuemax={100}
      {...(known ? { "aria-valuenow": Math.round(g.pct!) } : {})} aria-valuetext={valueText} title={title}>
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle className="ws-ring-bg" cx="18" cy="18" r={R} />
        {known && <circle className="ws-ring-fg" cx="18" cy="18" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - g.pct! / 100)} transform="rotate(-90 18 18)" />}
        <text x="18" y="18" textAnchor="middle" dominantBaseline="central">{known ? Math.round(g.pct!) : "–"}</text>
      </svg>
      <span className="ws-gauge-label">{g.label}</span>
      {known && g.text !== `${Math.round(g.pct!)}%` && <span className="ws-gauge-reset">{g.text}</span>}
      {known && g.reset && <span className="ws-gauge-reset">{g.reset}</span>}
      {!known && <span className="ws-gauge-hint" title={g.hint}>{g.emptyHint}</span>}
    </div>
  );
}

export function ProjectBar({ projects, activeId, onLoad, onAdd, snapshots, now = Date.now() }: {
  projects: Project[]; activeId?: string | null; onLoad: (id: string) => void; onAdd: () => void; snapshots: Record<string, Snapshot>; now?: number;
}) {
  const gauges = usageGauges(snapshots, now);
  return (
    <header className="ws-bar">
      <nav className="ws-chips" aria-label="Projects">
        {projects.length === 0 && <span className="ov-none">No projects yet</span>}
        {projects.map((p) => (
          <button key={p.id} type="button" className={`ws-proj${p.id === activeId ? " is-active" : ""}`}
            aria-current={p.id === activeId ? "true" : undefined} onClick={() => onLoad(p.id)} title={p.path}>
            <span className="truncate">{p.name}</span>
          </button>
        ))}
        <button type="button" className="ws-btn" onClick={onAdd}>Add project</button>
      </nav>
      <div className="ws-usage" role="group" aria-label="Usage summary" title="Auto-refreshes from the CLIs · API worker gauges load after their first job · Copilot has no monthly balance source">{gauges.map((g) => <Ring key={g.id} g={g} />)}</div>
    </header>
  );
}

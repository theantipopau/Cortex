import { useMemo, useState } from "react";
import { Activity, ArrowDown, ArrowUp, Cpu, Gauge, HardDrive, MemoryStick, Table2 } from "lucide-react";
import type { Job, TelemetrySnapshot, WorkerInfo } from "../api";
import type { Snapshot } from "../../overlay/types";
import { quotaFor } from "./model";
import { ProviderBadge } from "./icons";
import { Sparkline } from "./runtime";
import { jobModel } from "./worker-model";

type FlowRange = "24h" | "7d";
type TableRange = FlowRange | "all";
const DAY = 24 * 60 * 60 * 1000;
const RANGE_MS: Record<FlowRange, number> = { "24h": DAY, "7d": 7 * DAY };
const FINAL = new Set(["done", "no_output", "no_changes", "error", "timeout", "cancelled"]);

const duration = (ms: number | null): string => {
  if (ms === null) return "Unavailable";
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
const tokens = (n: number | null): string => (n === null ? "Unavailable" : n.toLocaleString());
const percent = (n: number | null): string => (n === null ? "Unavailable" : `${Math.round(n)}%`);
const median = (list: number[]): number | null => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

function inRange(job: Job, range: TableRange, now: number): boolean {
  if (range === "all") return true;
  return job.startedAt >= now - RANGE_MS[range] && job.startedAt <= now;
}

export interface FlowRow {
  id: string;
  label: string;
  jobs: Job[];
  done: number;
  noOutput: number;
  noChanges: number;
  errors: number;
  meanDuration: number | null;
  medianDuration: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  aiu: number | null;
  quotaLeftPct: number | null;
  quotaReason: string;
  quotaAt: number | null;
}

export function flowRows({ jobs, workers, snaps, now, range }: {
  jobs: Job[]; workers: WorkerInfo[]; snaps: Record<string, Snapshot>; now: number; range: FlowRange;
}): FlowRow[] {
  const start = now - RANGE_MS[range];
  const ids = [...new Set([...workers.map((w) => w.id), ...jobs.map((j) => j.worker)])];
  return ids.map((id) => {
    const mine = jobs.filter((j) => j.worker === id && j.startedAt >= start && j.startedAt <= now);
    const finished = mine.filter((j) => FINAL.has(j.state));
    const durations = finished.filter((j) => typeof j.endedAt === "number").map((j) => Math.max(0, (j.endedAt ?? j.startedAt) - j.startedAt));
    const tokenJobs = mine.filter((j) => typeof j.usage?.inputTokens === "number" || typeof j.usage?.outputTokens === "number");
    const aiuJobs = mine.filter((j) => typeof j.usage?.totalNanoAiu === "number");
    const q = quotaFor(id, snaps, now);
    const snap = snaps[`${id}-usage`] ?? (id === "freebuff" ? snaps["freebuff-usage"] : undefined);
    return {
      id,
      label: workers.find((w) => w.id === id)?.label ?? id,
      jobs: mine,
      done: mine.filter((j) => j.state === "done").length,
      noOutput: mine.filter((j) => j.state === "no_output").length,
      noChanges: mine.filter((j) => j.state === "no_changes").length,
      errors: mine.filter((j) => j.state === "error" || j.state === "timeout").length,
      meanDuration: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
      medianDuration: median(durations),
      inputTokens: tokenJobs.length ? tokenJobs.reduce((n, j) => n + (j.usage?.inputTokens ?? 0), 0) : null,
      outputTokens: tokenJobs.length ? tokenJobs.reduce((n, j) => n + (j.usage?.outputTokens ?? 0), 0) : null,
      aiu: aiuJobs.length ? aiuJobs.reduce((n, j) => n + (j.usage?.totalNanoAiu ?? 0), 0) / 1e9 : null,
      quotaLeftPct: q.leftPct,
      quotaReason: q.authFailed ? q.emptyReason : q.emptyReason || (q.source ? `Last recorded from ${q.source}` : "No quota snapshot recorded"),
      quotaAt: snap && Number.isFinite(snap.at) ? snap.at : null,
    };
  }).sort((a, b) => b.jobs.length - a.jobs.length || a.label.localeCompare(b.label));
}

function FlowTimeline({ row, now, range }: { row: FlowRow; now: number; range: FlowRange }) {
  const start = now - RANGE_MS[range];
  const span = Math.max(1, now - start);
  if (!row.jobs.length) return <span className="dash-flow-nojobs">No jobs in this window</span>;
  return (
    <div className="dash-flow-track" aria-label={`${row.label} job timeline, last ${range}`}>
      {row.jobs.map((j) => {
        const left = Math.max(0, ((j.startedAt - start) / span) * 100);
        const width = Math.max(1.2, (((j.endedAt ?? now) - j.startedAt) / span) * 100);
        return <i key={j.id} className={`dash-flow-seg ${j.state}`} style={{ left: `${left}%`, width: `${Math.min(100 - left, width)}%` }} title={`${j.state} · ${new Date(j.startedAt).toLocaleString()}${j.model ? ` · ${j.model}` : ""}`} />;
      })}
    </div>
  );
}

export function ResourceFlow({ telemetry, jobs, workers, snaps, now, onOpenWorker }: {
  telemetry: TelemetrySnapshot | null; jobs: Job[]; workers: WorkerInfo[]; snaps: Record<string, Snapshot>; now: number;
  onOpenWorker: (id: string) => void;
}) {
  const [range, setRange] = useState<FlowRange>("24h");
  const allRows = useMemo(() => flowRows({ jobs, workers, snaps, now, range }), [jobs, workers, snaps, now, range]);
  // Workers with no job in the window collapse into one line, so busy lanes stay in view.
  const rows = allRows.filter((r) => r.jobs.length > 0);
  const idle = allRows.filter((r) => r.jobs.length === 0);
  const history = telemetry?.history;
  const last = (values: (number | null)[]) => [...values].reverse().find((v) => typeof v === "number") ?? null;
  const liveRows = history ? [
    { label: "CPU", icon: Cpu, value: last(history.cpu), values: history.cpu },
    { label: "RAM", icon: MemoryStick, value: last(history.ram), values: history.ram },
    { label: "GPU", icon: Gauge, value: last(history.gpu), values: history.gpu },
    { label: "VRAM", icon: Gauge, value: last(history.vram), values: history.vram },
    { label: "Disk free", icon: HardDrive, value: last(history.diskFreePct), values: history.diskFreePct },
  ] : [];
  return (
    <section className="dash-panel dash-flow" aria-label="Resource flow">
      <header className="dash-panel-head">
        <div><span className="dash-eyebrow">Recorded journal + live telemetry</span><h2>Resource Flow</h2></div>
        <div className="dash-range" role="group" aria-label="Resource flow window">
          {(["24h", "7d"] as const).map((r) => <button type="button" key={r} className={`dash-range-btn${range === r ? " is-active" : ""}`} aria-pressed={range === r} onClick={() => setRange(r)}>Last {r}</button>)}
        </div>
      </header>
      <div className="dash-flow-lanes" aria-label="Worker flow">
        {allRows.length === 0 ? <div className="dash-empty"><Activity size={28} /><strong>No worker data yet</strong><span>Jobs from the journal appear here by worker.</span></div> : rows.map((row) => (
          <button type="button" key={row.id} className="dash-flow-lane" onClick={() => onOpenWorker(row.id)} title={`Open ${row.label} jobs. Missing metrics are unavailable, not zero.`} aria-label={`Open ${row.label} jobs: ${row.jobs.length} jobs, ${row.done} done, ${row.noOutput} no output, ${row.noChanges} no changes, ${row.errors} errors`}>
            <div className="dash-flow-lane-head"><ProviderBadge id={row.id} size={20} /><strong>{row.label}</strong><span className="dash-flow-lane-count">{row.jobs.length} jobs</span></div>
            <div className="dash-flow-stats">
              <span><b className="ok">{row.done}</b> done</span><span><b className="warn">{row.noOutput}</b> no output</span>
              <span><b className="warn">{row.noChanges}</b> no changes</span><span><b className="crit">{row.errors}</b> errors</span>
            </div>
            <FlowTimeline row={row} now={now} range={range} />
            <div className="dash-flow-foot">
              <span title="Average and median are over finished jobs with a recorded end time">avg <strong>{duration(row.meanDuration)}</strong> · med <strong>{duration(row.medianDuration)}</strong></span>
              <span title={row.inputTokens === null ? "No job.usage token counts were recorded in this window" : "Recorded input/output tokens"}>tok <strong>{row.inputTokens === null ? "Unavailable" : `${tokens(row.inputTokens)} in / ${tokens(row.outputTokens ?? 0)} out`}</strong></span>
              <span title={row.aiu === null ? "No recorded AIU (Copilot jobs only)" : "Recorded Copilot AI units"}>AIU <strong>{row.aiu === null ? "Unavailable" : row.aiu.toFixed(3)}</strong></span>
              <span title={row.quotaReason}>quota <strong>{row.quotaLeftPct === null ? "Unavailable" : `${Math.round(row.quotaLeftPct)}% left`}</strong>{row.quotaAt ? <small> · {new Date(row.quotaAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small> : null}</span>
            </div>
          </button>
        ))}
        {idle.length > 0 && (
          <div className="dash-flow-idle" aria-label={`Idle workers: ${idle.length}`}>
            <span className="dash-eyebrow">Idle ({idle.length})</span>
            {idle.map((r) => <button type="button" key={r.id} className="dash-flow-idle-chip" onClick={() => onOpenWorker(r.id)} title={`${r.label}: no jobs in this window. Quota ${r.quotaLeftPct === null ? "unavailable" : `${Math.round(r.quotaLeftPct)}% left`}`}><ProviderBadge id={r.id} size={14} />{r.label}</button>)}
          </div>
        )}
      </div>
      <div className="dash-flow-live" aria-label="Live resource charts">
        <header><span className="dash-eyebrow">Live, this session</span><span className="dash-muted">{history ? `${history.at.length} samples · 5s` : "waiting for samples"}</span></header>
        {liveRows.length ? <div className="dash-flow-live-grid">{liveRows.map(({ label, icon: Icon, value, values }) => (
          <div className="dash-flow-live-card" key={label}><div className="dash-flow-head"><Icon size={14} /><span>{label}</span><strong>{value === null ? "Unavailable" : `${Math.round(value)}%`}</strong></div><Sparkline values={values} label={label} compact /></div>
        ))}</div> : <p className="dash-muted">Live CPU, RAM, GPU, VRAM and disk samples appear after two five-second snapshots. Nothing is written to disk.</p>}
      </div>
      <p className="dash-muted dash-flow-note">Job counts, durations, tokens, AIU and quota readings come from the journal and the latest recorded snapshot. Missing data is shown as Unavailable, never zero. Quota history is not persisted, so only the latest recorded snapshot is shown.</p>
    </section>
  );
}

type SortKey = "worker" | "model" | "jobs" | "success" | "noOutput" | "noChanges" | "errors" | "retries" | "median" | "tokens" | "aiu" | "review";
interface ModelRow {
  id: string; worker: string; label: string; model: string; jobs: Job[];
  jobsCount: number; success: number | null; noOutput: number; noChanges: number; errors: number;
  retries: number | null; medianDuration: number | null; tokensTotal: number | null; aiu: number | null; reviewFailures: number | null;
  /** Freebuff only: freebucks spent, from balance readings around each job. */
  freebucks: number | null;
}
export function modelRows({ jobs, workers, now, range, worker = "all", model = "all" }: {
  jobs: Job[]; workers: WorkerInfo[]; now: number; range: TableRange; worker?: string; model?: string;
}): ModelRow[] {
  const groups = new Map<string, Job[]>();
  for (const j of jobs) {
    if (!inRange(j, range, now)) continue;
    if (worker !== "all" && j.worker !== worker) continue;
    const m = jobModel(j) || "Unavailable";
    if (model !== "all" && m !== model) continue;
    const key = `${j.worker}\u0000${m}`;
    const list = groups.get(key) ?? [];
    list.push(j); groups.set(key, list);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [id, m] = key.split("\u0000") as [string, string];
    const completed = list.filter((j) => FINAL.has(j.state));
    const durations = completed.filter((j) => typeof j.endedAt === "number").map((j) => Math.max(0, (j.endedAt ?? j.startedAt) - j.startedAt));
    const tokenJobs = list.filter((j) => typeof j.usage?.inputTokens === "number" || typeof j.usage?.outputTokens === "number");
    const aiuJobs = list.filter((j) => typeof j.usage?.totalNanoAiu === "number");
    const fbJobs = list.filter((j) => typeof j.usage?.freebucks === "number");
    const attemptKnown = list.some((j) => typeof j.attempt === "number");
    const reviewKnown = list.some((j) => j.shellReview !== undefined);
    return {
      id, worker: id, label: workers.find((w) => w.id === id)?.label ?? id, model: m, jobs: list, jobsCount: list.length,
      success: completed.length ? (completed.filter((j) => j.state === "done").length / completed.length) * 100 : null,
      noOutput: list.filter((j) => j.state === "no_output").length,
      noChanges: list.filter((j) => j.state === "no_changes").length,
      errors: list.filter((j) => j.state === "error" || j.state === "timeout").length,
      retries: attemptKnown ? list.filter((j) => (j.attempt ?? 1) > 1).length : null,
      medianDuration: median(durations),
      tokensTotal: tokenJobs.length ? tokenJobs.reduce((n, j) => n + (j.usage?.inputTokens ?? 0) + (j.usage?.outputTokens ?? 0), 0) : null,
      aiu: aiuJobs.length ? aiuJobs.reduce((n, j) => n + (j.usage?.totalNanoAiu ?? 0), 0) / 1e9 : null,
      freebucks: fbJobs.length ? Math.round(fbJobs.reduce((n, j) => n + (j.usage?.freebucks ?? 0), 0) * 100) / 100 : null,
      reviewFailures: reviewKnown ? list.reduce((n, j) => n + (j.shellReview?.unlisted?.length ? 1 : 0), 0) : null,
    };
  });
}

const valueOf = (r: ModelRow, key: SortKey): string | number | null => {
  switch (key) {
    case "worker": return r.label;
    case "model": return r.model;
    case "jobs": return r.jobsCount;
    case "success": return r.success;
    case "noOutput": return r.noOutput;
    case "noChanges": return r.noChanges;
    case "errors": return r.errors;
    case "retries": return r.retries;
    case "median": return r.medianDuration;
    case "tokens": return r.tokensTotal;
    case "aiu": return r.aiu;
    default: return r.reviewFailures;
  }
};

export function ModelComparison({ jobs, workers, now }: { jobs: Job[]; workers: WorkerInfo[]; now: number }) {
  const [range, setRange] = useState<TableRange>("24h");
  const [worker, setWorker] = useState("all");
  const [model, setModel] = useState("all");
  const [sort, setSort] = useState<SortKey>("jobs");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const models = useMemo(() => [...new Set(jobs.map((j) => jobModel(j) || "Unavailable"))].sort(), [jobs]);
  const rows = useMemo(() => modelRows({ jobs, workers, now, range, worker, model }), [jobs, workers, now, range, worker, model]);
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const av = valueOf(a, sort); const bv = valueOf(b, sort);
    const an = av === null || av === "Unavailable"; const bn = bv === null || bv === "Unavailable";
    if (an || bn) return an && bn ? a.label.localeCompare(b.label) : an ? 1 : -1;
    const c = typeof av === "string" ? av.localeCompare(String(bv)) : Number(av) - Number(bv);
    return dir === "asc" ? c : -c;
  }), [rows, sort, dir]);
  const head = (key: SortKey, label: string) => (
    <th key={key} aria-sort={sort === key ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="dash-model-sort" onClick={() => { if (sort === key) setDir((d) => (d === "asc" ? "desc" : "asc")); else { setSort(key); setDir(key === "worker" || key === "model" ? "asc" : "desc"); } }}>
        {label}{sort === key ? (dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />) : null}
      </button>
    </th>
  );
  return (
    <section className="dash-panel dash-models" aria-label="Model comparison">
      <header className="dash-panel-head"><div><span className="dash-eyebrow">Recorded journal</span><h2>Model Comparison</h2></div><Table2 size={17} /></header>
      <div className="dash-models-filters">
        <div className="dash-range" role="group" aria-label="Model comparison window">
          {(["24h", "7d", "all"] as const).map((r) => <button type="button" key={r} className={`dash-range-btn${range === r ? " is-active" : ""}`} aria-pressed={range === r} onClick={() => setRange(r)}>{r === "all" ? "All time" : `Last ${r}`}</button>)}
        </div>
        <label>Worker<select value={worker} onChange={(e) => setWorker(e.target.value)}><option value="all">All workers</option>{workers.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></label>
        <label>Model<select value={model} onChange={(e) => setModel(e.target.value)}><option value="all">All models</option>{models.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
      </div>
      {sorted.length === 0 ? <div className="dash-empty"><Table2 size={28} /><strong>No recorded jobs match these filters</strong><span>Choose a wider window or clear the worker/model filter.</span></div> : (
        <div className="dash-model-table-wrap">
          <table className="dash-model-table">
            <thead><tr>{head("worker", "Worker")}{head("model", "Model")}{head("jobs", "Jobs")}{head("success", "Success %")}{head("noOutput", "No output")}{head("noChanges", "No changes")}{head("errors", "Errors")}{head("retries", "Retries")}{head("median", "Median duration")}{head("tokens", "Tokens recorded")}{head("aiu", "AIU recorded")}{head("review", "Review failures")}</tr></thead>
            <tbody>{sorted.map((r) => (
              <tr key={r.id}>
                <td><ProviderBadge id={r.worker} size={16} /> <span>{r.label}</span></td>
                <td title={r.model}>{r.model}</td>
                <td>{r.jobsCount}</td>
                <td className={r.success === null ? "is-unavailable" : ""}>{percent(r.success)}</td>
                <td>{r.noOutput}</td><td>{r.noChanges}</td><td>{r.errors}</td>
                <td className={r.retries === null ? "is-unavailable" : ""} title={r.retries === null ? "No attempt number was recorded for these jobs" : undefined}>{r.retries === null ? "Unavailable" : r.retries}</td>
                <td className={r.medianDuration === null ? "is-unavailable" : ""} title={r.medianDuration === null ? "No finished job has a recorded end time" : undefined}>{duration(r.medianDuration)}</td>
                <td className={r.tokensTotal === null && r.freebucks === null ? "is-unavailable" : ""} title={r.tokensTotal === null ? (r.freebucks !== null ? "Freebuck spend from balance readings before and after each job; shared when jobs overlapped" : "No job.usage token count was recorded") : undefined}>{r.tokensTotal === null && r.freebucks !== null ? `${r.freebucks} FB` : tokens(r.tokensTotal)}</td>
                <td className={r.aiu === null ? "is-unavailable" : ""} title={r.aiu === null ? "No AIU was recorded; only Copilot reports it" : undefined}>{r.aiu === null ? "Unavailable" : r.aiu.toFixed(3)}</td>
                <td className={r.reviewFailures === null ? "is-unavailable" : ""} title={r.reviewFailures === null ? "No shell-review result was recorded for these jobs" : undefined}>{r.reviewFailures === null ? "Unavailable" : r.reviewFailures}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="dash-muted">Only values recorded in the job journal are shown. Missing metrics read Unavailable; no provider balance or token count is estimated. Review failures count jobs with shell-review files outside scope, where that review was recorded.</p>
    </section>
  );
}

import { useState } from "react";
import { Activity } from "lucide-react";
import type { Job, WorkerInfo } from "../api";
import { activityGrid } from "./activity";
import { ProviderBadge } from "./icons";
import { jobModel } from "./worker-model";

const TIMELINE_WINDOWS = [{ id: "2h", ms: 2 * 3_600_000 }, { id: "8h", ms: 8 * 3_600_000 }, { id: "24h", ms: 24 * 3_600_000 }] as const;

/** Swimlanes: one lane per worker, each job a bar on a shared time axis, a now-line on the right. */
export function Timeline({ jobs, workers, now, onOpenJob }: { jobs: Job[]; workers: WorkerInfo[]; now: number; onOpenJob: (id: string) => void }) {
  const [win, setWin] = useState<(typeof TIMELINE_WINDOWS)[number]["id"]>("8h");
  const span = TIMELINE_WINDOWS.find((w) => w.id === win)!.ms;
  const start = now - span;
  const list = jobs.filter((j) => (j.endedAt ?? now) >= start);
  const lanes = [...new Set(list.map((j) => j.worker))].map((worker) => ({ worker, jobs: list.filter((j) => j.worker === worker) }))
    .sort((a, b) => b.jobs.length - a.jobs.length);
  const pct = (t: number) => Math.max(0, Math.min(100, ((t - start) / span) * 100));
  const ticks = Array.from({ length: 5 }, (_, i) => start + (span * i) / 4);
  return (
    <section className="dash-panel dash-timeline" aria-label="Job timeline">
      <header className="dash-panel-head">
        <div><h2>Timeline</h2></div>
        <div className="dash-range" role="group" aria-label="Timeline window">
          {TIMELINE_WINDOWS.map((w) => <button type="button" key={w.id} className={`dash-range-btn${win === w.id ? " is-active" : ""}`} aria-pressed={win === w.id} onClick={() => setWin(w.id)}>Last {w.id}</button>)}
        </div>
      </header>
      {!lanes.length ? <div className="dash-empty"><Activity size={28} /><strong>No jobs in this window</strong><span>Choose a wider window. Times come from the job registry.</span></div> : (
        <div className="dash-gantt">
          <div className="dash-gantt-axis" aria-hidden="true"><span />{ticks.map((t) => <time key={t} style={{ left: `${pct(t)}%` }}>{new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>)}</div>
          {lanes.map((lane) => (
            <div className="dash-gantt-row" key={lane.worker}>
              <span className="dash-gantt-label truncate"><ProviderBadge id={lane.worker} size={14} /> {workers.find((w) => w.id === lane.worker)?.label ?? lane.worker} <small>{lane.jobs.length}</small></span>
              <span className="dash-gantt-track">
                {lane.jobs.map((j) => {
                  const left = pct(j.startedAt);
                  const width = Math.max(0.6, pct(j.endedAt ?? now) - left);
                  return <button type="button" key={j.id} className={`dash-gantt-bar ${j.state}`} style={{ left: `${left}%`, width: `${width}%` }} onClick={() => onOpenJob(j.id)}
                    aria-label={`${j.state} job: ${String(j.task || "").replace(/\s+/g, " ").slice(0, 80)}`} title={`${jobModel(j) ?? j.worker} · ${j.state}\n${String(j.task || "").replace(/\s+/g, " ").slice(0, 160)}`} />;
                })}
                <i className="dash-gantt-now" style={{ left: "100%" }} aria-hidden="true" />
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="dash-muted dash-gantt-note">Bars use recorded start and end times; running jobs extend to now. Click a bar to open the job.</p>
      <ActivityHeatmap jobs={jobs} now={now} />
    </section>
  );
}

/** When work happens: jobs started per hour over the last 7 days, darker cells for more jobs (29 Nov). */
function ActivityHeatmap({ jobs, now }: { jobs: Job[]; now: number }) {
  const rows = activityGrid(jobs, now);
  const max = Math.max(1, ...rows.flatMap((r) => r.counts));
  const total = rows.reduce((a, r) => a + r.counts.reduce((b, c) => b + c, 0), 0);
  return (
    <div className="dash-heat" aria-label={`Jobs started per hour, last 7 days: ${total} in total`}>
      <div className="dash-heat-title">Activity · last 7 days <small>{total} job{total === 1 ? "" : "s"}</small></div>
      <div className="dash-heat-grid" role="table">
        {rows.map((r) => {
          const label = new Date(r.day).toLocaleDateString([], { weekday: "short" });
          return (
            <div className="dash-heat-row" role="row" key={r.day}>
              <span className="dash-heat-day" role="rowheader">{label}</span>
              {r.counts.map((n, h) => (
                <span key={h} role="cell" className="dash-heat-cell" title={`${label} ${String(h).padStart(2, "0")}:00 · ${n} job${n === 1 ? "" : "s"}`}
                  style={n ? { opacity: 0.25 + 0.75 * (n / max) } : undefined} data-n={n} />
              ))}
            </div>
          );
        })}
        <div className="dash-heat-row dash-heat-hours" aria-hidden="true"><span />{Array.from({ length: 24 }, (_, h) => <span key={h}>{h % 6 === 0 ? h : ""}</span>)}</div>
      </div>
    </div>
  );
}

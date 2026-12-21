import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, AlertTriangle, Check, LockKeyhole, ShieldCheck, WifiOff } from "lucide-react";
import { CortexMark } from "../workspace/CortexMark";
import type { Job } from "../workspace/api";
import { BrainView } from "../workspace/dashboard/BrainView";
import type { Subagent } from "../workspace/dashboard/BrainView";
import { buildBrain, elapsed, engineModel, gauges, type Gauge } from "../workspace/dashboard/model";
import { orderGauges, readPinnedGauges } from "../workspace/dashboard/gauge-prefs";
import { acceptWallState, jobLocks, jobScope, planChecklist, wallActivity, wallCortex, type WallActivityItem } from "./wall-state";
import type { WallState, WallTasks } from "./wall-types";
import "../workspace/dashboard/dashboard.css";
import "./wall.css";

const ACTIVE = new Set(["queued", "running"]);
const ENGINE_LABEL: Record<string, string> = {
  "claude-fable": "Fable", claude: "Claude", "claude-sonnet": "Sonnet", codex: "Codex", copilot: "Copilot", freebuff: "Freebuff",
};
const EMPTY_WALL: WallState = {
  revision: 0,
  generatedAt: 0,
  project: null,
  engine: null,
  workers: [],
  jobs: [],
  delegates: [],
  snaps: {},
  telemetry: null,
  plan: null,
  attention: { revision: 0, generatedAt: 0, readOnly: true, counts: { active: 0, acknowledged: 0, resolved: 0 }, items: [] },
  tasks: null,
  run: null,
  revisions: { state: 0, attention: 0, telemetryAt: null },
};

function GaugeRing({ gauge }: { gauge: Gauge }) {
  const radius = 18;
  const circumference = 2 * Math.PI * radius;
  const known = gauge.pctLeft !== null;
  const used = known ? Math.round(100 - gauge.pctLeft!) : null;
  return (
    <div
      className={`wall-gauge${known ? ` lvl-${gauge.level}` : " is-empty"}${gauge.stale ? " is-stale" : ""}`}
      role="meter" aria-label={`${gauge.label} quota`} aria-valuemin={0} aria-valuemax={100}
      {...(known ? { "aria-valuenow": used! } : {})}
      aria-valuetext={known ? `${used} percent used` : gauge.sub}
      title={gauge.hint}
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle className="wall-gauge-track" cx="22" cy="22" r={radius} />
        {known && <circle className="wall-gauge-fill" cx="22" cy="22" r={radius} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - used! / 100)} transform="rotate(-90 22 22)" />}
        <text x="22" y="23" textAnchor="middle" dominantBaseline="middle">{known ? `${used}%` : "—"}</text>
      </svg>
      <span>{gauge.label}</span>
    </div>
  );
}

function Kpi({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <div className="wall-kpi" title={title}>
      <span className="wall-eyebrow">{label}</span>
      <strong className="wall-kpi-value">{value}</strong>
      {sub && <span className="wall-kpi-sub">{sub}</span>}
    </div>
  );
}

function Empty({ title, detail }: { title: string; detail: string }) {
  return <div className="wall-empty"><strong>{title}</strong><span>{detail}</span></div>;
}

function ActiveJobs({ jobs, workers, now }: { jobs: Job[]; workers: WallState["workers"]; now: number }) {
  const active = jobs.filter((job) => ACTIVE.has(job.state)).sort((a, b) => b.startedAt - a.startedAt);
  if (!active.length) return <Empty title="No active jobs" detail="Running and queued jobs from the shared registry appear here." />;
  return (
    <ul className="wall-job-list">
      {active.map((job) => {
        const locks = jobLocks(job);
        const worker = workers.find((w) => w.id === job.worker)?.label ?? job.worker;
        return (
          <li key={job.id} className="wall-job">
            <div className="wall-job-head"><strong title={job.task}>{job.task.replace(/\s+/g, " ").slice(0, 160)}</strong><span className={`wall-pill ${job.state}`}>{job.state}</span></div>
            <div className="wall-job-meta"><span>{worker}</span><span>{elapsed(now - job.startedAt)}</span><span>{job.mode}</span><span className="wall-job-scope" title={jobScope(job)}>{jobScope(job)}</span></div>
            {locks.length > 0 && <div className="wall-locks"><LockKeyhole size={12} aria-hidden="true" /> {locks.join(" + ")} locked</div>}
            {job.reason && <p className="wall-job-reason" title={job.reason}>{job.reason}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function ActivityList({ items, now }: { items: WallActivityItem[]; now: number }) {
  if (!items.length) return <Empty title="No activity recorded" detail="Job, delegate and Attention events appear here." />;
  return (
    <ul className="wall-activity" aria-label="Latest activity">
      {items.map((item) => (
        <li key={item.id} title={item.detail || item.title}>
          <i className={`wall-dot ${item.state}`} aria-hidden="true" />
          <span>{item.title}</span>
          <time>{agoShort(now - item.at)}</time>
        </li>
      ))}
    </ul>
  );
}

function agoShort(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}

function AttentionList({ items }: { items: WallState["attention"]["items"] }) {
  if (!items.length) return <Empty title="No active Attention items" detail="Current conditions appear here without actions or acknowledgements." />;
  return (
    <ul className="wall-attention-list">
      {items.map((item) => (
        <li key={item.id} className={`sev-${item.severity}`}>
          <div className="wall-attention-head"><span className="wall-severity">{item.severity}</span><strong>{item.title}</strong></div>
          <p>{item.detail || "No further explanation was recorded."}</p>
        </li>
      ))}
    </ul>
  );
}

function RailSection({ title, count, children, className = "" }: { title: string; count?: number; children: ReactNode; className?: string }) {
  return (
    <section className={`wall-panel wall-rail-section ${className}`} aria-label={title}>
      <header className="wall-panel-head"><h2>{title}</h2>{typeof count === "number" && <span>{count}</span>}</header>
      <div className="wall-panel-scroll">{children}</div>
    </section>
  );
}

function timeLabel(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function Timeline({ jobs, workers, now }: { jobs: Job[]; workers: WallState["workers"]; now: number }) {
  const cutoff = now - 2 * 60 * 60 * 1000;
  const lanes = new Map<string, Job[]>();
  for (const job of jobs) {
    if ((job.endedAt ?? now) < cutoff) continue;
    lanes.set(job.worker, [...(lanes.get(job.worker) ?? []), job]);
  }
  if (!lanes.size) return <Empty title="No jobs in the last 2 hours" detail="Recorded starts and ends appear here; no progress is inferred." />;
  const labelFor = (worker: string) => workers.find((w) => w.id === worker)?.label ?? worker;
  return (
    <div className="wall-gantt">
      {[...lanes.entries()].map(([worker, items]) => {
        const active = items.filter((job) => ACTIVE.has(job.state)).length;
        return (
          <div className="wall-gantt-row" key={worker}>
            <span className="wall-gantt-label" title={labelFor(worker)}>{labelFor(worker)}</span>
            <span className="wall-gantt-track">
              {items.map((job) => {
                const left = Math.max(0, Math.min(100, ((job.startedAt - cutoff) / (2 * 60 * 60 * 1000)) * 100));
                const end = job.endedAt ?? now;
                const width = Math.max(0.7, Math.min(100 - left, ((end - job.startedAt) / (2 * 60 * 60 * 1000)) * 100));
                return (
                  <span
                    key={job.id} className={`wall-gantt-bar ${job.state}`} style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${job.task.replace(/\s+/g, " ").slice(0, 120)} · ${job.state} · ${timeLabel(job.startedAt)}–${job.endedAt ? timeLabel(job.endedAt) : "now"}`}
                  />
                );
              })}
            </span>
            <span className="wall-gantt-state">{active ? `${active} active` : `${items.length} job${items.length === 1 ? "" : "s"}`}</span>
          </div>
        );
      })}
      <div className="wall-gantt-axis" aria-hidden="true"><span>2h ago</span><span>1h</span><span>now</span></div>
    </div>
  );
}

const WALL_TASK_STATUS: Record<string, string> = {
  ready: "Ready", running: "Running", blocked: "Blocked", awaiting_review: "Awaiting review", completed: "Completed",
};

function TasksPanel({ tasks, plan }: { tasks: WallTasks; plan: ReturnType<typeof planChecklist> }) {
  const groups = [
    { key: "running", label: "Running", items: tasks.active },
    { key: "blocked", label: "Blocked", items: tasks.blocked },
    { key: "awaiting_review", label: "Awaiting review", items: tasks.awaitingReview },
  ].filter((group) => group.items.length > 0);
  return (
    <div className="wall-tasks">
      <div className="wall-task-counts" aria-label="Task counts">
        <span><strong>{tasks.counts.running}</strong> running</span>
        <span><strong>{tasks.counts.blocked}</strong> blocked</span>
        <span><strong>{tasks.counts.awaiting_review}</strong> awaiting review</span>
        <span className="is-total"><strong>{tasks.counts.completed}</strong> of {tasks.counts.total} tasks complete</span>
      </div>
      {tasks.current ? (
        <div className="wall-task-current">
          <span className="wall-eyebrow">Current task</span>
          <strong>{tasks.current.title}</strong>
          <span>{WALL_TASK_STATUS[tasks.current.status] ?? tasks.current.status}{tasks.current.worker ? ` · ${tasks.current.worker}` : ""}</span>
        </div>
      ) : <p className="wall-muted">No running or ready task. Task counts remain explicit; there is no work estimate.</p>}
      <div className="wall-task-body">
        {groups.length ? groups.map((group) => (
          <div className="wall-task-group" key={group.key}>
            <h3>{group.label}<span>{group.items.length}</span></h3>
            <ul>
              {group.items.map((task) => (
                <li key={task.id}>
                  <span className="wall-task-title">{task.title}</span>
                  {group.key !== "running" && <span className="wall-task-reason">{task.reason}</span>}
                  {task.worker && <span className="wall-task-worker">{task.worker}</span>}
                </li>
              ))}
            </ul>
          </div>
        )) : <p className="wall-muted">No task is running, blocked or awaiting review.</p>}
      </div>
      {plan.parsed && <p className="wall-note">plan.md · read-only context · {plan.parsed.current}</p>}
    </div>
  );
}

function PlanPanel({ plan }: { plan: ReturnType<typeof planChecklist> }) {
  if (!plan.parsed) return <Empty title="No plan loaded" detail="Load a project with a .cortex/plan.md file to show its checklist." />;
  return (
    <div className="wall-plan">
      <div className="wall-plan-current"><span className="wall-eyebrow">Current step</span><strong>{plan.parsed.current}</strong></div>
      {plan.steps.length > 0 ? (
        <ul>
          {plan.steps.map((step) => (
            <li key={`${step.text}:${step.done}`} className={step.done ? "is-done" : step.text === plan.parsed?.current ? "is-current" : ""}>
              <span className="wall-check" aria-hidden="true">{step.done ? <Check size={12} /> : <i />}</span>
              <span>{step.text}</span>
            </li>
          ))}
        </ul>
      ) : <p className="wall-note">No checkbox items; showing the first plan line.</p>}
    </div>
  );
}

type MetricDef = { id: string; label: string; series: (number | null)[]; value: number | null; reason: string | null; suffix: string };
type Telemetry = NonNullable<WallState["telemetry"]>;

function metricDefs(t: Telemetry): MetricDef[] {
  const memoryPct = t.system.memory.usedBytes !== null && t.system.memory.totalBytes
    ? (t.system.memory.usedBytes / t.system.memory.totalBytes) * 100 : null;
  const vramPct = t.gpu.dedicatedUsed.value !== null && t.gpu.dedicatedTotal.value
    ? (t.gpu.dedicatedUsed.value / t.gpu.dedicatedTotal.value) * 100 : null;
  return [
    { id: "cpu", label: "CPU", series: t.history.cpu, value: t.system.cpu.value, reason: t.system.cpu.reason, suffix: "%" },
    { id: "ram", label: "RAM", series: t.history.ram, value: memoryPct, reason: t.system.memory.reason || (t.system.memory.totalBytes === null ? "The operating system did not report physical memory." : null), suffix: "%" },
    { id: "gpu", label: "GPU", series: t.history.gpu, value: t.gpu.utilization.value, reason: t.gpu.utilization.reason || t.gpu.reason, suffix: "%" },
    { id: "vram", label: "VRAM", series: t.history.vram, value: vramPct, reason: t.gpu.dedicatedUsed.reason || (t.gpu.dedicatedTotal.value === null ? "Windows did not expose dedicated VRAM capacity." : null), suffix: "%" },
  ];
}

function Sparkline({ values }: { values: (number | null)[] }) {
  const points = values.map((value, index) => ({ value, index })).filter((point): point is { value: number; index: number } => typeof point.value === "number" && Number.isFinite(point.value));
  if (points.length < 2) return <span className="wall-chart-empty">No recorded history</span>;
  const width = 220;
  const height = 52;
  const step = points.length > 1 ? width / (points.length - 1) : width;
  const coords = points.map((point) => ({ x: point.index * step, y: height - (Math.max(0, Math.min(100, point.value)) / 100) * (height - 4) - 2 }));
  const line = coords.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
  const area = `${line} L${width} ${height} L0 ${height} Z`;
  return (
    <svg className="wall-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path className="wall-spark-area" d={area} />
      <path className="wall-spark-line" d={line} />
    </svg>
  );
}

function Metric({ def }: { def: MetricDef }) {
  const known = def.value !== null;
  return (
    <div className={`wall-metric${known ? "" : " is-empty"}`}>
      <div className="wall-metric-head"><span>{def.label}</span><strong>{known ? `${Math.round(def.value!)}${def.suffix}` : "Metric unavailable"}</strong></div>
      <Sparkline values={def.series} />
      {!known && <p className="wall-metric-reason">{def.reason || "The collector returned no value."}</p>}
    </div>
  );
}

function TelemetryPanel({ telemetry }: { telemetry: WallState["telemetry"] }) {
  if (!telemetry) return <Empty title="No recorded usage" detail="The session telemetry collector has not produced a sample yet." />;
  return (
    <div className="wall-metrics">
      {metricDefs(telemetry).map((def) => <Metric key={def.id} def={def} />)}
    </div>
  );
}

function connectorRows(workers: WallState["workers"]) {
  return workers.filter((worker) => (worker.connectors?.length ?? 0) > 0 || (worker.powers?.length ?? 0) > 0);
}

function ConnectorStrip({ workers }: { workers: WallState["workers"] }) {
  const rows = connectorRows(workers);
  if (!rows.length) return <div className="wall-connectors-empty">No connector status reported for the configured workers.</div>;
  return (
    <div className="wall-connector-strip" aria-label="Worker powers and connectors">
      {rows.slice(0, 6).map((worker) => (
        <div className="wall-connector" key={worker.id}>
          <strong>{worker.label}</strong>
          {(worker.connectors ?? []).slice(0, 3).map((connector) => (
            <span key={`${worker.id}:${connector.name}:${connector.status}`} className={`wall-connector-chip ${connector.status.replace(/\s+/g, "-")}`} title={connector.reason || connector.status}>
              <i aria-hidden="true" />{connector.name}: {connector.status}
            </span>
          ))}
          {(worker.powers ?? []).slice(0, 4).map((power) => <span key={`${worker.id}:${power}`} className="wall-power">{power}</span>)}
        </div>
      ))}
    </div>
  );
}

export function WallDisplay({
  state, textScale = 1, now = Date.now(), connected = true, reducedMotion = false, dim = false, hidden = false,
}: {
  state: WallState; textScale?: number; now?: number; connected?: boolean; reducedMotion?: boolean; dim?: boolean; hidden?: boolean;
}) {
  const engine = state.engine;
  const tasks = state.tasks;
  const cortex = wallCortex(state);
  const model = useMemo(() => buildBrain({
    workers: state.workers,
    jobs: state.jobs,
    snaps: state.snaps,
    eng: engine ?? { engine: "claude", auto: false, suggest: null },
    cortex,
    now,
  }), [state.workers, state.jobs, state.snaps, engine, cortex, now]);
  const plan = useMemo(() => planChecklist(state.plan), [state.plan]);
  const pinned = useMemo(() => readPinnedGauges(), []);
  const gaugeList = useMemo(() => orderGauges(gauges(state.snaps, now, state.jobs), pinned).slice(0, 4), [state.snaps, state.jobs, now, pinned]);
  const activity = useMemo(() => wallActivity(state, 30), [state]);
  const active = state.jobs.filter((job) => ACTIVE.has(job.state));
  const engineKey = engine?.engine ?? "claude";
  const engineLabel = ENGINE_LABEL[engineKey] ?? engineKey;
  const coreModel = engineModel(engineKey, engine);
  const coreStatus = cortex.label === "ready" ? "READY" : cortex.label === "delegating" ? "DELEGATING" : cortex.label.toUpperCase();
  const run = state.run;
  const runTotal = run ? Math.max(1, run.deadline - run.startedAt) : 0;
  const style = { "--wall-text-scale": textScale } as CSSProperties;

  useEffect(() => {
    document.documentElement.style.setProperty("--wall-text-scale", String(textScale));
    return () => { document.documentElement.style.removeProperty("--wall-text-scale"); };
  }, [textScale]);

  return (
    <div
      className={`wall-shell${dim ? " is-dim" : ""}${reducedMotion ? " is-reduced" : ""}${hidden ? " is-hidden" : ""}`}
      style={style} data-hidden={hidden ? "true" : "false"} data-read-only="true"
    >
      <header className="wall-top">
        <div className="wall-brand">
          <CortexMark size={28} label="" />
          <div><span className="wall-eyebrow">Cortex</span><strong>WALL DISPLAY</strong></div>
          <span className="wall-readonly"><ShieldCheck size={12} /> READ ONLY</span>
        </div>
        <div className="wall-kpis">
          <Kpi label="Project" value={state.project?.project.name ?? "No project loaded"} sub={state.project ? "Shared desktop session" : "Open a project on the desktop"} />
          <Kpi label="Engine" value={engine ? engineLabel : "—"} sub={engine ? `${coreModel}${engine.startup ? ` · ${engine.startup}` : ""}` : "No engine state"} />
          <Kpi label="State" value={cortex.label.toUpperCase()} sub={active.length ? `${active.length} active job${active.length === 1 ? "" : "s"}` : "Read-only projection"} />
          {tasks
            ? <Kpi label="Tasks" value={tasks.current?.title ?? "No active task"} sub={`${tasks.counts.completed} of ${tasks.counts.total} tasks complete`} title={tasks.current?.title} />
            : <Kpi label="Plan" value={plan.parsed?.current ?? "No plan loaded"} sub={plan.parsed ? `${plan.parsed.done}/${plan.parsed.total} steps done` : "No plan file"} title={plan.parsed?.current} />}
          <Kpi label="Autopilot" value={run ? "ACTIVE" : "IDLE"} sub={run ? `${elapsed(now - run.startedAt)} / ${elapsed(runTotal)}` : "No run"} title={run?.goal} />
        </div>
        <div className="wall-gauges" aria-label="Pinned quota gauges">
          {gaugeList.length ? gaugeList.map((gauge) => <GaugeRing key={gauge.id} gauge={gauge} />) : <span className="wall-muted">No quota sources</span>}
        </div>
        <div className="wall-attention-count" aria-label={`${state.attention.counts.active} active Attention items`}>
          <AlertTriangle size={19} aria-hidden="true" />
          <strong>{state.attention.counts.active}</strong>
          <span>ATTENTION</span>
          {(state.decisions?.open ?? 0) > 0 && (
            <span className={`wall-decision-count${state.decisions!.items.some((d) => d.blocking) ? " is-blocking" : ""}`} title={state.decisions!.items.map((d) => `${d.id}: ${d.question}`).join("\n")}>
              {state.decisions!.open} DECISION{state.decisions!.open === 1 ? "" : "S"}
            </span>
          )}
        </div>
      </header>

      <main className="wall-main">
        <section className="wall-centre" aria-label="Cortex Brain and connectors">
          <div className="wall-brain">
            <BrainView
              model={model}
              core={{ engine: engine ? engineLabel : "Cortex", model: coreModel, status: coreStatus }}
              now={now}
              reducedMotion={reducedMotion}
              readOnly
              onStartJob={() => {}}
              onTerminal={() => {}}
              onOpenJob={() => {}}
              jobs={state.jobs}
              subagents={(state.engine as { subagents?: Subagent[] } | null)?.subagents ?? []}
            />
          </div>
          <ConnectorStrip workers={state.workers} />
        </section>

        <aside className="wall-rail">
          <RailSection title="Active jobs" count={active.length} className="wall-rail-jobs"><ActiveJobs jobs={state.jobs} workers={state.workers} now={now} /></RailSection>
          <RailSection title="Activity" count={activity.length} className="wall-rail-activity"><ActivityList items={activity} now={now} /></RailSection>
          {(state.decisions?.open ?? 0) > 0 && (
            <RailSection title="Waiting on you" count={state.decisions!.open} className="wall-rail-decisions">
              <ul className="wall-decision-list">{state.decisions!.items.map((d) => <li key={d.id} className={d.blocking ? "is-blocking" : ""}><strong>{d.id}</strong> {d.question}</li>)}</ul>
            </RailSection>
          )}
          <RailSection title="Attention" count={state.attention.counts.active} className="wall-rail-attention"><AttentionList items={state.attention.items} /></RailSection>
        </aside>
      </main>

      <footer className="wall-bottom">
        <section className="wall-panel wall-timeline" aria-label="Two hour job timeline">
          <header className="wall-panel-head"><div><span className="wall-eyebrow">Job registry</span><h2>Last 2 hours</h2></div><span className="wall-panel-note">recorded start / end</span></header>
          <Timeline jobs={state.jobs} workers={state.workers} now={now} />
          <p className="wall-note">Running bars extend to now. No progress percentage is inferred.</p>
        </section>
        <section className="wall-panel wall-plan-panel" aria-label={tasks ? "Task board" : "Current plan checklist"}>
          <header className="wall-panel-head"><div><span className="wall-eyebrow">{tasks ? "Task board" : "Plan"}</span><h2>{tasks ? "Tasks" : "Current checklist"}</h2></div>{tasks ? <span className="wall-panel-note">{tasks.counts.total} tasks</span> : plan.parsed && <span className="wall-panel-note">{plan.parsed.done}/{plan.parsed.total}</span>}</header>
          {tasks ? <TasksPanel tasks={tasks} plan={plan} /> : <PlanPanel plan={plan} />}
        </section>
        <section className="wall-panel wall-telemetry" aria-label="Session telemetry">
          <header className="wall-panel-head"><div><span className="wall-eyebrow">This machine</span><h2>Session telemetry</h2></div><span className="wall-panel-note">last 30 minutes · 5 s samples</span></header>
          <TelemetryPanel telemetry={state.telemetry} />
          <p className="wall-note">Telemetry covers 30 minutes. The job timeline covers 2 hours; the windows are not interchangeable.</p>
        </section>
      </footer>

      {!connected && <div className="wall-disconnected" role="alert"><WifiOff size={16} /> Wall state disconnected — retrying the local bridge…</div>}
    </div>
  );
}

function useWallClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => (typeof window === "undefined" ? false : window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false));
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const change = () => setReduced(media.matches);
    change();
    media.addEventListener?.("change", change);
    return () => media.removeEventListener?.("change", change);
  }, []);
  return reduced;
}

function useHidden() {
  const [hidden, setHidden] = useState(() => (typeof document === "undefined" ? false : document.hidden));
  useEffect(() => {
    const change = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  return hidden;
}

function meaningfulSignature(state: WallState | null): string {
  if (!state) return "";
  return [
    state.jobs.map((job) => `${job.id}:${job.state}:${job.endedAt ?? 0}`).join(","),
    state.attention.items.map((item) => `${item.id}:${item.updatedAt}`).join(","),
    state.delegates.length,
    state.run?.startedAt ?? 0,
  ].join("|");
}

function useIdleDim(state: WallState | null) {
  const [dim, setDim] = useState(false);
  const last = useRef(Date.now());
  const signature = meaningfulSignature(state);
  useEffect(() => { last.current = Date.now(); setDim(false); }, [signature]);
  useEffect(() => {
    const wake = () => { last.current = Date.now(); setDim(false); };
    const timer = setInterval(() => {
      if (Date.now() - last.current >= 10 * 60 * 1000) setDim(true);
    }, 30_000);
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("keydown", wake);
    return () => { clearInterval(timer); window.removeEventListener("pointermove", wake); window.removeEventListener("keydown", wake); };
  }, []);
  return dim;
}

/** Boots the preload subscription before hydration so an update during hydration is never lost. */
export function WallRoot() {
  const [state, setState] = useState<WallState | null>(null);
  const [connected, setConnected] = useState(false);
  const [prefs, setPrefs] = useState({ textScale: 1 });
  const now = useWallClock();
  const reduced = useReducedMotion();
  const hidden = useHidden();
  const dim = useIdleDim(state);

  useEffect(() => {
    const wall = window.cortexWall;
    if (!wall) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const accept = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      setState((previous) => acceptWallState(previous, payload as WallState));
      setConnected(true);
    };
    const unsubscribe = wall.onState(accept);
    const offPrefs = wall.onPrefs((next) => { if (next && Number.isFinite(next.textScale)) setPrefs({ textScale: next.textScale }); });
    const offConnection = wall.onConnection((next) => { if (next) setConnected(next.connected); });
    const hydrate = async () => {
      try {
        const payload = await wall.hydrate();
        if (cancelled) return;
        accept(payload);
      } catch {
        if (cancelled) return;
        setConnected(false);
        retry = setTimeout(hydrate, 3000);
      }
    };
    void wall.ready().then(() => { if (!cancelled) void hydrate(); }).catch(() => {
      if (!cancelled) { setConnected(false); retry = setTimeout(hydrate, 3000); }
    });
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") void wall.close(); };
    window.addEventListener("keydown", key);
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      unsubscribe(); offPrefs(); offConnection();
      window.removeEventListener("keydown", key);
    };
  }, []);

  if (!state) {
    return (
      <main className="wall-shell wall-loading" style={{ "--wall-text-scale": prefs.textScale } as CSSProperties}>
        <div className="wall-loading-mark"><CortexMark size={40} label="" /><span className="wall-eyebrow">Cortex</span><h1>Wall Display</h1></div>
        <div className="wall-loading-status" role="status">
          {connected ? <><Activity size={16} /> Loading the shared desktop state…</> : <><WifiOff size={16} /> Connecting to the local wall bridge…</>}
        </div>
        <p>This window is read-only. Escape closes it; the desktop, terminal and jobs keep running.</p>
      </main>
    );
  }

  return <WallDisplay state={state} textScale={prefs.textScale} now={now} connected={connected} reducedMotion={reduced} dim={dim} hidden={hidden} />;
}

export { EMPTY_WALL };

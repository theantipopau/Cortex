import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  Activity, AlertTriangle, ArrowRightLeft, Brain, Briefcase, Camera, Check, ChevronDown, Cpu, FileText, Gauge,
  HardDrive, LayoutDashboard, MemoryStick, PanelRightOpen, Play, Puzzle, Plus, RefreshCw,
  LogOut, Settings, ShieldCheck, Sparkles, Square, TerminalSquare, Users, Wrench, X, Zap,
} from "lucide-react";
import type { AllowedCommandsInfo, AttentionSnapshot, CliStatus, EngineInfo, ExitNotice, Job, OverlayApi, Project, TaskSnapshot, TaskSummary, TelemetrySnapshot, WorkerInfo } from "../api";
import type { CortexActivityInfo } from "../cortexActivity";
import type { Snapshot } from "../../overlay/types";
import type { Decision, DecisionRule, DecisionState, DelegateAttempt } from "../api";
import { BrainView } from "./BrainView";
import { AttentionCentre } from "./AttentionCentre";
import { InputCentre } from "./InputCentre";
import { attentionItems, emptyAttentionSnapshot, localAttentionSnapshot } from "./attention";
import { TasksJobsPanel } from "./TasksJobs";
import { ProviderBadge } from "./icons";
import { jobModel } from "./worker-model";
import { RuntimeBar, RuntimeDetails } from "./runtime";
import { ModelComparison, ResourceFlow } from "./reports";
import {
  agoShort, buildBrain, cortexSummary, elapsed, gauges, jobTitle, nativePath, parsePlan, planRows, recentActivity, userPlanSteps, recentItems, systemOverview,
  tokenUsageToday,
} from "./model";
import { JobComposer, type FreebuffReading } from "../JobComposer";
import { TerminalVisibilityContext } from "../TerminalPane";
import {
  CONSOLE_MAX, CONSOLE_MIN, clampConsoleWidth, consoleStatusWord, isConsoleDrawer, maxConsoleHeight, readConsoleWidth,
  readConsoleHeight, saveConsoleHeight, saveConsoleWidth,
} from "./console";
import tips from "./tips.json";
import { GAUGE_PREF_EVENT, orderGauges, readPinnedGauges } from "./gauge-prefs";
import type { RecentEvent } from "./model";
import { nowLine } from "./now-line";
import { PanelBoundary } from "./PanelBoundary";
import { SummaryView } from "./SummaryView";
import { MemoryView } from "./MemoryView";
import { SystemView } from "./SystemView";
import { ChatView } from "./ChatView";
import { plain } from "./summary";
import { addSample, forecastText, type Sample } from "./forecast";
import { CommandPalette, type Command } from "./CommandPalette";
import { activityGrid } from "./activity";
import "./dashboard.css";
import "./runtime.css";

type PanelKind = "workers" | "usage" | "jobs" | "skills" | "plugins" | "memory";
type Drawer = PanelKind | "start" | null;
type ConsolePanel = "chat" | "terminal" | "jobs" | "activity";
export interface ConsoleTerminal { id: string; label: string; closable: boolean; content: ReactNode }
export interface ConsoleView { tab: ConsolePanel; terminalId: string | null; focused: boolean }
const NAV: { id: string; label: string; icon: typeof Brain; panel?: PanelKind }[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "brain", label: "Brain", icon: Brain },
  { id: "workers", label: "Workers", icon: Users, panel: "workers" },
  { id: "jobs", label: "Tasks / Jobs", icon: Briefcase, panel: "jobs" },
  { id: "usage", label: "Usage", icon: Gauge, panel: "usage" },
  { id: "skills", label: "Skills & Tools", icon: Wrench, panel: "skills" },
  { id: "plugins", label: "Plugins", icon: Puzzle, panel: "plugins" },
  { id: "settings", label: "Settings", icon: Settings },
];

const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (d: Date) => `${d.toLocaleDateString([], { weekday: "short" })} ${d.getDate()} ${d.toLocaleDateString([], { month: "short" })}`;

function GaugeRing({ g }: { g: ReturnType<typeof gauges>[number] }) {
  const R = 18.5;
  const C = 2 * Math.PI * R;
  // Shown as percent used, the way Claude Code and Copilot report it.
  const known = g.pctLeft !== null;
  const used = known ? Math.round(100 - g.pctLeft!) : null;
  const valueText = known ? `${used} percent used${g.age ? `, saved ${g.age}` : ""}${g.stale ? ", stale" : ""}` : "no data";
  return (
    <div className={`dash-gauge${known ? ` lvl-${g.level}` : " is-empty"}${g.stale ? " is-stale" : ""}`} role="meter" aria-label={`${g.label} quota`}
      aria-valuemin={0} aria-valuemax={100} {...(known ? { "aria-valuenow": used! } : {})} aria-valuetext={valueText}
      title={g.id === "claude-week" ? `Opus + Sonnet share this limit. ${g.hint}` : g.hint}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle className="dash-gauge-track" cx="22" cy="22" r={R} />
        {known && <circle className="dash-gauge-fill" cx="22" cy="22" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - used! / 100)} transform="rotate(-90 22 22)" />}
        <text x="22" y={known ? 21 : 23} textAnchor="middle" dominantBaseline="middle">{known ? `${used}%` : "—"}</text>
        {known && <text className="dash-gauge-unit" x="22" y="31" textAnchor="middle" dominantBaseline="middle">used</text>}
      </svg>
      <span className="dash-gauge-label">{g.label}</span>
      <span className="dash-gauge-sub">{g.sub}</span>
    </div>
  );
}

function StatusPill({ value, tone, title }: { value: string; tone?: string; title?: string }) {
  return <span className={`dash-status-pill ${tone ?? value.toLowerCase()}`} title={title || value}>{value}</span>;
}

const TIMELINE_WINDOWS = [{ id: "2h", ms: 2 * 3_600_000 }, { id: "8h", ms: 8 * 3_600_000 }, { id: "24h", ms: 24 * 3_600_000 }] as const;

/** Swimlanes: one lane per worker, each job a bar on a shared time axis, a now-line on the right. */
function Timeline({ jobs, workers, now, onOpenJob }: { jobs: Job[]; workers: WorkerInfo[]; now: number; onOpenJob: (id: string) => void }) {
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
        <div><span className="dash-eyebrow">Job registry</span><h2>Timeline</h2></div>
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

function ActiveJobs({ jobs, workers, now, onOpenJob }: { jobs: Job[]; workers: WorkerInfo[]; now: number; onOpenJob: (id: string) => void }) {
  const activeJobs = jobs.filter((j) => j.state === "running" || j.state === "queued").sort((a, b) => b.startedAt - a.startedAt);
  if (!activeJobs.length) return <div className="dash-console-empty"><Briefcase size={26} /><strong>No active jobs</strong><span>Running and queued jobs from the registry appear here.</span></div>;
  return <div className="dash-console-list" aria-label="Active jobs">{activeJobs.map((j) => (
    <button type="button" key={j.id} className="dash-job-card" onClick={() => onOpenJob(j.id)} title={j.task}>
      <div className="dash-job-card-top"><strong className="truncate" title={j.task}>{j.task.replace(/\s+/g, " ").slice(0, 80)}</strong><StatusPill value={j.state} /></div>
      <div className="dash-job-card-meta"><span>{workers.find((w) => w.id === j.worker)?.label ?? j.worker}</span><span>{elapsed(now - j.startedAt)}</span>{j.model && <span className="truncate">{j.model}</span>}</div>
      <span className={`dash-progress${j.state === "running" ? " is-running" : ""}`} title="Job progress is not exposed by the runner; indeterminate bar"><span /></span>
    </button>
  ))}</div>;
}

function RecentActivity({ activity, now, onOpenJob }: { activity: ReturnType<typeof recentActivity>; now: number; onOpenJob: (id: string) => void }) {
  if (!activity.length) return <div className="dash-console-empty"><Activity size={26} /><strong>No recent activity</strong><span>No event in this session.</span></div>;
  return <ul className="dash-activity dash-console-activity">{activity.map((a) => <li key={a.id}><i className={`dash-dot ${a.state}`} /><button type="button" onClick={() => onOpenJob(a.id)} title={a.detail}><span className="dash-activity-text"><span className="truncate">{a.text}</span><small className="truncate">{a.detail}</small></span><time>{agoShort(now - a.at)}</time></button></li>)}</ul>;
}

function TaskPulse({ summary, onOpen }: { summary: TaskSummary | null | undefined; onOpen: () => void }) {
  if (!summary || summary.total === 0) return null;
  return (
    <section className="dash-task-pulse" aria-label="Task summary">
      <header><span className="dash-eyebrow">Tasks</span><button type="button" className="dash-task-pulse-open" onClick={onOpen}>Open</button></header>
      <div className="dash-task-pulse-grid">
        <button type="button" onClick={onOpen} title={`${summary.running} task${summary.running === 1 ? "" : "s"} running`}><strong>{summary.running}</strong><span>running</span></button>
        <button type="button" onClick={onOpen} title={`${summary.blocked} blocked task${summary.blocked === 1 ? "" : "s"}`}><strong>{summary.blocked}</strong><span>blocked</span></button>
        <button type="button" onClick={onOpen} title={`${summary.awaiting_review} task${summary.awaiting_review === 1 ? "" : "s"} awaiting review`} className={summary.awaiting_review ? "is-review" : ""}><strong>{summary.awaiting_review}</strong><span>to review</span></button>
      </div>
    </section>
  );
}

function SidebarRecent({ items, now, onOpenJob }: { items: ReturnType<typeof recentItems>; now: number; onOpenJob: (id: string) => void }) {
  return (
    <section className="dash-recent" aria-label="Recent activity">
      <header><span className="dash-eyebrow">Recent</span><span className="dash-recent-count">{items.length}</span></header>
      {items.length === 0 ? <p className="dash-muted">Nothing finished yet: jobs, routes and engine changes show here when they end.</p> : (
        <ul className="dash-recent-list">
          {items.map((item) => {
            const Icon = item.state === "done" ? Check : item.state === "error" || item.state === "timeout" || item.state === "rejected" ? AlertTriangle : item.state === "cancelled" ? X : item.type === "engine" ? ArrowRightLeft : LogOut;
            const body = <><ProviderBadge id={item.worker ?? "local"} size={14} /><Icon size={11} className={`dash-recent-icon ${item.state ?? item.type}`} /><span className="truncate">{item.title}</span><time>{agoShort(now - item.at)}</time></>;
            return <li key={item.id} title={item.error || item.detail || item.title}>{item.jobId
              ? <button type="button" onClick={() => onOpenJob(item.jobId!)}>{body}</button>
              : <span className="dash-recent-static">{body}</span>}</li>;
          })}
        </ul>
      )}
    </section>
  );
}

export interface DashboardProps {
  api: OverlayApi;
  titlebar: ReactNode;
  terminals: ConsoleTerminal[];
  activeTerminalId: string | null;
  onSelectTerminal: (id: string) => void;
  onCloseTerminal?: (id: string) => void;
  onConsoleView?: (view: ConsoleView) => void;
  cortexUnread?: boolean;
  onUnreadClear?: () => void;
  onOpenTerminal: (workerId?: string) => void;
  projects: Project[];
  activeId: string | null;
  onLoad: (id: string) => void;
  onAdd: () => void;
  workers: WorkerInfo[];
  jobs: Job[];
  tasks?: TaskSnapshot | null;
  onTasksRefresh?: () => void;
  /** Bumped when a decision toast is clicked: opens Your input. */
  inputOpenSignal?: number;
  initialPanel?: PanelKind | "start" | null;
  initialJobsTab?: "tasks" | "jobs";
  initialTaskId?: string | null;
  telemetry?: TelemetrySnapshot | null;
  initialRuntimeOpen?: boolean;
  delegates?: DelegateAttempt[];
  snaps: Record<string, Snapshot>;
  eng: EngineInfo;
  cortex: CortexActivityInfo;
  freebuff?: FreebuffReading;
  now: number;
  panels: Partial<Record<PanelKind, ReactNode>>;
  onOpenJob: (id: string) => void;
  onOpenWorkerJobs?: (worker: string) => void;
  onSettings: (section?: "connections" | "cortex" | "providers" | "editors" | "remote" | "display" | "about") => void;
  error?: string | null;
  reducedMotion?: boolean;
  exitNotice?: ExitNotice | null;
  onExitDismiss?: () => void;
  initialAttentionOpen?: boolean;
}

export function Dashboard({
  api, titlebar, terminals, activeTerminalId, onSelectTerminal, onCloseTerminal, onConsoleView, cortexUnread = false, onUnreadClear, onOpenTerminal, projects, activeId, onLoad, onAdd,
  workers, jobs, tasks = null, onTasksRefresh, initialPanel = null, initialJobsTab = "tasks", initialTaskId = null,
  telemetry = null, initialRuntimeOpen = false, inputOpenSignal = 0, delegates = [], snaps, eng, cortex, freebuff, now, panels, onOpenJob, onOpenWorkerJobs, onSettings, error = null, reducedMotion = false, exitNotice = null, onExitDismiss, initialAttentionOpen = false,
}: DashboardProps) {
  const [drawer, setDrawer] = useState<Drawer>(initialPanel);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [recentDecisions, setRecentDecisions] = useState<Decision[]>([]);
  const [rules, setRules] = useState<DecisionRule[]>([]);
  const [userName, setUserName] = useState("");
  // Subscription or API billing for the Claude engine (Settings, Providers); re-read when the drawer changes.
  const [billing, setBilling] = useState<"" | "API key" | "gateway">("");
  const [codexBilling, setCodexBilling] = useState(false);
  useEffect(() => { void api.profileGet?.().then((p) => { if (p && !("error" in p)) setUserName(p.userName || ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    void api.cortexKeyStatus?.().then((k) => { setBilling(k && !("error" in k) && k.configured ? (k.baseUrl ? "gateway" : "API key") : ""); }).catch(() => {});
    void api.openaiKeyStatus?.().then((k) => { setCodexBilling(!!(k && !("error" in k) && k.configured)); }).catch(() => {});
  }, [api, drawer]);
  useEffect(() => { void api.decisionRules?.().then((x) => setRules(Array.isArray(x) ? x : [])).catch(() => {}); }, [api, activeId]);
  useEffect(() => {
    const take = (s: DecisionState | null) => { if (s && Array.isArray(s.open)) { setDecisions(s.open); setRecentDecisions(Array.isArray(s.recent) ? s.recent : []); } };
    const off = api.on?.("decisions:update", take);
    void api.decisionsList?.().then(take).catch(() => { /* panel stays empty */ });
    return () => { off?.(); };
  }, [api, activeId]); // decisions live in the project folder: re-read when it changes
  const [jobsTab, setJobsTab] = useState<"tasks" | "jobs">(initialJobsTab);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [planText, setPlanText] = useState<string | null>(null);
  const [planLoadedAt, setPlanLoadedAt] = useState<number | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [centerTab, setCenterTab] = useState<"brain" | "summary" | "memory" | "system" | "timeline" | "flow" | "models">("brain");
  const [cli, setCli] = useState<CliStatus[]>([]);
  const [run, setRun] = useState<{ goal: string; startedAt: number; deadline: number; remainingMs: number } | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [startWorker, setStartWorker] = useState<string | undefined>();
  const [runAction, setRunAction] = useState(false);
  const [runGoal, setRunGoal] = useState("");
  const [usageBusy, setUsageBusy] = useState(false);
  const [usageCooldownUntil, setUsageCooldownUntil] = useState(0);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [bottomOpen, setBottomOpen] = useState(() => (typeof window === "undefined" ? true : window.innerHeight > 900 && !isConsoleDrawer(window.innerWidth)));
  const [consolePanel, setConsolePanel] = useState<ConsolePanel>("chat"); // 3.1.2: the formatted Cortex chat is the main console tab; the raw CLI sits beside it
  const [consoleFocus, setConsoleFocus] = useState(false);
  const [chatPing, setChatPing] = useState(0);
  const [statusOpen, setStatusOpen] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(initialRuntimeOpen);
  const [allowed, setAllowed] = useState<AllowedCommandsInfo | null>(null);
  const [remoteAttention, setRemoteAttention] = useState<AttentionSnapshot>(emptyAttentionSnapshot);
  const [resendBusy, setResendBusy] = useState(false);
  const [wakeResendBusy, setWakeResendBusy] = useState(false);
  const [gaugeOpen, setGaugeOpen] = useState(false);
  const [gaugeCapacity, setGaugeCapacity] = useState(9);
  const [pinnedGauges, setPinnedGauges] = useState<string[]>(() => readPinnedGauges());
  const [recentEvents, setRecentEvents] = useState<RecentEvent[]>([]);
  const runtimeCpu = telemetry?.system.cpu.value ?? null;
  const runtimeMemory = telemetry?.system.memory;
  const runtimeRam = runtimeMemory && runtimeMemory.usedBytes !== null && runtimeMemory.totalBytes !== null ? (runtimeMemory.usedBytes / 1024 ** 3).toFixed(1) + "/" + (runtimeMemory.totalBytes / 1024 ** 3).toFixed(1) + " GB" : null;
  const runtimeGpu = telemetry?.gpu.utilization.value ?? null;
  const runtimeVram = telemetry?.gpu.dedicatedUsed.value !== null && telemetry?.gpu.dedicatedUsed.value !== undefined && telemetry?.gpu.dedicatedTotal.value !== null && telemetry?.gpu.dedicatedTotal.value !== undefined ? (telemetry.gpu.dedicatedUsed.value / 1024 ** 3).toFixed(1) + "/" + (telemetry.gpu.dedicatedTotal.value / 1024 ** 3).toFixed(1) + " GB" : null;
  const runtimeDisk = telemetry?.system.disk.freeBytes !== null && telemetry?.system.disk.freeBytes !== undefined ? (telemetry.system.disk.freeBytes / 1024 ** 3).toFixed(1) + " GB free" : null;
  const [projectOpen, setProjectOpen] = useState(false);
  const [consoleWidth, setConsoleWidth] = useState(() => (typeof window === "undefined" ? 400 : readConsoleWidth(window.innerWidth)));
  const [consoleHeight, setConsoleHeight] = useState(() => (typeof window === "undefined" ? 400 : readConsoleHeight(window.innerHeight)));
  const [drawerMode, setDrawerMode] = useState(() => (typeof window === "undefined" ? false : isConsoleDrawer(window.innerWidth)));
  const shellRef = useRef<HTMLElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const projectRef = useRef<HTMLDivElement>(null);
  const gaugeRef = useRef<HTMLDivElement>(null);
  const splitterCleanup = useRef<(() => void) | null>(null);

  const active = projects.find((p) => p.id === activeId);
  const projectPath = nativePath(active?.path ?? "");
  const workerName = (id: string) => workers.find((w) => w.id === id)?.label ?? id;
  const plan = useMemo(() => parsePlan(planText), [planText]);
  const planForUser = useMemo(() => userPlanSteps(planText, userName, recentDecisions.map((d) => d.id)), [planText, userName, recentDecisions]);
  const model = useMemo(() => buildBrain({ workers, jobs, snaps, eng, cortex, cli, now }), [workers, jobs, snaps, eng, cortex, cli, now]);
  const rawReading = useMemo(() => gauges(snaps, now, jobs), [snaps, now, jobs]);
  // Quota forecast from readings seen this session; shown in each gauge's tooltip, always as an estimate.
  const quotaHistory = useRef<Record<string, Sample[]>>({});
  const reading = useMemo(() => rawReading.map((g) => {
    if (g.usedPct === null || g.stale) return g;
    const h = addSample(quotaHistory.current[g.id] ?? [], { at: g.savedAt ?? now, used: g.usedPct });
    quotaHistory.current[g.id] = h;
    const f = forecastText(h);
    return f ? { ...g, hint: `${g.hint} · ${f}` } : g;
  }), [rawReading, now]);
  const orderedGauges = useMemo(() => orderGauges(reading, pinnedGauges), [reading, pinnedGauges]);
  const visibleGauges = orderedGauges.length > gaugeCapacity ? orderedGauges.slice(0, Math.max(1, gaugeCapacity - 1)) : orderedGauges;
  const hiddenGauges = orderedGauges.slice(visibleGauges.length);
  const summary = useMemo(() => cortexSummary({ eng, cortex, jobs, plan, snaps }), [eng, cortex, jobs, plan, snaps]);
  const taskList = tasks?.tasks ?? null;
  const attention = useMemo(() => attentionItems({ gauges: reading, nodes: model.core ? [model.core, ...model.nodes] : model.nodes, jobs, snaps, allowed, workers, exitNotice, tasks: taskList, cliUpdate: eng.cliUpdate ?? null, now }), [reading, model.core, model.nodes, jobs, snaps, allowed, workers, exitNotice, taskList, eng.cliUpdate, now]);
  const attentionKey = useMemo(() => attention.map((item) => `${item.id}|${item.fingerprint}`).join("\n"), [attention]);
  const localAttention = useMemo(() => localAttentionSnapshot(attention), [attention]);
  const attentionSnapshot = typeof api.attentionSync === "function" ? remoteAttention : localAttention;
  const acceptAttention = (next: AttentionSnapshot | null) => {
    if (!next) return;
    setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous));
  };
  const system = useMemo(() => systemOverview(jobs, now), [jobs, now]);
  // With nothing recorded today, show the last day that has usage instead of an empty panel.
  const tokensToday = useMemo(() => tokenUsageToday(jobs, now), [jobs, now]);
  const lastUsageAt = useMemo(() => (tokensToday.length ? 0 : jobs.reduce((m, j) => ((j.usage?.inputTokens || j.usage?.outputTokens) && j.startedAt > m ? j.startedAt : m), 0)), [jobs, tokensToday]);
  const tokens = useMemo(() => (tokensToday.length || !lastUsageAt ? tokensToday : tokenUsageToday(jobs.filter((j) => j.startedAt <= new Date(lastUsageAt).setHours(23, 59, 59, 999)), lastUsageAt)), [tokensToday, lastUsageAt, jobs]);
  const tokenDay = tokensToday.length || !lastUsageAt ? "Today" : new Date(lastUsageAt).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const activity = useMemo(() => recentActivity(jobs, (id) => workers.find((w) => w.id === id)?.label ?? id), [jobs, workers]);
  const sidebarRecent = useMemo(() => recentItems(jobs, recentEvents, 10, delegates), [jobs, recentEvents, delegates]);
  const maxToken = Math.max(1, ...tokens.map((t) => t.total));
  const activeJobs = jobs.filter((j) => j.state === "running" || j.state === "queued").sort((a, b) => b.startedAt - a.startedAt);
  const tokenTotal = tokens.reduce((n, t) => n + t.total, 0);
  const hasTokenUsage = tokens.length > 0;
  const tip = tips.tips[(Math.floor(now / 60_000) % tips.tips.length)]!;
  const usageDisabled = usageBusy || usageCooldownUntil > Date.now();
  const status = eng.startup === "initialising" ? "INITIALISING" : eng.startup === "uncertain" ? "UNCERTAIN" : eng.startup === "starting" || eng.startup === "retrying" ? "SWITCHING" : eng.startup === "blocked" ? "BLOCKED" : eng.startup === "error" ? "ERROR" : consoleStatusWord(cortex.label, cortex.state);
  const statusTitle = eng.startup === "initialising" ? "Initialising Cortex" : eng.startup === "uncertain" ? (eng.startupDetail || "handshake submission uncertain") : (status === "ERROR" || status === "BLOCKED") && eng.startupDetail
    ? eng.startupDetail
    : status === "READY" && eng.startupUnconfirmed ? "ready (unconfirmed)" : undefined;
  const primaryTerminal = terminals[0] ?? null;
  const activeTerminal = terminals.find((t) => t.id === activeTerminalId) ?? primaryTerminal;
  // Freebuff and Copilot are the only engines whose instructions travel as a first message.
  const handshakeEngine = eng.engine === "freebuff" || eng.engine === "copilot";
  const handshakeUnconfirmed = handshakeEngine && eng.startup !== "initialising" && (eng.startup !== "ready" || !!eng.startupUnconfirmed);
  const resendInstructions = async () => {
    if (resendBusy) return;
    setResendBusy(true);
    try { await api.cortexResendHandshake?.(); } finally { setResendBusy(false); }
  };
  const resendWaitingResults = async () => {
    if (wakeResendBusy) return;
    setWakeResendBusy(true);
    try { await api.cortexResendWake?.(); } finally { setWakeResendBusy(false); }
  };

  useEffect(() => {
    const sync = () => setPinnedGauges(readPinnedGauges());
    window.addEventListener(GAUGE_PREF_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(GAUGE_PREF_EVENT, sync); window.removeEventListener("storage", sync); };
  }, []);

  useEffect(() => {
    const el = gaugeRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (!(width > 0)) return;
      setGaugeCapacity(Math.max(1, Math.min(9, Math.floor((Math.max(0, width) + 4) / 48))));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lastEngine = useRef(eng.engine);
  useEffect(() => {
    if (lastEngine.current === eng.engine) return;
    const from = lastEngine.current;
    lastEngine.current = eng.engine;
    const event: RecentEvent = { id: `engine:${Date.now()}`, type: "engine", at: Date.now(), title: `Engine switched ${from} → ${eng.engine}` };
    setRecentEvents((prev) => [event, ...prev].slice(0, 10));
  }, [eng.engine]);

  useEffect(() => {
    if (!exitNotice) return;
    const event: RecentEvent = {
      id: `exit:${exitNotice.at || exitNotice.reason}`, type: "exit",
      at: exitNotice.at ? Date.parse(exitNotice.at) || Date.now() : Date.now(),
      title: `Unexpected exit: ${exitNotice.reason}`,
    };
    setRecentEvents((prev) => prev.some((e) => e.id === event.id) ? prev : [event, ...prev].slice(0, 10));
  }, [exitNotice]);

  useEffect(() => {
    if (!usageCooldownUntil) return;
    const ms = Math.max(0, usageCooldownUntil - Date.now());
    const t = setTimeout(() => setUsageCooldownUntil(0), ms);
    return () => clearTimeout(t);
  }, [usageCooldownUntil]);

  useEffect(() => {
    let live = true;
    const accept = (next: AttentionSnapshot | null) => {
      if (!live || !next) return;
      setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous));
    };
    const off = api.on?.("attention:update", accept);
    if (typeof api.attentionGet === "function") {
      void api.attentionGet().then(accept).catch(() => { /* the next sync retries */ });
    }
    return () => { live = false; off?.(); };
  }, [api]);

  useEffect(() => {
    if (typeof api.attentionSync !== "function") return;
    let live = true;
    void api.attentionSync(attention)
      .then((next) => { if (live && next) setRemoteAttention((previous) => (next.revision >= previous.revision ? next : previous)); })
      .catch(() => { /* the next lifecycle change retries */ });
    return () => { live = false; };
  }, [api, attentionKey]);

  useEffect(() => {
    if (!projectPath) return;
    let live = true;
    setAllowed(null);
    const read = () => void Promise.resolve(api.allowedGet?.()).then((r) => {
      if (live && r && "entries" in r) setAllowed(r as AllowedCommandsInfo);
    }).catch(() => { /* Settings still reports the file error */ });
    read();
    // 3.1.6: re-read so an edit outside Settings shows in Attention within a minute.
    const timer = window.setInterval(read, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [api, projectPath]);

  useEffect(() => {
    const onResize = () => { if (window.innerHeight <= 900 || isConsoleDrawer(window.innerWidth)) setBottomOpen(false); };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const onResize = () => setDrawerMode(isConsoleDrawer(window.innerWidth));
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // A worker terminal opened elsewhere comes to the front; the Cortex CLI does not replace the chat.
  useEffect(() => { if (activeTerminalId && activeTerminalId !== primaryTerminal?.id) setConsolePanel("terminal"); }, [activeTerminalId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!statusOpen) return;
    const close = (e: MouseEvent) => { if (!statusRef.current?.contains(e.target as Node)) setStatusOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [statusOpen]);

  useEffect(() => {
    if (!projectOpen) return;
    const close = (e: MouseEvent) => { if (!projectRef.current?.contains(e.target as Node)) setProjectOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [projectOpen]);

  useEffect(() => {
    if (!onConsoleView) return;
    const host = shellRef.current;
    const terminalHasFocus = () => {
      const active = document.activeElement;
      const pane = host?.querySelector<HTMLElement>(".dash-console-pane:not([hidden])");
      return !!active && !!pane && pane.contains(active);
    };
    const emit = () => onConsoleView({
      tab: consolePanel, terminalId: consolePanel === "terminal" ? activeTerminal?.id ?? null : null,
      focused: terminalHasFocus(),
    });
    emit();
    const focusIn = (e: FocusEvent) => {
      const pane = host?.querySelector<HTMLElement>(".dash-console-pane:not([hidden])");
      if (pane?.contains(e.target as Node) && consolePanel === "terminal" && activeTerminal?.id === primaryTerminal?.id) onUnreadClear?.();
      emit();
    };
    const focusOut = () => setTimeout(emit, 0);
    host?.addEventListener("focusin", focusIn);
    host?.addEventListener("focusout", focusOut);
    return () => { host?.removeEventListener("focusin", focusIn); host?.removeEventListener("focusout", focusOut); };
  }, [consolePanel, activeTerminal?.id, primaryTerminal?.id, onConsoleView, onUnreadClear]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || (e.code !== "Backquote" && e.key !== "`" && e.key !== "~")) return;
      e.preventDefault();
      setConsolePanel("terminal");
      if (e.shiftKey) setConsoleFocus((v) => !v);
      if (activeTerminal?.id === primaryTerminal?.id) onUnreadClear?.();
      focusActiveTerminal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTerminal?.id, primaryTerminal?.id, onUnreadClear]);

  useEffect(() => () => splitterCleanup.current?.(), []);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const r = await api.planRead();
        if (!live) return;
        setPlanText(typeof r === "string" ? r : null);
        setPlanLoadedAt(Date.now());
      } catch { /* keep previous plan */ }
    };
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => { live = false; clearInterval(t); };
  }, [api, activeId]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await api.cliStatus(); if (live && Array.isArray(r)) setCli(r); } catch { /* version stays — */ }
    };
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await api.runStatus(); if (live) setRun(r && !("error" in r) ? r : null); } catch { /* no run */ }
    };
    void load();
    const t = setInterval(() => void load(), 5_000);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const openPanel = (p: PanelKind) => { if (p === "jobs") setJobsTab("jobs"); setDrawer(p); };
  const [localInputSignal, setLocalInputSignal] = useState(0);
  const reviews = useMemo(() => (taskList ?? []).filter((t) => t.status === "awaiting_review" && !t.archived), [taskList]);
  const nowStrip = nowLine({ eng, working: !!cortex.working, jobs, decisions, reviews, workers, run, now, planSteps: planForUser.length });
  const nowGo = () => {
    if (nowStrip.target === "input") setLocalInputSignal((n) => n + 1);
    else if (nowStrip.target === "jobs") openPanel("jobs");
    else if (nowStrip.target === "cortex") showConsolePanel("chat");
  };
  const openTerminal = (id?: string) => { setConsolePanel("terminal"); setStatusOpen(false); onOpenTerminal(id); };
  const selectTerminal = (id: string) => { onSelectTerminal(id); setConsolePanel("terminal"); setStatusOpen(false); if (id === primaryTerminal?.id) onUnreadClear?.(); };
  const showConsolePanel = (panel: ConsolePanel) => {
    setConsolePanel(panel); setStatusOpen(false);
    if (panel === "chat" || (panel === "terminal" && activeTerminal?.id === primaryTerminal?.id)) onUnreadClear?.();
  };
  const focusActiveTerminal = () => {
    requestAnimationFrame(() => {
      const host = shellRef.current;
      if (!host) return;
      const pane = host.querySelector<HTMLElement>(".dash-console-panes > .dash-console-pane:not([hidden])");
      const target = pane?.querySelector<HTMLElement>(".xterm-helper-textarea") ?? pane;
      target?.focus();
    });
  };
  const startHere = (id: string) => { setStartWorker(id); setDrawer("start"); };
  const openJob = (id: string) => { onOpenJob(id); setJobsTab("jobs"); setSelectedJobId(id); setSelectedTaskId(null); setDrawer("jobs"); };
  const openTasks = () => { setJobsTab("tasks"); setSelectedTaskId(null); setDrawer("jobs"); };
  const openTask = (id: string | null) => { setJobsTab("tasks"); setSelectedTaskId(id); setDrawer("jobs"); };
  const attentionAction = (item: ReturnType<typeof attentionItems>[number]) => {
    const action = item.action;
    if (action.target === "job" && action.jobId) { openJob(action.jobId); return; }
    if (action.target === "task" && action.taskId) { openTask(action.taskId); return; }
    if (action.target === "worker") { openPanel("workers"); return; }
    if (action.target === "usage") { openPanel("usage"); return; }
    if (action.target === "provider") { onSettings("providers"); return; }
    if (action.target === "setup") { onSettings(); return; }
    if (action.target === "allowed") { onSettings("cortex"); return; }
    if (action.target === "connector") { onSettings("cortex"); return; }
    if (action.target === "exit") { void (api.debugOpenExitLog ?? api.debugOpenFile)?.(); }
  };
  const acknowledgeAttention = (item: ReturnType<typeof attentionItems>[number]) => {
    if (typeof api.attentionAck !== "function") return;
    void api.attentionAck({ id: item.id, fingerprint: item.fingerprint }).then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  const acknowledgeAllAttention = (items: ReturnType<typeof attentionItems>) => {
    if (typeof api.attentionAckAll !== "function") return;
    void api.attentionAckAll(items.map((item) => ({ id: item.id, fingerprint: item.fingerprint }))).then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  const reactivateAttention = () => {
    if (typeof api.attentionReactivate !== "function") return;
    void api.attentionReactivate().then(acceptAttention).catch(() => { /* keep the current snapshot */ });
  };
  const failure = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (consoleFocus) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let width = consoleWidth;
    let height = consoleHeight;
    const move = (ev: PointerEvent) => {
      if (drawerMode) {
        height = Math.max(240, Math.min(maxConsoleHeight(window.innerHeight), consoleHeight + startY - ev.clientY));
        setConsoleHeight(height);
      } else {
        width = clampConsoleWidth(consoleWidth + startX - ev.clientX);
        setConsoleWidth(width);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      splitterCleanup.current = null;
      if (drawerMode) saveConsoleHeight(height); else saveConsoleWidth(width);
    };
    splitterCleanup.current = up;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (consoleFocus) return;
    const step = e.shiftKey ? 40 : 16;
    if (!drawerMode && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const next = clampConsoleWidth(consoleWidth + (e.key === "ArrowLeft" ? step : -step));
      setConsoleWidth(next); saveConsoleWidth(next);
    } else if (drawerMode && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      setConsoleHeight((h) => { const next = Math.max(240, Math.min(Math.round(window.innerHeight * 0.7), h + (e.key === "ArrowUp" ? step : -step))); saveConsoleHeight(next); return next; });
    }
  };
  const startAutopilot = async () => {
    if (runAction) return;
    if (run) { setActionNote("A run is already in progress."); return; }
    setRunAction(true); setActionNote(null);
    try {
      const r = await api.autopilotStart(runGoal.trim() || (plan?.current ? `Autopilot: ${plan.current}` : "Autopilot run"));
      if (r && "error" in r) { setActionNote(r.error); return; }
      setRunGoal("");
      const s = await api.runStatus();
      setRun(s && !("error" in s) ? s : null);
    } catch (e) { setActionNote(failure(e, "Could not start autopilot")); }
    finally { setRunAction(false); }
  };
  const stopAutopilot = async () => {
    if (runAction || !run) return;
    setRunAction(true); setActionNote(null);
    try {
      const r = await api.autopilotStop();
      if (r && "error" in r) { setActionNote(r.error); return; }
      setRun(null);
    } catch (e) { setActionNote(failure(e, "Could not stop autopilot")); }
    finally { setRunAction(false); }
  };
  const refreshUsage = async () => {
    if (usageDisabled) return;
    setUsageBusy(true); setActionNote(null);
    try {
      const r = await api.usageRefresh();
      if (r && "error" in r) { setActionNote(r.error); return; }
      const wait = r && "retryInMs" in r && typeof r.retryInMs === "number" ? Math.max(0, r.retryInMs) : 30_000;
      setUsageCooldownUntil(Date.now() + wait);
      if (r && "throttled" in r && r.throttled) setActionNote("Usage refresh is limited to once every 30 seconds.");
      else setActionNote("Usage collectors refreshed.");
    } catch (e) { setActionNote(failure(e, "Could not refresh usage")); }
    finally { setUsageBusy(false); }
  };
  const nav = NAV.map((item) => {
    if (item.id === "settings") return { ...item, action: () => onSettings() };
    if (item.id === "dashboard" || item.id === "brain") return { ...item, action: () => { setCenterTab("brain"); setDrawer(null); } };
    if (item.id === "jobs") return { ...item, action: openTasks };
    return { ...item, action: () => item.panel && openPanel(item.panel) };
  });
  const taskBadge = tasks ? tasks.summary.awaiting_review || tasks.summary.running || tasks.summary.blocked : 0;
  const filteredPanels = panels;
  const answerFromPalette = async (id: string, optionId: string) => {
    const r = await api.decisionAnswer?.(id, { optionId });
    if (r && "error" in r) setActionNote(r.error);
  };
  const commands: Command[] = [
    ...decisions.flatMap((d) => d.options.map((o) => ({
      id: `decide:${d.id}:${o.id}`, group: "Decide", label: `${d.id}: ${o.label}`,
      hint: `${d.recommended === o.id ? "Recommended · " : ""}${d.question}`, run: () => void answerFromPalette(d.id, o.id),
    }))),
    { id: "go:input", group: "Go", label: "Your input", hint: `${decisions.length + reviews.length} waiting`, run: () => setLocalInputSignal((n) => n + 1) },
    ...([["brain", "Brain View"], ["summary", "Summary"], ["memory", "Memory"], ["system", "System"], ["timeline", "Timeline"], ["flow", "Resource Flow"], ["models", "Model Comparison"]] as const).map(([id, label]) => ({ id: `tab:${id}`, group: "Go", label, run: () => setCenterTab(id) })),
    ...([["jobs", "Tasks / Jobs"], ["workers", "Workers"], ["usage", "Usage"], ["skills", "Skills & Tools"], ["plugins", "Plugins"]] as const).map(([id, label]) => ({ id: `panel:${id}`, group: "Open", label, run: () => openPanel(id) })),
    ...(["connections", "cortex", "providers", "editors", "remote", "about"] as const).map((s) => ({ id: `settings:${s}`, group: "Settings", label: s[0]!.toUpperCase() + s.slice(1), run: () => onSettings(s) })),
    run ? { id: "run:stop", group: "Autopilot", label: "Stop the run", hint: run.goal, run: () => void stopAutopilot() }
      : { id: "run:start", group: "Autopilot", label: "Start a run", hint: runGoal || plan?.current || "Autopilot run", run: () => void startAutopilot() },
    ...[...jobs].sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)).slice(0, 15).map((j) => ({
      id: `job:${j.id}`, group: "Job", label: jobTitle(j), hint: `${workers.find((w) => w.id === j.worker)?.label ?? j.worker} · ${j.state}`, run: () => openJob(j.id),
    })),
  ];

  return (
    <div className="dash" data-engine={eng.engine}>
      {titlebar}
      <CommandPalette commands={commands} />
      {error && <div className="dash-load-error" role="alert">{error}</div>}
      {eng.cortexDown && (
        <div className="dash-wake-banner is-critical" role="alert">
          <span>Cortex is not running. Pick an engine in the Cortex menu or restart the app.</span>
        </div>
      )}
      {eng.wakeBlocked && (
        <div className="dash-wake-banner" role="status">
          <span>Results waiting: answer Cortex's question, or send or clear the text in its composer.</span>
        </div>
      )}
      {eng.wakeNeedsInterrupt && !eng.wakeBlocked && (
        <div className="dash-wake-banner" role="status">
          <span>Cortex busy 30m, interrupt to deliver results?</span>
          <button type="button" className="dash-secondary-btn" onClick={() => void api.cortexInterruptWake?.()}>Interrupt</button>
        </div>
      )}
      {exitNotice && (
        <div className="dash-exit-banner" role="alert">
          <AlertTriangle size={14} />
          <span>Cortex closed unexpectedly{exitNotice.at ? ` at ${new Date(exitNotice.at).toLocaleString()}` : ""}: {exitNotice.reason}</span>
          <button type="button" className="dash-secondary-btn" onClick={() => void (api.debugOpenExitLog ?? api.debugOpenFile)?.()}>Open exit.log</button>
          {onExitDismiss && <button type="button" className="dash-icon-btn" aria-label="Dismiss exit notice" onClick={onExitDismiss}><X size={13} /></button>}
        </div>
      )}
      <header className="dash-top">
        <div className="dash-project" ref={projectRef}>
          <span className="dash-brand-mark"><Zap size={16} /></span>
          <div className="dash-project-copy">
            <span className="dash-eyebrow">Project</span>
            <strong title={active?.name}>{active?.name ?? "No project loaded"}</strong>
            <span className="dash-path truncate" title={projectPath}>{projectPath || "Choose a project to begin"}</span>
          </div>
          <button type="button" className="dash-project-select" aria-label="Project switcher" aria-haspopup="listbox" aria-expanded={projectOpen}
            title={active?.name ?? "Choose a project"} onClick={() => setProjectOpen((v) => !v)}><ChevronDown size={13} /></button>
          {projectOpen && (
            <div className="dash-project-menu" role="listbox" aria-label="Projects">
              {projects.length === 0 && <span className="dash-muted">No projects</span>}
              {projects.map((p) => (
                <button key={p.id} type="button" role="option" aria-selected={p.id === activeId}
                  onClick={() => { setProjectOpen(false); onLoad(p.id); }}>
                  <span>{p.name}</span><small>{nativePath(p.path)}</small>
                </button>
              ))}
            </div>
          )}
          <button type="button" className="dash-icon-btn" aria-label="Add project" title="Add project" onClick={onAdd}><Plus size={15} /></button>
        </div>
        <div ref={gaugeRef} className="dash-gauges" role="group" aria-label="Provider quota summary" style={{ gridTemplateColumns: `repeat(${visibleGauges.length + (hiddenGauges.length ? 1 : 0)}, minmax(44px, 1fr))` }}>
          {visibleGauges.map((g) => <GaugeRing key={g.id} g={g} />)}
          {hiddenGauges.length > 0 && (
            <div className="dash-gauge-more-wrap">
              <button type="button" className="dash-gauge-more" aria-label={`${hiddenGauges.length} more quota readings`} aria-expanded={gaugeOpen} onClick={() => setGaugeOpen((v) => !v)}>+{hiddenGauges.length}</button>
              {gaugeOpen && <div className="dash-gauge-pop" role="dialog" aria-label="More quota readings">
                {hiddenGauges.map((g) => <div key={g.id}><span>{g.label}</span><strong>{g.pctLeft === null ? "—" : `${Math.round(100 - g.pctLeft)}% used`}</strong></div>)}
              </div>}
            </div>
          )}
        </div>
        <div className="dash-input-cell">
          <InputCentre decisions={decisions} reviews={reviews} now={now}
            onAnswer={async (id, optionId, note, always) => {
              const r = await api.decisionAnswer?.(id, { optionId, ...(note ? { note } : {}), ...(always ? { always: true } : {}) });
              if (always) void api.decisionRules?.().then((x) => setRules(Array.isArray(x) ? x : []));
              return !r ? "Answer not saved" : "error" in r ? r.error : null;
            }}
            onAccept={async (task) => {
              const r = await api.taskAccept?.(task.id, task.warnings.length ? { note: "Accepted by the user from Your input after reading the result." } : {});
              onTasksRefresh?.();
              return !r ? "Accept not saved" : "error" in r ? r.error : null;
            }}
            onOpenTask={(id) => openTask(id)} openSignal={inputOpenSignal + localInputSignal} recent={recentDecisions}
            planSteps={planForUser} onOpenPlan={() => setPlanOpen(true)}
            onPlanReply={async (step, reply, mode) => {
              const r = await api.planReply?.({ step, ...(reply ? { reply } : {}), ...(mode ? { mode } : {}) });
              return !r ? "Not sent: this build cannot message Cortex" : "error" in r ? r.error : null;
            }}
            rules={rules} onRemoveRule={(tag) => { void api.decisionRuleRemove?.(tag).then((x) => setRules(Array.isArray(x) ? x : [])); }} />
        </div>
        <div className="dash-clock">
          <span>{day(clock)}</span>
          <strong>{hhmm(clock)}</strong>
        </div>
        <div className="dash-top-actions">
          <AttentionCentre snapshot={attentionSnapshot} now={now} onAction={attentionAction} onAcknowledge={acknowledgeAttention} onAcknowledgeAll={acknowledgeAllAttention} onReactivate={reactivateAttention} initialOpen={initialAttentionOpen} />
          <button type="button" className="dash-icon-btn" aria-label="Settings" title="Settings" onClick={() => onSettings()}><Settings size={15} /></button>
        </div>
      </header>

      <div
        className={`dash-body${consoleFocus ? " is-console-focus" : ""}${drawerMode ? " is-console-drawer" : ""}`}
        style={{ "--dash-console-w": `${consoleWidth}px`, "--dash-console-h": `${consoleHeight}px` } as CSSProperties}
      >
        <aside className="dash-sidebar" aria-label="Main navigation">
          <div className="dash-side-title"><span className="dash-eyebrow">Cortex</span><strong>Mission control</strong></div>
          <nav className="dash-nav" aria-label="Workspace sections">
            {nav.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === "brain" && centerTab === "brain" && !drawer;
              const badge = item.id === "jobs" ? taskBadge || activeJobs.length : 0;
              return <button key={item.id} type="button" className={`dash-nav-item${isActive ? " is-active" : ""}`} onClick={item.action} aria-current={isActive ? "page" : undefined} title={item.id === "dashboard" ? "Dashboard opens Brain View; a separate overview is not implemented yet." : item.id === "jobs" ? "Task-level outcomes and execution-level jobs" : undefined}><Icon size={16} /><span>{item.label}</span>{badge > 0 && <span className="dash-badge" title={item.id === "jobs" ? `${tasks?.summary.awaiting_review ?? 0} awaiting review` : undefined}>{badge}</span>}</button>;
            })}
          </nav>
          <section className="dash-autopilot" aria-label="Autopilot">
            <header><div><span className="dash-eyebrow">Autopilot</span><strong>{run ? `Running ${elapsed(now - run.startedAt)} / 2h` : "Standby"}</strong></div></header>
            {run && <p className="dash-autopilot-run-goal" title={run.goal}>{run.goal}</p>}
            {!run && <input className="dash-autopilot-goal" aria-label="Autopilot goal" placeholder={plan?.current ? "Goal (or use plan step)" : "Goal for this run"} title={plan?.current ? `Empty uses the current plan step: ${plan.current}` : "With no goal and no plan step, Cortex pauses and asks you"} maxLength={500} value={runGoal} onChange={(e) => setRunGoal(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void startAutopilot(); }} />}
            <div className="dash-autopilot-actions"><button type="button" className="dash-primary-btn" disabled={!!run || runAction} onClick={() => void startAutopilot()} title={run ? "A run is already in progress" : "Start an autopilot run"}><Play size={12} /> Start</button><button type="button" className="dash-secondary-btn" disabled={!run || runAction} onClick={() => void stopAutopilot()} title={run ? "Stop and end the current run" : "No active run"}><Square size={11} /> Stop</button></div>
            {actionNote && <p className="dash-action-note" role="status">{actionNote}</p>}
          </section>
          <section className="dash-quick" aria-label="Quick actions">
            <span className="dash-eyebrow">Quick actions</span>
            <div className="dash-quick-grid">
              <button type="button" aria-label="New job" title="New job" onClick={() => setDrawer("start")}><Plus size={15} /><small>Job</small></button>
              <button type="button" aria-label="Cortex terminal" title="Cortex terminal" onClick={() => openTerminal()}><TerminalSquare size={15} /><small>Cortex</small></button>
              <button type="button" aria-label="View plan.md" title={planText ? "View plan.md" : "No plan.md found"} onClick={() => setPlanOpen(true)} disabled={!plan && !planText}><FileText size={15} /><small>Plan</small></button>
              <button type="button" aria-label="Refresh usage" title={usageDisabled ? "Usage refresh is available once every 30 seconds" : "Refresh the existing usage collectors"} onClick={() => void refreshUsage()} disabled={usageDisabled}><RefreshCw size={15} className={usageBusy ? "dash-spin" : undefined} /><small>Usage</small></button>
              <button type="button" aria-label="Home Assistant" title="Home Assistant" onClick={() => onSettings()}><Sparkles size={15} /><small>Home</small></button>
              <button type="button" aria-label="Capture screen" title="Screen capture is available to Cortex as an MCP tool, not as a renderer IPC" disabled><Camera size={15} /><small>Capture</small></button>
            </div>
          </section>
          <TaskPulse summary={tasks?.summary} onOpen={openTasks} />
          <SidebarRecent items={sidebarRecent} now={now} onOpenJob={openJob} />
        </aside>

        <main className="dash-centre">
          <div className="dash-centre-head">
            <div className="dash-tabs" role="tablist" aria-label="Brain and reports">
              {([["brain", "Brain View", "Brain"], ["summary", "Summary", "Summary"], ["memory", "Memory", "Memory"], ["system", "System", "System"], ["timeline", "Timeline", "Timeline"], ["flow", "Resource Flow", "Flow"], ["models", "Model Comparison", "Models"]] as const).map(([id, label, short]) => (
                <button type="button" key={id} role="tab" aria-label={label} aria-selected={centerTab === id} className={`dash-tab${centerTab === id ? " is-active" : ""}`} onClick={() => setCenterTab(id)}>
                  <span className="dash-tab-long" aria-hidden="true">{label}</span><span className="dash-tab-short" aria-hidden="true">{short}</span>
                </button>
              ))}
            </div>
            <button type="button" className={`dash-now is-${nowStrip.tone}`} aria-live="polite" aria-label={`Now: ${nowStrip.text}`} disabled={!nowStrip.target} onClick={nowGo}>
              <i aria-hidden="true" /><span className="truncate">{nowStrip.text}</span>
            </button>
          </div>
          <div className="dash-centre-body">
            <PanelBoundary key={centerTab} name={centerTab === "brain" ? "Brain View" : centerTab === "summary" ? "Summary" : centerTab === "memory" ? "Memory" : centerTab === "system" ? "System" : centerTab === "timeline" ? "Timeline" : centerTab === "flow" ? "Resource Flow" : "Model Comparison"}>
            {centerTab === "brain" && <BrainView model={model} core={{ engine: eng.engine === "claude" ? "Claude" : eng.engine === "claude-sonnet" ? "Sonnet" : eng.engine === "freebuff" ? "Freebuff" : eng.engine === "codex" ? "Codex" : "Copilot", model: model.engines.find((n) => n.active)?.model ?? "—", status, working: !!cortex.working, contextTokens: eng.contextTokens ?? null }} now={now} reducedMotion={reducedMotion} onStartJob={startHere} onTerminal={openTerminal} onOpenJob={openJob} onOpenCortex={() => showConsolePanel("chat")} ping={chatPing} jobs={jobs} subagents={eng.subagents ?? []} />}
            {centerTab === "summary" && <SummaryView api={api} activeId={activeId ?? null} planText={planText} jobs={jobs} decisions={decisions} recentDecisions={recentDecisions} workers={workers} userName={userName} run={run} onOpenJob={openJob} onOpenInput={() => setLocalInputSignal((n) => n + 1)} />}
            {centerTab === "memory" && <MemoryView api={api} activeId={activeId ?? null} recentDecisions={recentDecisions} />}
            {centerTab === "system" && <SystemView api={api} telemetry={telemetry} />}
            {centerTab === "timeline" && <Timeline jobs={jobs} workers={workers} now={now} onOpenJob={openJob} />}
            {centerTab === "flow" && <ResourceFlow telemetry={telemetry} jobs={jobs} workers={workers} snaps={snaps} now={now} onOpenWorker={(id) => { onOpenWorkerJobs?.(id); openPanel("jobs"); }} />}
            {centerTab === "models" && <ModelComparison jobs={jobs} workers={workers} now={now} />}
            </PanelBoundary>
          </div>
        </main>

        <div
          className="dash-splitter" role="separator" tabIndex={0} aria-label="Resize Cortex console"
          aria-orientation={drawerMode ? "horizontal" : "vertical"} aria-valuemin={drawerMode ? 240 : CONSOLE_MIN}
          aria-valuemax={drawerMode ? maxConsoleHeight(typeof window === "undefined" ? 1000 : window.innerHeight) : CONSOLE_MAX}
          aria-valuenow={drawerMode ? consoleHeight : consoleWidth} title={drawerMode ? "Drag to resize the console drawer" : "Drag to resize the Cortex column"}
          onPointerDown={startResize} onKeyDown={resizeKey}
        ><i /></div>

        <aside ref={shellRef} className="dash-console-shell" aria-label="Cortex console">
          <div className="dash-console-top" ref={statusRef}>
            <button type="button" className="dash-console-head" aria-label="Cortex status details" aria-expanded={statusOpen} onClick={() => setStatusOpen((v) => !v)}>
              <ProviderBadge id={eng.engine} size={26} />
              <span className="dash-console-engine"><strong>{eng.engine === "claude" ? "Claude" : eng.engine === "claude-sonnet" ? "Sonnet" : eng.engine === "freebuff" ? "Freebuff" : eng.engine === "codex" ? "Codex" : "Copilot"}</strong><span className="truncate">{summary.model}</span></span>
              <StatusPill value={status} title={statusTitle} tone={status === "READY" ? "ready" : status === "DELEGATING" ? "delegating" : status === "BLOCKED" || status === "UNCERTAIN" ? "blocked" : "switching"} />
              <span className="dash-console-count" title={`${summary.active} active jobs`}>{summary.active}</span>
              <i className={`dash-ha-dot ${summary.ha === "connected" ? "is-on" : ""}`} title={`Home Assistant ${summary.ha === "not-configured" ? "not configured" : summary.ha}`} />
              <ChevronDown size={13} className={`dash-console-chevron${statusOpen ? " is-open" : ""}`} />
            </button>
            {eng.opusMeter && (
              <div className="dash-opus-meter" title="Cortex API calls this session and the tokens they re-read. Every call re-reads the whole context.">
                <span>Cortex {eng.opusMeter.calls} calls · {(eng.opusMeter.cacheRead / 1e6).toFixed(1)}M read{eng.contextTokens ? ` · ${Math.round(eng.contextTokens / 1000)}k context` : ""}{(billing && String(eng.engine).startsWith("claude")) || (codexBilling && eng.engine === "codex") ? <span title="A key is saved in Settings, Providers. Claude Code and Codex may still use your subscription login if they were told not to use the key; the key is billed per token only when they use it.">{` · ${billing && String(eng.engine).startsWith("claude") ? billing : "API key"} saved`}</span> : null}</span>
              </div>
            )}
            {(eng.contextTokens ?? 0) >= 150000 && eng.compact === false && (
              <div className="dash-wake-waiting" role="status" title="Every Cortex turn carries this context. Type /compact in Cortex when no jobs are running.">
                <span>Context {Math.round((eng.contextTokens ?? 0) / 1000)}k: /compact when idle</span>
              </div>
            )}
            {eng.wakeStalled && (
              <div className="dash-wake-waiting" role="status" title="The wake text is still in Cortex's composer">
                <span>Results waiting: press Enter or</span>
                <button type="button" className="dash-resend" disabled={wakeResendBusy} onClick={() => void resendWaitingResults()} title="Send Enter to the unchanged wake draft">
                  {wakeResendBusy ? "Sending…" : "Re-send"}
                </button>
              </div>
            )}
            {handshakeUnconfirmed && (
              <button type="button" className="dash-resend" disabled={resendBusy} onClick={() => void resendInstructions()} title="Queue the Cortex instructions again at the next idle input box">
                {resendBusy ? "Sending…" : "Re-send instructions"}
              </button>
            )}
            {consoleFocus && <button type="button" className="dash-console-restore" aria-label="Restore brain view" title="Restore brain view" onClick={() => setConsoleFocus(false)}><PanelRightOpen size={14} /><span>Restore</span></button>}
            {statusOpen && (
              <div className="dash-console-pop" role="dialog" aria-label="Cortex status and plan">
                <header><span className="dash-eyebrow">Cortex status</span><StatusPill value={status} title={statusTitle} tone={status === "READY" ? "ready" : status === "DELEGATING" ? "delegating" : status === "BLOCKED" || status === "UNCERTAIN" ? "blocked" : "switching"} /></header>
                <p className="dash-summary">{eng.startup === "initialising" ? "Initialising Cortex. The handshake was accepted; waiting for confirmation." : eng.startup === "uncertain" ? "Cortex handshake submission is uncertain. It retries only an unchanged idle draft." : summary.state === "delegating" ? "Cortex delegated work and is resting until reports arrive." : summary.state === "working" ? "Cortex is working in its terminal." : summary.state === "starting" ? "Cortex terminal is starting." : summary.state === "error" ? "Cortex terminal reported an error." : "Cortex is ready. No work is running."}</p>
                <div className="dash-engine-pick">
                  <label>Engine <span className="dash-select-wrap"><select aria-label="Cortex engine" value={eng.engine} onChange={(e) => { const next = e.target.value as typeof eng.engine; void Promise.resolve(api.cortexSetEngine(next)).catch(() => {}); }}>
                    <option value="claude">Claude Opus</option><option value="claude-sonnet">Claude Sonnet</option><option value="copilot">Copilot</option><option value="freebuff">Freebuff</option><option value="codex">Codex</option>
                  </select><ChevronDown size={12} /></span></label>
                  <span className="dash-muted">{eng.auto ? "auto-switch on" : "auto-switch off"}{eng.lastSwitch ? ` · switched from ${eng.lastSwitch.from} ${agoShort(now - eng.lastSwitch.at)} ago (${eng.lastSwitch.why})` : ""}</span>
                </div>
                <dl className="dash-kv">
                  <div><dt>Active jobs</dt><dd>{summary.active}</dd></div>
                  <div><dt>Plan read</dt><dd>{planLoadedAt ? agoShort(now - planLoadedAt) : "—"}</dd></div>
                  <div><dt>Home Assistant</dt><dd>{summary.ha === "not-configured" ? "—" : summary.ha}</dd></div>
                  <div><dt>Attention</dt><dd className={attention.length ? "dash-warn-text" : ""}>{attention.length ? `${attention.length} current` : "None"}</dd></div>
                </dl>
                {summary.plan ? <p className="dash-plan-peek"><span className="dash-eyebrow">Plan</span>{plain(summary.plan.current, 160) || summary.plan.current}{summary.plan.next && <span>next: {plain(summary.plan.next, 160) || summary.plan.next}</span>}</p> : <p className="dash-muted">No plan.md for this project.</p>}
                <button type="button" className="dash-secondary-btn dash-wide-btn" onClick={() => setPlanOpen(true)} disabled={!planText}>Open full plan.md</button>
              </div>
            )}
          </div>

          <div className="dash-console-tabs" role="tablist" aria-label="Cortex console tabs">
            <span className={`dash-console-tab-wrap${consolePanel === "chat" ? " is-active" : ""}`}>
              <button type="button" role="tab" aria-selected={consolePanel === "chat"} aria-label={cortexUnread ? "Cortex, new output" : "Cortex"} className="dash-console-tab" onClick={() => showConsolePanel("chat")}>
                Cortex{cortexUnread && <i className="dash-unread" title="New Cortex output" />}
              </button>
            </span>
            {terminals.map((t, i) => (
              <span key={t.id} className={`dash-console-tab-wrap${consolePanel === "terminal" && activeTerminal?.id === t.id ? " is-active" : ""}`}>
                <button type="button" role="tab" aria-selected={consolePanel === "terminal" && activeTerminal?.id === t.id} aria-label={i === 0 ? "CLI" : undefined} title={i === 0 ? "The raw Cortex terminal" : undefined} className="dash-console-tab" onClick={() => selectTerminal(t.id)}>
                  {i === 0 ? "CLI" : t.label}
                </button>
                {t.closable && <button type="button" className="dash-console-tab-close" aria-label={`Close ${t.label} terminal`} title="Close tab (the terminal keeps running)" onClick={() => onCloseTerminal?.(t.id)}><X size={11} /></button>}
              </span>
            ))}
            <button type="button" role="tab" aria-selected={consolePanel === "jobs"} className="dash-console-tab" onClick={() => showConsolePanel("jobs")}>Jobs{activeJobs.length ? <span className="dash-tab-count">{activeJobs.length}</span> : null}</button>
            <button type="button" role="tab" aria-selected={consolePanel === "activity"} className="dash-console-tab" onClick={() => showConsolePanel("activity")}>Activity</button>
          </div>

          <div className="dash-console-body">
            <div className="dash-console-panes" hidden={consolePanel !== "terminal"}>
              {terminals.length === 0 && <div className="dash-console-empty"><TerminalSquare size={26} /><strong>No terminal yet</strong><span>Load a project to start the Cortex terminal.</span></div>}
              {terminals.map((t) => (
                <div key={t.id} className="dash-console-pane" hidden={consolePanel !== "terminal" || activeTerminal?.id !== t.id} role="tabpanel" aria-label={`${t.label} console`}>
                  <TerminalVisibilityContext.Provider value={consolePanel === "terminal" && activeTerminal?.id === t.id}>{t.content}</TerminalVisibilityContext.Provider>
                </div>
              ))}
            </div>
            {consolePanel === "chat" && <div className="dash-console-panel is-chat" role="tabpanel" aria-label="Cortex chat"><ChatView api={api} active userName={userName} busy={!!cortex.working} engine={eng.engine} paneId={primaryTerminal?.id ?? null} onSent={() => setChatPing((n) => n + 1)} onTerminal={() => selectTerminal(primaryTerminal?.id ?? "")} jobs={jobs} decisions={decisions} onOpenJob={openJob} onAnswer={(id, optionId) => api.decisionAnswer?.(id, { optionId })} tokens={eng.contextTokens} compactAt={eng.compactAt} onOpenSummary={() => setCenterTab("summary")} projectRoot={projectPath || null} /></div>}
            {consolePanel === "jobs" && <div className="dash-console-panel" role="tabpanel" aria-label="Active Jobs"><ActiveJobs jobs={jobs} workers={workers} now={now} onOpenJob={openJob} /></div>}
            {consolePanel === "activity" && <div className="dash-console-panel" role="tabpanel" aria-label="Recent Activity"><RecentActivity activity={activity} now={now} onOpenJob={openJob} /></div>}
          </div>
        </aside>
      </div>

      <footer className={`dash-bottom ${bottomOpen ? "is-open" : "is-collapsed"}`}>
        <RuntimeBar telemetry={telemetry} activeJobs={activeJobs.length} open={runtimeOpen} onOpen={() => setRuntimeOpen(true)} bottomOpen={bottomOpen} onToggleBottom={() => setBottomOpen((v) => !v)} />
        {bottomOpen && <div className="dash-bottom-grid">
        <section className="dash-card dash-sys" aria-label="Runtime overview">
          <header className="dash-panel-head"><div><span className="dash-eyebrow">Runtime</span><h2>System Overview</h2></div><ShieldCheck size={15} /></header>
          <div className="dash-sys-grid">
            <div title={telemetry?.system.cpu.reason || "System CPU"}><Cpu size={14} /><span>CPU</span><strong>{runtimeCpu === null ? "Unavailable" : `${Math.round(runtimeCpu)}%`}</strong></div>
            <div title={runtimeMemory?.reason || "Physical memory"}><MemoryStick size={14} /><span>RAM</span><strong>{runtimeRam ?? "Unavailable"}</strong></div>
            <div title={telemetry?.gpu.utilization.reason || "Live GPU utilisation"}><Gauge size={14} /><span>GPU</span><strong>{runtimeGpu === null ? "Unavailable" : `${Math.round(runtimeGpu)}%`}</strong></div>
            <div title={telemetry?.gpu.dedicatedUsed.reason || "Dedicated VRAM"}><HardDrive size={14} /><span>VRAM</span><strong>{runtimeVram ?? "Unavailable"}</strong></div>
            <div title={telemetry?.system.disk.reason || "Project drive free space"}><HardDrive size={14} /><span>Disk</span><strong>{runtimeDisk ?? "Unavailable"}</strong></div>
            <div title="Jobs ending in error or timeout today"><AlertTriangle size={14} /><span>Job errors</span><strong className={system.errorsToday ? "dash-warn-text" : ""}>{system.errorsToday}</strong></div>
          </div>
        </section>

        <section className="dash-card dash-tokens" aria-label="Token usage today">
          <header className="dash-panel-head"><div><span className="dash-eyebrow">Recorded job.usage</span><h2>{tokenDay === "Today" ? "Token Usage Today" : `Token Usage · ${tokenDay}`}</h2></div><span className="dash-muted">{hasTokenUsage ? `${tokenTotal.toLocaleString()} tokens` : "—"}</span></header>
          {tokens.length === 0 ? <p className="dash-muted" title="No job.usage token counts were recorded today">No token counts recorded today.</p> : <div className="dash-token-bars">{tokens.map((t) => <div key={t.worker} className="dash-token-row"><span>{workerName(t.worker)}</span><span className="dash-token-track"><span style={{ width: `${(t.total / maxToken) * 100}%` }} /></span><strong>{t.total.toLocaleString()}</strong></div>)}</div>}
        </section>

        {plan && plan.total > 0 ? (
          <section className="dash-card dash-plan-card" aria-label="Plan">
            <header className="dash-panel-head"><div><span className="dash-eyebrow">.cortex/plan.md</span><h2>Plan</h2></div><button type="button" className="dash-input-link" onClick={() => setPlanOpen(true)} title="Open the full plan">{plan.done} of {plan.total} done · open</button></header>
            <span className="dash-plan-bar" role="progressbar" aria-label="Plan progress" aria-valuemin={0} aria-valuemax={plan.total} aria-valuenow={plan.done}><span style={{ width: `${(plan.done / plan.total) * 100}%` }} /></span>
            <ul className="dash-plan-list">
              {planRows(planText).filter((r) => !r.done).slice(0, 3).map((r, i) => (
                <li key={`${i}-${r.text}`} className={i === 0 ? "is-current" : ""}><i aria-hidden="true" /><span className="truncate" title={r.text}>{plain(r.text, 160) || r.text}</span></li>
              ))}
            </ul>
          </section>
        ) : (
          <section className="dash-card dash-tips" aria-label="Tips">
            <header className="dash-panel-head"><div><span className="dash-eyebrow">Local</span><h2>Tips</h2></div><Sparkles size={15} /></header>
            <p>{tip}</p>
          </section>
        )}
        </div>}
      </footer>

      {runtimeOpen && <RuntimeDetails telemetry={telemetry} onClose={() => setRuntimeOpen(false)} />}

      {drawer && (
        <div className="dash-overlay" role="dialog" aria-modal="true" aria-label={`${drawer === "start" ? "New job" : drawer === "workers" ? "Workers" : drawer === "jobs" ? "Tasks and Jobs" : drawer === "usage" ? "Usage" : drawer === "skills" ? "Skills and Tools" : drawer === "plugins" ? "Plugins" : "Memory"} panel`} onMouseDown={(e) => { if (e.target === e.currentTarget) setDrawer(null); }}>
          <aside className={`dash-drawer${drawer === "jobs" ? " is-jobs" : ""}`}>
            <header className="dash-drawer-head"><div><span className="dash-eyebrow">Workspace</span><h2>{drawer === "start" ? "New job" : drawer === "jobs" ? "Tasks / Jobs" : drawer === "skills" ? "Skills & Tools" : drawer.charAt(0).toUpperCase() + drawer.slice(1)}</h2></div><button type="button" className="dash-icon-btn" aria-label="Close panel" onClick={() => setDrawer(null)}><X size={17} /></button></header>
            {drawer === "start"
              ? <JobComposer workers={workers} api={api} now={now} freebuff={freebuff} initialWorker={startWorker} onStarted={(id) => { setDrawer("jobs"); setJobsTab("jobs"); setSelectedJobId(id); onOpenJob(id); }} />
              : drawer === "jobs"
                ? <div className="dash-panel-content"><TasksJobsPanel api={api} snapshot={tasks} jobs={jobs} workers={workers} now={now}
                  tab={jobsTab} onTab={(next) => { setJobsTab(next); if (next === "tasks") setSelectedJobId(null); }}
                  selectedTaskId={selectedTaskId} onSelectTask={setSelectedTaskId}
                  selectedJobId={selectedJobId} onSelectJob={setSelectedJobId}
                  onOpenJobOutput={(id) => { setJobsTab("jobs"); setSelectedJobId(id); }}
                  onRefresh={() => onTasksRefresh?.()} /></div>
                : <div className="dash-panel-content">{filteredPanels[drawer as PanelKind] ?? <p className="dash-muted">No data in this panel.</p>}</div>}
          </aside>
        </div>
      )}

      {planOpen && (
        <div className="dash-overlay" role="dialog" aria-modal="true" aria-label="plan.md">
          <aside className="dash-drawer dash-plan-drawer">
            <header className="dash-drawer-head"><div><span className="dash-eyebrow">Read only</span><h2>plan.md</h2></div><button type="button" className="dash-icon-btn" aria-label="Close plan" onClick={() => setPlanOpen(false)}><X size={17} /></button></header>
            {planText ? <pre className="dash-plan-text">{planText}</pre> : <p className="dash-muted">No .cortex/plan.md was found for this project.</p>}
          </aside>
        </div>
      )}
    </div>
  );
}

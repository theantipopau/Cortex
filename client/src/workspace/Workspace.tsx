import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../overlay/overlay.css";
import { ago, rowsFrom } from "../overlay/shared";
import { pickFreebuff } from "../overlay/panels/UsageBar";
import { Ticker } from "../overlay/panels/Ticker";
import type { Snapshot } from "../overlay/types";
import type { CortexEngine, DelegateAttempt, EngineInfo, ExitNotice, Job, OverlayApi, PaneInfo, Project, PtyState, TaskSnapshot, TelemetrySnapshot, WallConfig, WallStatus, WorkerInfo } from "./api";
import { Brain } from "./brain/Brain";
import { brainQuota } from "./brain/quota";
import { cortexActivity } from "./cortexActivity";
import { AskCortex } from "./AskCortex";
import { noticeEvent, useVoice } from "./useVoice";
import { createActivity, useActivity } from "./brain/activity";
import { bestStatus, workerStatus } from "./brain/status";
import { Autopilot } from "./Autopilot";
import { CortexMark } from "./CortexMark";
import { MemoryTab, PluginsTab, SkillsTab } from "./Inventory";
import { JobsPanel } from "./Jobs";
import { JobComposer } from "./JobComposer";
import { Layout } from "./Layout";
import { Dashboard, type ConsoleView } from "./dashboard/Dashboard";
import { setProviderCatalog } from "./dashboard/model";
import { GAUGE_PREF_EVENT } from "./dashboard/gauge-prefs";
import { ProjectBar } from "./ProjectBar";
import { SettingsDialog, type SectionId } from "./Settings";
import { SidePanel, type SideTab } from "./SidePanel";
import { StatusStrip, type ItemState, type StripItem } from "./StatusStrip";
import { TerminalPane } from "./TerminalPane";
import { UsageTab } from "./UsageTab";
import { TitleBar } from "./TitleBar";
import { WorkerCard } from "./WorkerCard";
import { WorkerUpdates } from "./WorkerUpdates";
import "./workspace.css";
import { FirstRun } from "./FirstRun";
import type { SetupState } from "./api";

const list = <T,>(v: T[] | { error: string } | null): T[] => (Array.isArray(v) ? v : []);
const isDead = (s?: string) => s === "exited" || s === "error";
const FINAL = new Set(["done", "no_changes", "no_output", "error", "timeout", "cancelled"]);
const MAX_BUF = 1 << 20; // chars of buffered output per pane
const ENGINE_MODEL = { "claude-fable": "Fable 5.2", claude: "Opus 5.5", "claude-sonnet": "Sonnet 5.5", codex: "GPT-5.6 Terra", copilot: "Sonnet 5.5 via Copilot", freebuff: "DeepSeek V4.1 Flash" } as const;
const CONN: ItemState[] = ["connected", "unreachable", "unauthorized", "not-configured", "loading", "off"];
const PROJECT_KEY = "cortex.project";
const EMPTY_WALL_CONFIG: WallConfig = { displayId: "", textScale: 1 };

function WallNotice({ status, onReopen, onDismiss }: { status: WallStatus; onReopen: () => void; onDismiss: () => void }) {
  if (!status.notice) return null;
  return (
    <div className="ws-wall-notice" role="status" aria-live="polite">
      <span>{status.notice}</span>
      {status.canReopen && <button type="button" onClick={onReopen}>Reopen wall</button>}
      <button type="button" aria-label="Dismiss wall notice" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

const TOAST_MS = 6000;
interface Toast { id: number; jobId?: string; text: string }

export function Workspace({ api }: { api: OverlayApi }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [panes, setPanes] = useState<PaneInfo[]>([]);
  const [states, setStates] = useState<Record<string, PtyState>>({});
  const [sideTab, setSideTab] = useState<SideTab>("workers");
  const [snaps, setSnaps] = useState<Record<string, Snapshot>>(() => {
    const initial = api.initialSnapshots;
    return Array.isArray(initial) ? Object.fromEntries(initial.filter((s) => s && typeof s.source === "string").map((s) => [s.source, s])) : {};
  });
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [tasks, setTasks] = useState<TaskSnapshot | null>(null);
  const [delegates, setDelegates] = useState<DelegateAttempt[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [err, setErr] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [openJob, setOpenJob] = useState<string | null>(null);
  const [jobFilter, setJobFilter] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [inputSignal, setInputSignal] = useState(0); // a decision toast opens Your input
  const jobSeen = useRef(new Map<string, string>()); // job id -> last state, to toast only on a live -> final change
  const toastSeq = useRef(0);
  const labelRef = useRef<(id: string) => string>((id) => id);
  const [loadId, setLoadId] = useState(0);
  const seq = useRef(0);
  const bufs = useRef(new Map<string, string>());
  const activity = useMemo(() => createActivity(), []);
  const act = useActivity(activity);
  const [cortexFocus, setCortexFocus] = useState(0);
  const [eng, setEng] = useState<EngineInfo>({ engine: "claude", auto: false, suggest: null });
  const [exitNotice, setExitNotice] = useState<ExitNotice | null>(null);
  const [engKey, setEngKey] = useState(0);
  const engRef = useRef<CortexEngine>("claude");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  const voice = useVoice(api, (text) => {
    const t: Toast = { id: ++toastSeq.current, text };
    setToasts((p) => [...p, t]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== t.id)), TOAST_MS);
  });
  const askCortex = <AskCortex chat={voice.chat} asking={voice.asking} listening={voice.listeningFor === "ask"} onAsk={(q) => void voice.ask(q)} onMic={voice.toggleAsk} />;
  const announceRef = useRef(voice.announce);
  announceRef.current = voice.announce;
  useEffect(() => { const t = setTimeout(() => void announceRef.current("session.start"), 1500); return () => clearTimeout(t); }, []);
  const openSettings = (section?: SectionId) => { setSettingsSection(section); setSettingsOpen(true); };
  // Registry providers (API workers) for badges, gauges and the Brain; loaded once per window.
  const [, setCatalogLoaded] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.apiWorkerCatalog?.()).then((c) => {
      if (!live || !Array.isArray(c)) return;
      setProviderCatalog(c);
      setCatalogLoaded((n) => n + 1);
      window.dispatchEvent(new Event(GAUGE_PREF_EVENT));
    }).catch(() => {});
    return () => { live = false; };
  }, [api]);
  const [setupState, setSetupState] = useState<SetupState | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.setupState?.()).then((r) => {
      if (live && r && "needed" in r) setSetupState(r);
    }).catch(() => {});
    return () => { live = false; };
  }, [api]);
  const [classic] = useState(() => { try { return localStorage.getItem("cortex.classic") === "1"; } catch { return false; } });
  const [terminalPanes, setTerminalPanes] = useState<PaneInfo[]>([]);
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null);
  const [cortexUnread, setCortexUnread] = useState(false);
  const consoleView = useRef<ConsoleView>({ tab: "terminal", terminalId: null, focused: false });
  const advisorPaneRef = useRef<string | null>(null);

  const [wallStatus, setWallStatus] = useState<WallStatus | null>(null);
  const [wallConfig, setWallConfig] = useState<WallConfig>(EMPTY_WALL_CONFIG);
  const openWall = useCallback(async () => {
    try {
      const next = await api.wallOpen?.(wallConfig.displayId || undefined);
      if (next) setWallStatus(next);
    } catch { setErr("could not open the wall display"); }
  }, [api, wallConfig.displayId]);
  const setWallDisplay = useCallback(async (id: string) => {
    try {
      const next = await api.wallSetDisplay?.(id);
      if (next) setWallConfig(next);
    } catch { setErr("could not save the wall display"); }
  }, [api]);
  const setWallScale = useCallback(async (scale: number) => {
    try {
      const next = await api.wallSetTextScale?.(scale);
      if (next) setWallConfig(next);
    } catch { setErr("could not save the wall text scale"); }
  }, [api]);
  const dismissWallNotice = useCallback(async () => {
    try {
      const next = await api.wallDismissNotice?.();
      if (next) setWallStatus(next);
    } catch { /* the next status event retries the display */ }
  }, [api]);
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.wallStatus?.()).then((next) => { if (live && next) setWallStatus(next); }).catch(() => {});
    void Promise.resolve(api.wallConfig?.()).then((next) => { if (live && next) setWallConfig(next); }).catch(() => {});
    const offWall = api.on("wall:status", (next) => { if (next) setWallStatus(next); });
    return () => { live = false; offWall(); };
  }, [api]);

  const refresh = useCallback(async () => setProjects(list(await api.projectList())), [api]);
  const refreshTasks = useCallback(async () => {
    try {
      const r = await api.tasksList?.();
      if (r && !("error" in r)) setTasks(r);
    } catch { /* the next tasks:update retries */ }
  }, [api]);


  useEffect(() => {
    void refresh();
    const readWorkers = async () => { try { setWorkers(list(await api.workersList())); } catch { /* strip falls back to defaults */ } };
    void readWorkers();
    // Connector reachability and probe reasons change after a project loads,
    // an editor starts, or a config is repaired.
    const workerTimer = setInterval(() => void readWorkers(), 15_000);
    // re-attach after a renderer reload: main keeps the session and its ptys alive
    void (async () => {
      const mine = seq.current;
      let cur;
      try { cur = await api.sessionCurrent(); } catch { setSessionChecked(true); return; }
      if (!cur || "error" in cur || mine !== seq.current) { setSessionChecked(true); return; }
      const st: Record<string, PtyState> = {};
      for (const p of cur.panes) {
        if (p.state) st[p.paneId] = p.state;
        try {
          const r = await api.ptyRead(p.paneId, 0);
          if (r && "text" in r) bufs.current.set(p.paneId, r.text.length > MAX_BUF ? r.text.slice(r.text.length - MAX_BUF) : r.text);
        } catch { /* pane starts empty */ }
      }
      if (mine !== seq.current) return;
      setStates(st);
      setPanes(cur.panes);
      setActiveId(cur.project.id);
      setLoadId(++seq.current);
      setSessionChecked(true);
    })();
    void (async () => { try { const r = await api.jobsList(); if (Array.isArray(r)) { r.forEach((j) => jobSeen.current.set(j.id, j.state)); setJobs(Object.fromEntries(r.map((j) => [j.id, j]))); } } catch { /* no jobs yet */ } })();
    void refreshTasks();
    void (async () => { try { const r = await api.delegatesList?.(); if (Array.isArray(r)) setDelegates(r.slice(-20)); } catch { /* no delegate history yet */ } })();
    // subscribed for the whole Workspace lifetime so output before a pane mounts is not lost
    const offData = api.on("pty:data", (e) => {
      const b = (bufs.current.get(e.paneId) ?? "") + e.data;
      bufs.current.set(e.paneId, b.length > MAX_BUF ? b.slice(b.length - MAX_BUF) : b);
      activity.onData(e.paneId, e.data);
      const view = consoleView.current;
      if (e.paneId === advisorPaneRef.current && view.tab !== "chat" && !(view.tab === "terminal" && view.terminalId === e.paneId && view.focused)) setCortexUnread(true);
    });
    const offState = api.on("pty:state", (e) => setStates((s) => ({ ...s, [e.paneId]: e.state })));
    const offSnap = api.on("snapshot", (s) => setSnaps((p) => ({ ...p, [s.source]: s })));
    const offTelemetry = api.on("telemetry:update", setTelemetry);
    void (async () => { try { const t = await api.telemetryGet?.(); if (t && typeof t.at === "number") setTelemetry(t); } catch { /* first sample may not exist yet */ } })();
    // The renderer subscribes after main's did-finish-load replay, so pull the
    // hydrated cache once here. Live events already in state win over saved ones.
    void (async () => {
      try {
        const saved = await api.snapshotsList?.();
        if (!Array.isArray(saved)) return;
        setSnaps((p) => {
          const next = { ...p };
          for (const s of saved) if (s && typeof s.source === "string" && !next[s.source]) next[s.source] = s;
          return next;
        });
      } catch { /* collectors still populate the gauges */ }
    })();
    // a final-state update for a job we never saw is a late event from a cleared project
    const offDelegates = api.on("delegates:update", (a) => setDelegates((p) => [...p, a].slice(-20)));
    const offTasks = api.on("tasks:update", (snapshot) => { if (snapshot && Array.isArray(snapshot.tasks)) setTasks(snapshot); });
    const offJobs = api.on("jobs:update", (j) => {
      setJobs((p) => (p[j.id] || !FINAL.has(j.state) ? { ...p, [j.id]: j } : p));
      const prev = jobSeen.current.get(j.id);
      jobSeen.current.set(j.id, j.state);
      if (j.state === "error" && prev && !FINAL.has(prev)) void announceRef.current("task.error");
      if (FINAL.has(j.state) && prev && !FINAL.has(prev)) {
        const t: Toast = { id: ++toastSeq.current, jobId: j.id, text: `${labelRef.current(j.worker)} job ${j.state}` };
        setToasts((p) => [...p, t]);
        setTimeout(() => setToasts((p) => p.filter((x) => x.id !== t.id)), TOAST_MS);
      }
    });
    const offNotify = api.on("cortex:notify", (n) => {
      // Housekeeping notices stay silent; everything else gets a clip and is read out.
      // Network slow / back to normal is a toast only (4 read-outs on 26 Nov); "Network down" is still spoken.
      if (!(n.kind === "info" && /^(Cortex context was|Started a fresh Cortex session|Network slow|Network back to normal)/.test(n.message))) void announceRef.current(noticeEvent(n.kind, n.message), n.message, n.kind);
      const t: Toast = { id: ++toastSeq.current, text: `Cortex ${n.kind}: ${n.message}` };
      setToasts((p) => [...p, t]);
      setTimeout(() => setToasts((p) => p.filter((x) => x.id !== t.id)), n.kind === "paused" ? TOAST_MS * 4 : TOAST_MS);
    });
    // a new engine means a fresh pane: drop the old terminal buffer and remount the Cortex terminal
    const applyEng = (i: EngineInfo) => {
      setEng(i);
      if (i.engine !== engRef.current) { engRef.current = i.engine; bufs.current.delete("cortex"); setEngKey((n) => n + 1); }
    };
    void (async () => { try { const r = await api.cortexGetEngine?.(); if (r && !("error" in r)) applyEng(r); } catch { /* defaults to claude */ } })();
    const offEng = api.on("cortex:engine", applyEng);
    const offExit = api.on("cortex:exit", setExitNotice);
    const offOpen = api.on("jobs:open", (id) => { setSideTab("activity"); setOpenJob(id); });
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => { offData(); offState(); offSnap(); offTelemetry(); offDelegates(); offTasks(); offJobs(); offNotify(); offEng(); offExit(); offOpen(); clearInterval(t); clearInterval(workerTimer); };
    // adopt only calls setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, refresh, activity]);

  const anyRunning = () => Object.values(states).some((s) => s === "running");

  const load = async (id: string) => {
    if (id === activeId) return;
    if (anyRunning() && !window.confirm("Switching project closes all running terminals. Continue?")) return;
    setErr(null);
    const mine = ++seq.current;
    // clear BEFORE awaiting so events arriving during the load are kept
    bufs.current.clear();
    activity.clear();
    setTerminalPanes([]);
    setActiveTerminalId(null);
    setCortexUnread(false);
    setStates({});
    setJobs({});
    setTasks(null);
    jobSeen.current.clear();
    setToasts([]);
    setOpenJob(null);
    let r;
    try { r = await api.projectLoad(id); } catch (e) { if (mine === seq.current) setErr(e instanceof Error ? e.message : "could not load project"); return; }
    if (mine !== seq.current) return; // a newer load superseded this one
    if (!r || "error" in r) { setErr(r ? r.error : "could not load project"); return; }
    setPanes(r.panes);
    setActiveId(r.project.id);
    void (async () => { try { setWorkers(list(await api.workersList())); } catch { /* next poll retries */ } })();
    // The job list was cleared above: read this project's history back, or the Brain and Recent stay empty (2.9.0).
    void (async () => { try { const jl = await api.jobsList(); if (mine === seq.current && Array.isArray(jl)) { jl.forEach((j) => jobSeen.current.set(j.id, j.state)); setJobs((p) => ({ ...Object.fromEntries(jl.map((j) => [j.id, j])), ...p })); } } catch { /* no jobs yet */ } })();
    setLoadId(mine);
    void refreshTasks();
    try { localStorage.setItem(PROJECT_KEY, r.project.id); } catch { /* storage unavailable */ }
  };

  const restoredProject = useRef(false);
  useEffect(() => {
    if (restoredProject.current || !sessionChecked || activeId || !projects.length) return;
    restoredProject.current = true;
    let saved: string | null = null;
    try { saved = localStorage.getItem(PROJECT_KEY); } catch { /* storage unavailable */ }
    if (saved && projects.some((p) => p.id === saved)) void load(saved);
  }, [sessionChecked, projects, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
    try {
      const r = await api.projectAdd();
      if (r && "error" in r) setErr(r.error);
      else if (r) await refresh();
    } catch (e) { setErr(e instanceof Error ? e.message : "could not add project"); }
  };

  // worker panes exist only after the user opens a manual terminal (api.paneOpen)
  const openPane = async (workerId: string) => {
    try {
      const r = await api.paneOpen(workerId);
      if (!r || "error" in r) { setErr(r ? r.error : "could not open terminal"); return null; }
      setPanes((p) => (p.some((x) => x.paneId === r.paneId) ? p : [...p, r]));
      return r;
    } catch (e) { setErr(e instanceof Error ? e.message : "could not open terminal"); return null; }
  };

  const advisor = panes.find((p) => p.kind === "advisor");
  advisorPaneRef.current = advisor?.paneId ?? null;
  const byWorker = (id: string) => panes.find((p) => p.workerId === id);
  const labelOf = (id: string, d: string) => workers.find((w) => w.id === id)?.label ?? d;

  const jobLabel = (id: string) => labelOf(id, byWorker(id)?.label ?? id);
  labelRef.current = jobLabel;
  const jobList = Object.values(jobs);
  const visibleJobs = jobFilter ? jobList.filter((j) => j.worker === jobFilter) : jobList;
  const showWorkerJobs = (worker: string) => { setSideTab("activity"); setJobFilter(worker); setOpenJob(null); };
  const openJobAndClearFilter = (id: string) => { setJobFilter(null); setSideTab("activity"); setOpenJob(id); };
  const cortex = cortexActivity({ advisor, pty: advisor ? states[advisor.paneId] ?? "starting" : undefined, jobs: jobList, activity: act, now });
  // enabled worker: idle (available) without a manual pane; disabled or unknown: off
  const wstate = (id: string): ItemState => {
    if (!workers.find((w) => w.id === id)?.enabled) return "off";
    const p = byWorker(id);
    return workerStatus(id, p ? states[p.paneId] ?? "starting" : undefined, jobList) as ItemState;
  };
  const claudeStates = ["claude-sonnet", "claude-haiku"].filter((id) => workers.find((w) => w.id === id)?.enabled).map(wstate);
  const claudeState = bestStatus(claudeStates) as ItemState;
  const connState = (src: string, d: ItemState): ItemState => {
    const s = (snaps[src]?.data as { status?: unknown } | undefined)?.status;
    if (typeof s !== "string") return d;
    return CONN.includes(s as ItemState) ? (s as ItemState) : "unreachable";
  };
  // last known Freebuff reading (balance or hours), shown in the strip so it is visible without opening the CLI
  const fbData = pickFreebuff(snaps)?.data as { capturedAt?: string; windows?: { used?: number; limit?: number; unit?: string; model?: string }[] } | undefined;
  const fbWin = fbData?.windows?.[0];
  const fbUnit = (fbWin?.unit ?? "h").trim();
  const fbLeft = fbWin && typeof fbWin.used === "number" && typeof fbWin.limit === "number" ? `${Math.max(0, fbWin.limit - fbWin.used)}${fbUnit === "h" ? "h" : ` ${fbUnit}`}` : undefined;
  const fbReading = fbWin && typeof fbWin.used === "number" && typeof fbWin.limit === "number"
    ? { left: Math.max(0, fbWin.limit - fbWin.used), used: fbWin.used, limit: fbWin.limit, unit: fbWin.unit ?? "h", capturedAt: fbData?.capturedAt }
    : undefined;
  const fbAt = typeof fbData?.capturedAt === "string" ? Date.parse(fbData.capturedAt) : NaN;
  const fbAge = Number.isFinite(fbAt) ? `as of ${ago(Math.max(0, now - fbAt))}` : "";
  const items: StripItem[] = [
    { id: "cortex", label: "Cortex", model: ENGINE_MODEL[eng.engine], state: cortex.state, stateLabel: cortex.label, title: eng.resting ? `Cortex is idle while ${eng.jobs} job(s) run; it wakes on the next report` : `Cortex is ${cortex.label}`, icon: <CortexMark label="Cortex" /> },
    { id: "claude-code", label: "Claude Code", state: claudeState, title: `Sonnet: ${wstate("claude-sonnet")}, Haiku: ${wstate("claude-haiku")}` },
    { id: "antigravity", label: "Antigravity · Gemini", state: wstate("antigravity") },
    { id: "freebuff", label: "Freebuff", model: fbLeft, state: wstate("freebuff"), title: fbLeft ? `${fbLeft} left (last Freebuff reading${fbAge ? `, ${fbAge}` : ""})` : "No Freebuff reading yet — balance loads automatically" },
    { id: "local-llm", label: "Local LLM", state: connState("local-llm", "off"), title: `${labelOf("local-llm", "Local LLM")} (llama.cpp)`, onClick: () => setSettingsOpen(true) },
    { id: "codex", label: "Codex", state: wstate("codex"), title: labelOf("codex", "Codex") },
    { id: "home-assistant", label: "Home Assistant", state: connState("home-assistant", "not-configured"), onClick: () => setSettingsOpen(true) },
  ];

  const select = (id: string) => {
    if (advisor && id === advisor.paneId) { setCortexFocus((n) => n + 1); return; }
    // a worker with a running (else most recent) job opens that job's output instead
    const mine = jobList.filter((j) => j.worker === id).sort((a, b) => b.startedAt - a.startedAt);
    const jb = mine.find((j) => j.state === "running") ?? mine[0];
    if (jb) { setSideTab("activity"); setOpenJob(jb.id); return; }
    setSideTab("workers");
  };

  const fbModel = fbData?.windows?.find((w) => w.model)?.model;
  const suggestText = eng.suggest === "codex" ? "Claude limit reached: run Cortex on Codex?"
    : eng.suggest === "copilot" ? "Codex limit reached: run Cortex on GitHub Copilot?"
      : eng.suggest === "freebuff" ? "Codex limit reached: run Cortex on Freebuff?"
        : eng.suggest === "claude-sonnet" ? "Most of your Claude week is used: run Cortex on Sonnet?"
          : eng.engine === "claude-fable" ? "Fable has used its share of your week: run Cortex on Opus?"
          : "Claude limit has reset: go back to Claude for Cortex?";
  const rows = rowsFrom(snaps);
  const used = new Set(rows.filter((r) => r.source === "claude-logs").flatMap((r) => r.skills));
  const logs = [snaps["claude-logs"], snaps["antigravity"]];

  const openDashboardTerminal = (workerId?: string) => {
    if (!workerId || workerId === "cortex") { setActiveTerminalId(advisor?.paneId ?? null); setCortexUnread(false); return; }
    const worker = workers.find((w) => w.id === workerId);
    if (!worker || worker.apiOnly) return;
    const existing = byWorker(workerId);
    const show = (p: PaneInfo) => {
      setTerminalPanes((list) => (list.some((x) => x.paneId === p.paneId) ? list : [...list, p]));
      setActiveTerminalId(p.paneId);
      setCortexUnread(false);
    };
    if (existing) { show(existing); return; }
    void openPane(workerId).then((p) => { if (p) show(p); });
  };

  useEffect(() => {
    if (!advisor) { setActiveTerminalId(null); return; }
    setTerminalPanes((list) => list.filter((p) => p.paneId !== advisor.paneId));
    setActiveTerminalId((current) => (current && terminalPanes.some((p) => p.paneId === current) ? current : advisor.paneId));
  }, [advisor?.paneId, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const cards = !activeId ? <p className="ov-none ws-empty">Pick or add a project to start.</p> : (
    <div className="ws-wcards">
      <WorkerUpdates api={api} />
      <JobComposer workers={workers} api={api} now={now} freebuff={fbReading}
        onStarted={(id) => { setSideTab("activity"); setOpenJob(id); }} />
      {workers.filter((w) => w.enabled).map((w) => {
        const pane = byWorker(w.id);
        return (
          <WorkerCard key={`${loadId}:${w.id}`} worker={w} jobs={jobList} pane={pane} paneState={pane ? states[pane.paneId] ?? "starting" : undefined} api={api} defaultModel={fbModel}
            onOpenJob={(id) => { setSideTab("activity"); setOpenJob(id); }} onOpenTerminal={() => (classic ? void openPane(w.id) : openDashboardTerminal(w.id))}
            externalTerminal={!classic}
            getInitial={() => bufs.current.get(w.id) ?? ""} />
        );
      })}
    </div>
  );

  if (!classic) {
    const dashboardTerminals = [
      ...(advisor ? [{
        id: advisor.paneId, label: advisor.label, closable: false,
        content: <TerminalPane key={`dash:${loadId}:${engKey}:${advisor.paneId}`} paneId={advisor.paneId} label={advisor.label} state={states[advisor.paneId] ?? "starting"} api={api}
          getInitial={() => bufs.current.get(advisor.paneId) ?? ""} active={activeTerminalId === advisor.paneId} focusKey={cortexFocus} defaultFontSize={12.5} header={<></>} />,
      }] : []),
      ...terminalPanes.filter((p) => p.kind === "worker").map((p) => ({
        id: p.paneId, label: p.label, closable: true,
        content: <TerminalPane key={`dash:${loadId}:${p.paneId}`} paneId={p.paneId} label={p.label} state={states[p.paneId] ?? "starting"} api={api}
          getInitial={() => bufs.current.get(p.paneId) ?? ""} active={activeTerminalId === p.paneId} defaultFontSize={12} header={<></>} />,
      })),
    ];
    const closeDashboardTerminal = (paneId: string) => {
      setTerminalPanes((list) => list.filter((p) => p.paneId !== paneId));
      setActiveTerminalId((current) => (current === paneId ? advisor?.paneId ?? null : current));
    };
    return (
      <>
        <Dashboard
          api={api}
          titlebar={<TitleBar api={api} project={projects.find((p) => p.id === activeId)?.name} wall={!!wallStatus?.open} onWall={() => void openWall()} onSettings={() => setSettingsOpen(true)} voice={voice.phase} onVoice={voice.toggle} ask={askCortex} />}
          terminals={dashboardTerminals}
          activeTerminalId={activeTerminalId ?? advisor?.paneId ?? null}
          onSelectTerminal={(id) => { setActiveTerminalId(id); setCortexUnread(false); }}
          onOpenTerminal={openDashboardTerminal}
          onCloseTerminal={closeDashboardTerminal}
          onConsoleView={(view) => { consoleView.current = view; }}
          cortexUnread={cortexUnread}
          onUnreadClear={() => setCortexUnread(false)}
          projects={projects}
          activeId={activeId}
          onLoad={load}
          onAdd={add}
          workers={workers}
          jobs={jobList}
          tasks={tasks}
          onTasksRefresh={() => void refreshTasks()}
          telemetry={telemetry}
          delegates={delegates}
          snaps={snaps}
          eng={eng}
          cortex={cortex}
          freebuff={fbReading}
          now={now}
          panels={{
            workers: cards,
            usage: <UsageTab snaps={snaps} now={now} jobs={jobList} />,
            jobs: <JobsPanel jobs={visibleJobs} api={api} now={now} labelOf={jobLabel} sel={openJob} onSel={setOpenJob} filter={jobFilter} onClearFilter={() => setJobFilter(null)} />,
            skills: <SkillsTab snap={snaps["inventory"]} used={used} api={api} />,
            plugins: <PluginsTab snap={snaps["inventory"]} api={api} />,
            memory: <MemoryTab snap={snaps["inventory"]} read={(n) => api.memoryRead(n)} />,
          }}
          onOpenJob={openJobAndClearFilter}
          onOpenWorkerJobs={showWorkerJobs}
          onSettings={openSettings}
          exitNotice={exitNotice}
          onExitDismiss={() => setExitNotice(null)}
          inputOpenSignal={inputSignal}
          error={err}
        />
        {wallStatus?.notice && <WallNotice status={wallStatus} onReopen={() => void openWall()} onDismiss={() => void dismissWallNotice()} />}
        <div className="ws-toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <button key={t.id} type="button" className="ws-toast"
              onClick={() => { if (t.jobId) { setSideTab("activity"); setOpenJob(t.jobId); } if (/^Decision D-\d+/.test(t.text)) setInputSignal((n) => n + 1); setToasts((p) => p.filter((x) => x.id !== t.id)); }}>{t.text}</button>
          ))}
        </div>
        {setupState?.needed && <FirstRun api={api} state={setupState} onDone={() => window.location.reload()} />}
        {setupState?.needsReentry && (
          <div className="ws-banner ws-reentry" role="alert">
            <span>Some saved keys could not be decrypted after migration.</span>
            <button type="button" onClick={() => setSettingsOpen(true)}>Re-enter in Settings</button>
          </div>
        )}
        {settingsOpen && <SettingsDialog api={api} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }} displayId={wallConfig.displayId} onDisplay={(id) => void setWallDisplay(id)} wallScale={wallConfig.textScale} onWallScale={(scale) => void setWallScale(scale)} wallStatus={wallStatus} onOpenWall={() => void openWall()} initialSection={settingsSection} />}
      </>
    );
  }

  return (
    <>
    <Layout titlebar={<TitleBar api={api} project={projects.find((p) => p.id === activeId)?.name} wall={!!wallStatus?.open} onWall={() => void openWall()} onSettings={() => setSettingsOpen(true)} voice={voice.phase} onVoice={voice.toggle} ask={askCortex} />}
      top={<>
        <ProjectBar projects={projects} activeId={activeId} onLoad={load} onAdd={add} snapshots={snaps} now={now} />
        {err && <p className="ws-err" role="alert">{err}</p>}
        {eng.suggest && (
          <div className="ws-banner" role="status">
            <span>{suggestText}</span>
            <button type="button" onClick={() => void api.cortexSetEngine(eng.suggest!)}>{eng.suggest === "claude" && eng.engine !== "claude-fable" ? "Back to Claude" : "Switch"}</button>
            <button type="button" onClick={() => void api.cortexDismiss()}>Dismiss</button>
          </div>
        )}
        {eng.engine === "copilot" && (
          <div className="ws-banner" role="status">
            <span>Copilot Cortex uses monthly credits</span>
          </div>
        )}
        <Autopilot api={api} />
      </>}
      left={<SidePanel tab={sideTab} onTab={setSideTab} panels={{
        workers: cards,
        usage: <UsageTab snaps={snaps} now={now} jobs={jobList} />,
        skills: <SkillsTab snap={snaps["inventory"]} used={used} api={api} />,
        plugins: <PluginsTab snap={snaps["inventory"]} api={api} />,
        memory: <MemoryTab snap={snaps["inventory"]} read={(n) => api.memoryRead(n)} />,
        activity: <><JobsPanel jobs={visibleJobs} api={api} now={now} labelOf={jobLabel} sel={openJob} onSel={setOpenJob} filter={jobFilter} onClearFilter={() => setJobFilter(null)} />{!openJob && <Ticker rows={rows} snaps={logs} now={now} />}</>,
      }} />}
      centre={<div className="ws-brain" data-testid="brain-slot"><Brain panes={panes} states={states} activity={act} jobs={jobList} workers={workers} quota={brainQuota(snaps)} defaultModel={fbModel} model={ENGINE_MODEL[eng.engine]} onSelect={select} /></div>}
      right={
        <aside className="ws-right" aria-label={advisor?.label ?? "Cortex"}>
          {advisor ? (
            <div key={`${loadId}:${engKey}:${advisor.paneId}`} className="ws-slot">
              <TerminalPane paneId={advisor.paneId} label={advisor.label} state={states[advisor.paneId] ?? "starting"} api={api}
                getInitial={() => bufs.current.get(advisor.paneId) ?? ""} active focusKey={cortexFocus} defaultFontSize={12.5}
                header={
                  <h2 className="ov-h ws-cortex-h">
                    <CortexMark label={advisor.label} />
                    <span className="truncate" title={advisor.label}>{advisor.label}</span>
                    <span className={`ov-badge${isDead(states[advisor.paneId]) ? " ov-stale" : ""}`}>{cortex.label}</span>
                  </h2>
                } />
            </div>
          ) : (
            <p className="ov-frame ov-none ws-empty"><CortexMark label="Cortex" /> Load a project to start Cortex.</p>
          )}
        </aside>
      }
      bottom={<StatusStrip items={items} />}
    />
    {wallStatus?.notice && <WallNotice status={wallStatus} onReopen={() => void openWall()} onDismiss={() => void dismissWallNotice()} />}
    <div className="ws-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <button key={t.id} type="button" className="ws-toast"
          onClick={() => { if (t.jobId) { setSideTab("activity"); setOpenJob(t.jobId); } setToasts((p) => p.filter((x) => x.id !== t.id)); }}>{t.text}</button>
      ))}
    </div>
    {setupState?.needed && <FirstRun api={api} state={setupState} onDone={() => window.location.reload()} />}
    {setupState?.needsReentry && (
      <div className="ws-banner ws-reentry" role="alert">
        <span>Some saved keys could not be decrypted after migration.</span>
        <button type="button" onClick={() => setSettingsOpen(true)}>Re-enter in Settings</button>
      </div>
    )}
    {settingsOpen && <SettingsDialog api={api} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }} displayId={wallConfig.displayId} onDisplay={(id) => void setWallDisplay(id)} wallScale={wallConfig.textScale} onWallScale={(scale) => void setWallScale(scale)} wallStatus={wallStatus} onOpenWall={() => void openWall()} initialSection={settingsSection} />}
    </>
  );
}

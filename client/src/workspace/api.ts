import type { Snapshot } from "../overlay/types";
import type { AttentionItem } from "./dashboard/attention";

export interface Project { id: string; name: string; path: string }
export interface PaneInfo { paneId: string; workerId: string; label: string; kind: "advisor" | "worker" }
/** workers are listed with the session; worker panes only exist after paneOpen */
export interface SessionWorker { workerId: string; label: string; enabled: boolean }
export interface LoadResult { project: Project; panes: PaneInfo[]; workers?: SessionWorker[] }
export interface CurrentSession { project: Project; panes: (PaneInfo & { state?: PtyState })[]; workers?: SessionWorker[] }
export interface PtyReadResult { text: string; cursor: number; truncated: boolean }
export type ConnectorStatus = "ready" | "editor offline" | "not configured" | "configuration failure" | "unknown" | "unsupported";
export interface WorkerConnector {
  name: string; power: string | null; status: ConnectorStatus; reason?: string;
  /** Recovered from a malformed source file; not proof that the source app can load it. */
  sourceWarning?: string;
  registration?: string;
}
/** Capability and live connectivity are separate: an offline editor never makes the worker unavailable. */
export interface WorkerInfo {
  id: string; label: string; enabled: boolean; available?: boolean; models?: string[]; strengths?: string[]; powers?: string[]; model?: string;
  apiOnly?: boolean; authFailed?: boolean; reason?: string;
  /** What the CLI is signed in with, such as "Claude Max plan". Never an account name. */
  account?: string;
  supportsUnreal?: boolean; unrealConnected?: boolean | null;
  supportsBlender?: boolean; blenderConnected?: boolean | null;
  connectors?: WorkerConnector[]; connectorPolicy?: string;
}
export interface AppInfo { version: string; dataDir: string; projectPath: string | null; packaged: boolean; dev: boolean }
export type PtyState = string; // e.g. running | exited | error
export interface PtyDataEvent { paneId: string; data: string }
export interface PtyStateEvent { paneId: string; state: PtyState; detail?: unknown }
export interface ErrorResult { error: string }
/** MCP servers Cortex installed or that need a key; key values never reach the renderer. */
export interface InstalledMcp { name: string; vars: Record<string, boolean>; stale: boolean }
export interface InstalledInventory { skills: string[]; mcp: InstalledMcp[]; project: boolean }
export interface CortexKeyStatus { configured: boolean; last4: string | null; workers?: boolean; baseUrl?: string | null }
export interface DisplayInfo { id: string; label: string; primary: boolean; width: number; height: number; scaleFactor?: number }
export interface WallConfig { displayId: string; textScale: number }
export interface WallStatus {
  open: boolean; displayId: string | null; displayLabel: string | null; displayCount: number;
  windowed: boolean; scaleFactor: number; notice: string | null; canReopen: boolean; config: WallConfig;
}
/** Never carries the Home Assistant token. */
/** The phone link (electron/phone-server.js): a local server the phone reaches through Tailscale. */
/** Home Assistant voice (Wyoming server) and read-only Cortex tools (MCP) served from this PC. */
export interface HaServices { voice: { enabled: boolean; running: boolean; host: string; port: number; error?: string }; tools: { enabled: boolean; running: boolean; url: string | null; error?: string } }
export interface TailscaleCheck { installed: boolean; serving: boolean; url: string | null; error?: string }
export interface PhoneInfo { enabled: boolean; running: boolean; host: string; port: number; codeActive: boolean; devices: { id: string; name: string; createdAt: number; lastSeen: number; push?: boolean }[]; error?: string }
export interface VoiceInfo { sttUrl: string; speak: boolean; voiceName: string; neural?: boolean; neuralVoice?: string; jarvis?: boolean; engine: "local" | "groq" | null; packDir?: string; packName?: string | null; packError?: string | null }
export interface CortexCard { title: string; text: string; image: string | null; thumb: string | null; at: number }
export interface EvidenceImage { rel: string; at: number; thumb: string | null; kind?: "image" | "gif" | "video" }
export type ChatMessage = { /** stable within one session */ id?: number } & (
  | { role: "user" | "cortex"; text: string; at: number | null }
  | { role: "app"; text: string; at: number | null; kind?: "compact"; summary?: string }
  | { role: "tool"; name: string; label: string; result: string | null; error: boolean; at: number | null; input?: ToolInput });
/** 3.1.6 chat v2: a tool call's input, trimmed for the chat (12-line diffs, the command, the path). */
export interface ToolInput { path?: string; old?: string[]; oldMore?: number; new?: string[]; newMore?: number; content?: string[]; contentMore?: number; command?: string }
export interface ChatSkill { name: string; description?: string; source?: string }
export interface ChatSession { file: string; startedAt: number | null; lastAt: number; firstLine: string }
export interface NetHost { name: string; host: string; role: "gateway" | "lan" | "internet" | "other" }
export interface NetState { at: number; hosts: (NetHost & { ms: number | null; history: (number | null)[] })[]; uplinkDown: string | null }
export interface EvidenceItem { rel: string; at: number; thumb: string | null; kind: "image" | "gif" | "video" }
export interface EvidenceRun { dir: string; at: number; count: number; caption: string | null; status: string | null; items: EvidenceItem[]; jobId?: string; jobSummary?: string }
export interface HaResult { ok: boolean; status: number | null; reason: string | null; at: number }
export interface ConnStatus { status: string; host: string | null; last4?: string | null; url?: string | null; lastPush?: HaResult | null; lastSensor?: HaResult | null }

/** Autopilot run in progress; null from runStatus when none. */
export interface RunStatus { goal: string; startedAt: number; deadline: number; remainingMs: number }
export interface RunStartResult { runId: string; deadline: number }
export interface UsageRefreshResult { ok: boolean; throttled?: boolean; retryInMs?: number }

export type ChangeConfidence = "none" | "attributable" | "mixed" | "uncertain";
export type JobState = "queued" | "running" | "done" | "no_changes" | "no_output" | "error" | "timeout" | "cancelled";
export type TaskStatus = "ready" | "running" | "blocked" | "awaiting_review" | "completed";
export type TaskReviewState = "pending" | "accepted" | "changes_requested" | "reopened";
export interface TaskJobSummary {
  reportedStatus?: "blocked" | "partial";
  id: string; worker: string; mode: "read" | "edit"; state: JobState; attempt?: number;
  startedAt?: number; endedAt?: number; model?: string; summary?: string; error?: string;
  changedFiles?: string[]; outOfScope?: string[]; changedFilesError?: boolean; unrestricted?: boolean;
  resultReadAt?: number;
  policyViolation?: { files: string[] };
  unexpectedChange?: { files: string[]; confidence: ChangeConfidence };
  validators?: { name: string; state: string; exitCode?: number; summary?: string }[];
}
export interface DecisionOption { id: string; label: string; detail: string }
export interface Decision {
  id: string; question: string; context: string; options: DecisionOption[]; recommended: string | null;
  blocking: boolean; state: "open" | "answered" | "withdrawn"; createdAt: number;
  /** "blocker": a step only the user can take; usually one "Done, continue" option. */
  kind?: "choice" | "blocker";
  /** Question type; "Always allow" stores a standing rule per tag. */
  tag?: string;
  answer?: { optionId: string; label: string; note: string; at: number };
}
export interface DecisionState { open: Decision[]; recent: Decision[] }
export interface DecisionRule { tag: string; option: string; createdAt: number }
export interface EditorConfig { editorAuto: boolean; closeWhenIdle: boolean; unrealPath: string; blenderPath: string }
export interface EditorStatus { kind: "unreal" | "blender"; state: "closed" | "opening" | "starting" | "ready" | "closing"; running: boolean | null; mcp: boolean | null; openedByCortex: boolean; busy: boolean; auto: boolean }
/** Tags that always ask, even with a standing rule (mirrors electron/decisions.js). */
export const NEVER_AUTO_TAGS = ["push", "delete", "outside-project", "power", "engine-switch"];
export interface TaskWarning { code: string; severity: "critical" | "action" | "info"; title: string; detail: string }
export interface TaskDependency { id: string; title: string; status: TaskStatus | "blocked"; archived?: boolean; missing?: boolean }
export interface TaskEvidence {
  jobId: string; worker: string; state: JobState; endedAt?: number; summary?: string;
  changedFiles?: string[]; outOfScope?: string[]; changedFilesError?: boolean; unrestricted?: boolean;
}
export interface TaskReview {
  state: TaskReviewState; reviewedBy?: string; reviewedAt?: number; acceptedAt?: number;
  note?: string; acceptedLimitations?: string; previousAcceptedAt?: number;
  evidence: TaskEvidence[]; createdAt: number;
}
export interface TaskView {
  id: string; projectId: string; title: string; description: string; acceptanceCriteria: string[];
  planStep?: string; dependencyIds: string[]; dependencies: TaskDependency[];
  linkedJobIds: string[]; linkedJobCount: number; jobs: TaskJobSummary[];
  latestJob: TaskJobSummary | null; activeJob: TaskJobSummary | null; worker: string | null;
  status: TaskStatus; reason: string; nextAction: string;
  blockedBy: { id: string; title: string; missing?: boolean }[];
  warnings: TaskWarning[]; review: TaskReview; resultReadAt: number | null;
  manualBlocked?: { reason: string; at: number; by?: string };
  reassessment?: { at: number; reason: string; dependencyId?: string };
  archivedAt?: number; archived: boolean; createdAt: number; updatedAt: number;
  lastEvent?: { id: string; type: string; at: number; text?: string; jobId?: string };
}
export interface TaskSummary { ready: number; running: number; blocked: number; awaiting_review: number; completed: number; total: number; archived: number }
export interface TaskEvent { id: string; type: string; taskId: string; taskTitle: string; at: number; text?: string; jobId?: string; dependencyId?: string }
export interface TaskSnapshot { summary: TaskSummary; tasks: TaskView[]; recent: TaskEvent[] }
export interface TaskCreateInput {
  title: string; description?: string; acceptanceCriteria?: string[]; dependencyIds?: string[]; planStep?: string;
}
/** Freebuff bridge and turn stages persisted with a job for live diagnosis. */
export interface JobDiagnostics {
  taskSubmittedAt?: number | null;
  start?: { requestedAt?: number; returnedAt?: number | null; state?: string | null; backend?: string | null; error?: string };
  turn?: { submittedAt?: number | null; started?: boolean; firstEventAt?: number | null; returnedAt?: number | null; state?: string | null; completionProven?: boolean | null; outputChars?: number; recoveredAt?: number | null; turnId?: string | null };
  progress?: { events?: number; toolCalls?: number; outputLines?: number; firstAt?: number | null; lastAt?: number | null; types?: string[] };
  bridge?: { state?: string | null; turnState?: string | null; phase?: string | null; connected?: boolean | null; stale?: boolean | null; activeTool?: string | null; lastError?: string | null } | null;
  /** Sampled at job start and finish; null when the app could not tell. */
  cortexConcurrent?: boolean | null;
  emptyTurnReason?: string;
  error?: string;
  resultReadBeforeFinish?: boolean;
}
/** A delegated job as sent over IPC: never carries the full output (fetch it with jobsOutput). */
export interface Job {
  id: string; worker: string; task: string; mode: string; state: JobState;
  startedAt: number; endedAt?: number; lastLine: string; unrestricted: boolean;
  changedFiles?: string[]; error?: string; result?: string;
  /** Set when the result is read; an unread result is still waiting for review. */
  resultReadAt?: number;
  /** A read job that produced a worktree delta; files is the exact delta. */
  policyViolation?: { code: "read_job_modified_files"; files: string[]; confidence?: ChangeConfidence };
  /** A read-job delta that cannot be attributed to the worker alone. */
  unexpectedChange?: { code: "read_job_unexpected_change"; files: string[]; confidence: ChangeConfidence; note: string };
  changedFilesError?: boolean;
  changeAttribution?: {
    observed: string[]; attributable: string[]; uncertain: string[]; confidence: ChangeConfidence;
    limited: boolean; added: string[]; removed: string[]; modified: string[];
    renamed: { from: string; to: string; kind: "rename" | "copy" }[];
  };
  shellReview?: { unlisted: string[] };
  cooldownStart?: number; cooldownUntil?: number;
  rateLimit?: { status: number; retryAfter: string | null; retryAfterMs: number | null; requestId: string | null; body: string };
  /** The worker's own cortex-result; a finished process can still report blocked or partial. */
  report?: { status?: string };
  /** Last worker output; absent until the first line. */
  lastOutputAt?: number;
  /** 3.1.7: the model the worker's own screen showed (Freebuff footer); differs from model when the request did not take. */
  modelActive?: string;
  summary?: string; model?: string; reason?: string; powers?: string[]; files?: string[]; outOfScope?: string[]; scriptChanged?: string[]; attempt?: number;
  usageStatus?: "unavailable";
  usage?: { durationMs?: number; inputTokens?: number; outputTokens?: number; costUsd?: number; freebucks?: number;
    premiumRequests?: number; totalNanoAiu?: number };
  diagnostics?: JobDiagnostics;
  /** Set when the job was delegated for a task; retries inherit it. */
  taskId?: string;
}

/** The main process owns this revisioned lifecycle; the wall receives a read-only projection. */
export interface AttentionSnapshot {
  revision: number;
  generatedAt: number;
  items: AttentionItem[];
  acknowledged: Record<string, string>;
  resolved: (AttentionItem & { resolvedAt: number })[];
  counts: { active: number; acknowledged: number; resolved: number; total: number };
}

export interface AttentionWallSnapshot {
  revision: number;
  generatedAt: number;
  readOnly: true;
  counts: { active: number; acknowledged: number; resolved: number };
  items: Pick<AttentionItem, "id" | "kind" | "severity" | "category" | "title" | "detail" | "sourceId" | "detectedAt" | "updatedAt">[];
}

/** One delegate call, accepted or rejected before any job started. */
export interface DelegateAttempt {
  id: string; at: number; worker: string | null; mode: string | null;
  model: string | null; chosenModel?: string | null;
  requestedPowers: string[]; grantedPowers: string[]; files: string[];
  reason: string | null; accepted: boolean; rejectionReason: string | null;
  jobId: string | null; taskId?: string | null; taskLength?: number | null;
}

export interface CliStatus {
  id: string; installed: string | null; latest: string | null; updatable: boolean; updateAvailable: boolean;
  /** where the install came from: winget, npm, native, or null when not found */
  source?: string | null; path?: string | null; note?: string | null; /** claude only: too old for the current models */ modelNote?: string; launcher?: string | null;
  /** agy only: whether its model list still contains a Claude model */
  antigravityClaude?: boolean;
}
export interface CliUpdateResult { ok: boolean; output: string }

export interface SetupState { needed: boolean; done: boolean; migrated: boolean; needsReentry: boolean; userName: string; error?: string }
export interface SetupInput { userName?: string; projectPath?: string }
export interface UpdateInfo { version: string; file: string; sha256: string; notes?: string; date?: string }
export interface UpdateState {
  source: string; current: string; latest: UpdateInfo | null; available: boolean;
  error: string | null; lastCheck: number | null; busy: string | null; idleSession: boolean; disabled: boolean;
}
export interface UpdateInstallResult { ok: boolean; error?: string; version?: string }

export type CortexEngine = "claude-fable" | "claude" | "claude-sonnet" | "codex" | "copilot" | "freebuff";
/** resting: workers are running and the pane is quiet, so Cortex is asleep between job reports. */
export interface EngineInfo { engine: CortexEngine; auto: boolean; suggest: CortexEngine | null; wake?: boolean; resting?: boolean; jobs?: number; startup?: "idle" | "starting" | "initialising" | "uncertain" | "retrying" | "blocked" | "ready" | "error"; startupUnconfirmed?: boolean; startupEvidence?: "confirmation" | "idle-prompt" | null; startupDetail?: string | null; startupAccepted?: boolean; startupUncertain?: boolean; startupSubmissionEvidence?: "accepted-message" | "busy-turn" | "conversation-message" | "composer-cleared" | null; wakeQueued?: number; wakeWaitingMs?: number; wakeStalled?: boolean; wakeState?: "idle" | "submitting" | "waiting" | "stalled"; wakeAttempts?: number; wakeNeedsInterrupt?: boolean; wakeBlocked?: boolean; contextTokens?: number | null; compactAt?: number; cortexDown?: boolean; cliUpdate?: string | null; compact?: boolean; /** The exact Claude model the session's transcript names, once known. */ sessionModel?: string; opusMeter?: { calls: number; cacheRead: number } | null; subagents?: { id: string; type: string; description: string; finished: boolean; at: number }[]; sessionPct?: number | null; lastSwitch?: { from: string; to: string; why: string; at: number } | null }
export interface CortexTraceInfo { enabled: boolean; dir: string; file: string | null; error?: string | null }
export interface AllowedCommandEntry { command: string; file: string | null; resolves: boolean }
export interface AllowedCommandsInfo {
  file: string; exists: boolean; commands: string[]; entries: AllowedCommandEntry[];
  rejected: { index: number; command: string; reason: string }[]; truncated: boolean;
  error: string | null; limited: boolean; hint: string | null;
  /** Entries not approved in Settings (added outside it). */
  unapproved?: string[];
}
export interface ExitNotice { at: string | null; reason: string; event: string; log: string }
export interface GroqStatus { configured: boolean; source: 'env' | 'keychain' | null; last4?: string | null; enabled?: boolean; usageProbe?: boolean; authFailed?: boolean; reason?: string }
export interface ApiWorkerStatus {
  id: string; label: string; configured: boolean; source: 'env' | 'keychain' | 'image key' | null; last4?: string | null;
  enabled: boolean; readOnly: true; models: string[]; defaultModel: string; warning?: string;
  /** FreeLLMAPI only: the port it answers on, or null when it is not running. */
  port?: number | null;
  authFailed?: boolean; reason?: string;
}
/** Display fields for every API worker but Groq, from the main-process registry. */
export interface ApiWorkerCatalogEntry { id: string; label: string; accent: string; initials: string; trains: boolean; readOnly: true; keyUrl: string; limits: string }
export type ApiWorkerTestResult = { ok: true; model: string } | { ok: false; error: string };
export type ApiWorkerAddResult = { added: string; model: string } | { pick: string[] } | (ErrorResult & { id?: string });
export interface UserProfile { userName: string }

/** Main-process telemetry. A null value means the metric is genuinely unavailable. */
export interface TelemetryMetric { value: number | null; reason: string | null }
export interface TelemetrySnapshot {
  at: number;
  intervalMs: number;
  system: {
    cpu: TelemetryMetric;
    memory: { usedBytes: number | null; totalBytes: number | null; reason: string | null };
    disk: { freeBytes: number | null; totalBytes: number | null; drive: string | null; reason: string | null };
  };
  cortex: {
    mainCpu: TelemetryMetric;
    rendererCpu: TelemetryMetric;
    treeRam: TelemetryMetric;
    rendererRam: TelemetryMetric;
    childProcesses: TelemetryMetric;
    uptimeSec: TelemetryMetric;
  };
  gpu: {
    adapter: string | null;
    vendor: string | null;
    driver: string | null;
    hardwareAcceleration: boolean | null;
    hardwareAccelerationReason: string | null;
    utilization: TelemetryMetric;
    dedicatedUsed: TelemetryMetric;
    dedicatedTotal: TelemetryMetric;
    sharedUsed: TelemetryMetric;
    health: "live" | "partial" | "unavailable";
    reason: string | null;
  };
  history: {
    intervalMs: number;
    maxSamples: number;
    at: number[];
    cpu: (number | null)[];
    ram: (number | null)[];
    gpu: (number | null)[];
    vram: (number | null)[];
    diskFreePct: (number | null)[];
  };
}

/** Mirrors overlay/electron/preload.js exactly. */
export interface OverlayApi {
  projectList(): Promise<Project[] | ErrorResult | null>;
  projectAdd(): Promise<Project | ErrorResult | null>;
  projectLoad(id: string): Promise<LoadResult | ErrorResult | null>;
  paneOpen(workerId: string): Promise<PaneInfo | ErrorResult | null>;
  workersList(): Promise<WorkerInfo[] | ErrorResult | null>;
  workersRecheck?(): Promise<WorkerInfo[] | ErrorResult | null>;
  connectorsRefresh?(): Promise<WorkerInfo[] | ErrorResult | null>;
  appInfo?(): Promise<AppInfo | ErrorResult | null>;
  telemetryGet?(): Promise<TelemetrySnapshot | null>;
  ptyWrite(paneId: string, text: string): Promise<unknown>;
  ptyResize(paneId: string, cols: number, rows: number): Promise<unknown>;
  ptyRead(paneId: string, since?: number): Promise<PtyReadResult | ErrorResult | null>;
  memoryRead(name: string): Promise<{ text: string; truncated: boolean } | ErrorResult | null>;
  inventoryPickSkill?(kind: "folder" | "zip"): Promise<{ name: string } | ErrorResult | null>;
  inventoryAddSkillUrl?(url: string): Promise<{ name: string } | ErrorResult | null>;
  inventoryRemoveSkill?(name: string): Promise<{ name: string } | ErrorResult | null>;
  inventoryAddMcp?(v: { snippet: string; name?: string; secrets: string[]; keys: Record<string, string> }): Promise<{ name: string; vars: string[] } | ErrorResult | null>;
  inventoryRemoveMcp?(name: string): Promise<{ name: string } | ErrorResult | null>;
  inventorySetMcpKey?(v: { server: string; var: string; value: string }): Promise<{ ok: true } | ErrorResult | null>;
  inventoryInstalled?(): Promise<InstalledInventory | ErrorResult | null>;
  allowedGet?(): Promise<AllowedCommandsInfo | ErrorResult | null>;
  allowedSave?(commands: string[]): Promise<AllowedCommandsInfo | ErrorResult | null>;
  cortexGetEngine(): Promise<EngineInfo | ErrorResult | null>;
  cortexSetEngine(engine: CortexEngine): Promise<EngineInfo | ErrorResult | null>;
  cortexSetAuto(on: boolean): Promise<EngineInfo | ErrorResult | null>;
  cortexSetWake(on: boolean): Promise<EngineInfo | ErrorResult | null>;
  cortexSetCompact?(on: boolean): Promise<EngineInfo | ErrorResult | null>;
  cortexDismiss(): Promise<EngineInfo | ErrorResult | null>;
  cortexResendHandshake?(): Promise<EngineInfo | ErrorResult | null>;
  cortexInterruptWake?(): Promise<EngineInfo | ErrorResult | null>;
  cortexResendWake?(): Promise<EngineInfo | ErrorResult | null>;
  profileGet?(): Promise<UserProfile | ErrorResult | null>;
  profileSetUserName?(name: string): Promise<UserProfile | ErrorResult | null>;
  debugGet?(): Promise<CortexTraceInfo | ErrorResult | null>;
  debugSet?(enabled: boolean): Promise<CortexTraceInfo | ErrorResult | null>;
  debugOpen?(): Promise<unknown>;
  debugOpenFile?(): Promise<unknown>;
  debugBundle?(): Promise<{ path?: string; canceled?: boolean } | ErrorResult | null>;
  debugStorage?(): Promise<{ logsBytes: number; dataBytes: number } | ErrorResult | null>;
  debugClearLogs?(): Promise<{ removed: number; logsBytes: number; dataBytes: number } | ErrorResult | null>;
  debugOpenExitLog?(): Promise<unknown>;
  sessionCurrent(): Promise<CurrentSession | ErrorResult | null>;
  haConfigure(v: { url: string; token: string }): Promise<ConnStatus | ErrorResult | null>;
  haClear(): Promise<ConnStatus | ErrorResult | null>;
  haStatus(): Promise<ConnStatus | ErrorResult | null>;
  llmConfigure(v: { url: string }): Promise<ConnStatus | ErrorResult | null>;
  llmClear(): Promise<ConnStatus | ErrorResult | null>;
  llmStatus(): Promise<(ConnStatus & { url: string | null }) | ErrorResult | null>;
  haNotifyGet(): Promise<{ service: string | null } | ErrorResult | null>;
  haNotifyServices?(): Promise<{ services: string[] } | ErrorResult | null>;
  haActionsStatus?(): Promise<{ state: string } | null>;
  haNotifySet(name: string): Promise<{ service: string | null } | ErrorResult | null>;
  haNotifyTest?(): Promise<{ sent: boolean; service: string | null; last?: HaResult | null } | null>;
  haRemoteGet(): Promise<{ enabled: boolean; entity: string } | ErrorResult | null>;
  haRemoteSet(v: { enabled?: boolean; entity?: string }): Promise<{ enabled: boolean; entity: string } | ErrorResult | null>;
  phoneGet?(): Promise<PhoneInfo | ErrorResult | null>;
  phoneSet?(v: { enabled: boolean }): Promise<PhoneInfo | ErrorResult | null>;
  phoneCode?(): Promise<{ code: string; expiresAt: number } | ErrorResult | null>;
  phoneRevoke?(id: string): Promise<PhoneInfo | ErrorResult | null>;
  phoneTestAlert?(): Promise<{ sent: number } | ErrorResult | null>;
  /** 3.1.7: is Tailscale installed and serving the phone port? Read-only. */
  phoneTailscale?(): Promise<TailscaleCheck | ErrorResult | null>;
  haServicesGet?(): Promise<HaServices | ErrorResult | null>;
  haServicesSet?(v: { voice?: boolean; tools?: boolean }): Promise<HaServices | ErrorResult | null>;
  haToolsNewUrl?(): Promise<HaServices | ErrorResult | null>;
  runStatus(): Promise<RunStatus | ErrorResult | null>;
  autopilotStart(goal: string): Promise<RunStartResult | ErrorResult | null>;
  autopilotStop(): Promise<{ stopped: boolean; previous: RunStatus | null } | ErrorResult | null>;
  usageRefresh(): Promise<UsageRefreshResult | ErrorResult | null>;
  snapshotsList?(): Promise<Snapshot[] | ErrorResult | null>;
  initialSnapshots?: Snapshot[];
  planRead(): Promise<string | ErrorResult | null>;
  /** Cortex's plain-English .cortex/summary.md (Done, Now, Next). */
  summaryRead?(): Promise<string | ErrorResult | null>;
  evidenceList?(limit?: number): Promise<EvidenceImage[] | ErrorResult>;
  evidenceOpen?(rel: string): Promise<{ ok?: true; error?: string }>;
  evidenceRuns?(): Promise<EvidenceRun[] | ErrorResult>;
  cortexDocRead?(name: "CORTEX.md" | "plan.md" | "summary.md"): Promise<string | null>;
  cardsList?(): Promise<CortexCard[]>;
  /** With `since` (the last `rev`) and `patch: true` back, `messages` holds only new and changed ones, to merge by id. */
  chatRead?(opts?: { limit: number; since?: string | null }): Promise<{ file: string | null; at?: number; messages: ChatMessage[]; error?: string; rev?: string | null; patch?: boolean; more?: boolean } | null>;
  chatSend?(text: string): Promise<{ sent?: boolean; id?: string; error?: string }>;
  chatSkills?(): Promise<ChatSkill[]>;
  chatPasteImage?(base64: string, mime: string): Promise<{ path?: string; error?: string }>;
  /** 3.1.6 chat v2: Cortex's earlier sessions for this project, newest first (max 10), and one of them read-only. */
  chatSessions?(): Promise<ChatSession[] | null>;
  chatReadSession?(file: string): Promise<{ file: string | null; at?: number; messages: ChatMessage[]; error?: string } | null>;
  chatFresh?(): Promise<EngineInfo | ErrorResult | null>;
  /** Takes a queued chat message back; refused once it is typed into the CLI. */
  chatCancel?(id: string): Promise<{ ok?: boolean; error?: string } | null>;
  /** Project files for the @ picker: up to 20 project-relative paths, fuzzy matched. */
  chatFiles?(query: string): Promise<string[] | null>;
  /** Opens an http(s) link in the system browser; nothing else opens. */
  chatOpenUrl?(url: string): Promise<{ ok?: boolean; error?: string } | null>;
  /** Opens a file only if its real path is inside the open project. */
  chatOpenPath?(path: string): Promise<{ ok?: boolean; error?: string } | null>;
  netsysGet?(): Promise<{ state: NetState | null; hosts: NetHost[] } | null>;
  netsysSetHosts?(hosts: NetHost[]): Promise<{ hosts?: NetHost[]; error?: string }>;
  orbGet?(): Promise<{ enabled: boolean }>;
  orbSet?(on: boolean): Promise<{ enabled: boolean }>;
  voiceState?(state: string | null): Promise<boolean>;
  clipboardWrite?(text: string): Promise<boolean>;
  clipboardRead?(): Promise<string>;
  voiceGet?(): Promise<VoiceInfo | ErrorResult>;
  voiceClip?(event: string): Promise<string | null>;
  voicePack?(clear?: boolean): Promise<VoiceInfo | ErrorResult>;
  voiceSet?(v: Partial<Pick<VoiceInfo, "sttUrl" | "speak" | "voiceName" | "neural" | "neuralVoice" | "jarvis">>): Promise<VoiceInfo | ErrorResult>;
  neuralStatus?(): Promise<{ installed: boolean; installing: boolean; voices: string[]; lastError: string | null }>;
  neuralInstall?(): Promise<{ installed?: boolean; error?: string }>;
  neuralSpeak?(text: string, voice?: string): Promise<{ url?: string; error?: string }>;
  voiceTranscribe?(audio: ArrayBuffer, mime: string): Promise<{ text?: string; sent?: boolean; error?: string }>;
  /** Side chat: a read-only answer about live state. Typed text, or audio to transcribe first. Never reaches the Cortex CLI. */
  assistantAsk?(q: string | { audio: ArrayBuffer; mime: string }): Promise<{ question?: string; reply?: string; error?: string }>;
  cortexKeyConfigure?(key: string, opts?: { baseUrl?: string }): Promise<CortexKeyStatus | ErrorResult | null>;
  cortexKeyWorkers?(on: boolean): Promise<CortexKeyStatus | ErrorResult | null>;
  openaiKeyConfigure?(key: string): Promise<CortexKeyStatus | ErrorResult | null>;
  openaiKeyWorkers?(on: boolean): Promise<CortexKeyStatus | ErrorResult | null>;
  openaiKeyClear?(): Promise<CortexKeyStatus | ErrorResult | null>;
  openaiKeyStatus?(): Promise<CortexKeyStatus | ErrorResult | null>;
  cortexKeyClear?(): Promise<CortexKeyStatus | ErrorResult | null>;
  cortexKeyStatus?(): Promise<CortexKeyStatus | ErrorResult | null>;
  geminiConfigure(key: string): Promise<{ configured: boolean; used: number; cap: number } | ErrorResult | null>;
  geminiClear(): Promise<{ configured: boolean; used: number; cap: number } | ErrorResult | null>;
  geminiStatus(): Promise<{ configured: boolean; used: number; cap: number } | ErrorResult | null>;
  groqStatus?(): Promise<GroqStatus | ErrorResult | null>;
  groqConfigure?(key: string): Promise<GroqStatus | ErrorResult | null>;
  groqClear?(): Promise<GroqStatus | ErrorResult | null>;
  groqSummarySet?(v: { enabled?: boolean }): Promise<GroqStatus | ErrorResult | null>;
  groqUsageProbeSet?(v: boolean): Promise<GroqStatus | ErrorResult | null>;
  apiWorkerStatus?(id: string): Promise<ApiWorkerStatus | ErrorResult | null>;
  apiWorkerConfigure?(id: string, key: string): Promise<ApiWorkerStatus | ErrorResult | null>;
  apiWorkerClear?(id: string): Promise<ApiWorkerStatus | ErrorResult | null>;
  apiWorkerSetEnabled?(id: string, enabled: boolean): Promise<ApiWorkerStatus | ErrorResult | null>;
  /** One tiny chat against that provider only; the key is never returned. */
  apiWorkerCatalog?(): Promise<ApiWorkerCatalogEntry[] | null>;
  apiWorkerTest?(id: string, key?: string): Promise<ApiWorkerTestResult | ErrorResult | null>;
  /** Recognise the key by format, test it, then store and switch it on. */
  apiWorkerAdd?(key: string, id?: string): Promise<ApiWorkerAddResult | null>;
  delegatesList(): Promise<DelegateAttempt[] | ErrorResult | null>;
  tasksList?(): Promise<TaskSnapshot | ErrorResult | null>;
  tasksGet?(id: string): Promise<TaskView | ErrorResult | null>;
  tasksCreate?(v: TaskCreateInput): Promise<TaskView | ErrorResult | null>;
  tasksUpdate?(id: string, v: Partial<TaskCreateInput>): Promise<TaskView | ErrorResult | null>;
  taskAccept?(id: string, v: { note?: string; limitations?: string }): Promise<TaskView | ErrorResult | null>;
  decisionsList?(): Promise<DecisionState | null>;
  decisionAnswer?(id: string, v: { optionId: string; note?: string; always?: boolean }): Promise<Decision | ErrorResult | null>;
  decisionRules?(): Promise<DecisionRule[]>;
  /** Send Cortex an answer to a plan step that waits on the user, or (no reply) ask for a decision card. */
  planReply?(v: { step: string; reply?: string; mode?: "decide" | "decide-all" }): Promise<{ sent: true } | ErrorResult | null>;
  editorStatus?(): Promise<{ unreal: EditorStatus; blender: EditorStatus } | null>;
  editorConfigGet?(): Promise<EditorConfig | ErrorResult | null>;
  editorConfigSet?(v: Partial<EditorConfig>): Promise<EditorConfig | ErrorResult | null>;
  decisionRuleRemove?(tag: string): Promise<DecisionRule[] | ErrorResult>;
  taskRequestChanges?(id: string, v: { reason: string }): Promise<TaskView | ErrorResult | null>;
  taskMarkBlocked?(id: string, v: { reason: string }): Promise<TaskView | ErrorResult | null>;
  taskReopen?(id: string, v: { reason?: string }): Promise<TaskView | ErrorResult | null>;
  taskArchive?(id: string): Promise<TaskView | ErrorResult | null>;
  taskAttachJob?(id: string, jobId: string): Promise<TaskView | ErrorResult | null>;
  jobsList(): Promise<Job[] | ErrorResult | null>;
  jobsStart(v: { worker: string; task: string; mode: "read" | "edit"; model?: string }): Promise<{ jobId: string; state: JobState; model?: string } | ErrorResult | null>;
  jobsOutput(id: string): Promise<string | ErrorResult | null>;
  /** One changed file's working-tree diff against HEAD (untracked files as all-added). */
  jobsDiff?(id: string, file: string): Promise<{ file: string; diff: string } | ErrorResult | null>;
  jobsCancel(id: string): Promise<unknown>;
  attentionGet?(): Promise<AttentionSnapshot | null>;
  attentionWall?(): Promise<AttentionWallSnapshot | null>;
  attentionSync?(items: AttentionItem[]): Promise<AttentionSnapshot | null>;
  attentionAck?(change: { id: string; fingerprint: string }): Promise<AttentionSnapshot | null>;
  attentionAckAll?(items: { id: string; fingerprint: string }[]): Promise<AttentionSnapshot | null>;
  attentionReactivate?(): Promise<AttentionSnapshot | null>;
  cliStatus(): Promise<CliStatus[] | ErrorResult | null>;
  cliUpdate(id: string): Promise<CliUpdateResult | ErrorResult | null>;
  setupState?(): Promise<SetupState | ErrorResult | null>;
  setupComplete?(v: SetupInput): Promise<SetupState | ErrorResult | null>;
  updateStatus?(): Promise<UpdateState | ErrorResult | null>;
  updateCheck?(): Promise<UpdateState | ErrorResult | null>;
  updateSetSource?(folder: string): Promise<UpdateState | ErrorResult | null>;
  updateInstall?(options?: { closeIdle?: boolean }): Promise<UpdateInstallResult | ErrorResult | null>;
  winMinimize(): Promise<unknown>;
  winToggleMaximize(): Promise<boolean | null>;
  winClose(): Promise<unknown>;
  winIsMaximized(): Promise<boolean | null>;
  wallOpen?(displayId?: string): Promise<WallStatus | null>;
  wallClose?(): Promise<WallStatus | null>;
  wallStatus?(): Promise<WallStatus | null>;
  wallConfig?(): Promise<WallConfig | null>;
  wallSetDisplay?(displayId: string): Promise<WallConfig | null>;
  wallSetTextScale?(scale: number): Promise<WallConfig | null>;
  wallDismissNotice?(): Promise<WallStatus | null>;
  winDisplays?(): Promise<DisplayInfo[] | ErrorResult | null>;
  on(channel: "netsys:update", cb: (p: NetState) => void): () => void;
  on(channel: "voice:toggle", cb: (p: null) => void): () => void;
  on(channel: "cards:update", cb: (p: CortexCard[]) => void): () => void;
  on(channel: "win:state", cb: (p: { maximized: boolean }) => void): () => void;
  on(channel: "jobs:update", cb: (p: Job) => void): () => void;
  on(channel: "delegates:update", cb: (p: DelegateAttempt) => void): () => void;
  on(channel: "tasks:update", cb: (p: TaskSnapshot) => void): () => void;
  on(channel: "decisions:update", cb: (p: DecisionState) => void): () => void;
  on(channel: "cortex:notify", cb: (p: { kind: "paused" | "done" | "info"; message: string }) => void): () => void;
  on(channel: "cortex:engine", cb: (p: EngineInfo) => void): () => void;
  on(channel: "chat:delivery", cb: (p: { id: string; state: "queued" | "typed" }) => void): () => void;
  on(channel: "cortex:exit", cb: (p: ExitNotice) => void): () => void;
  on(channel: "jobs:open", cb: (id: string) => void): () => void;
  on(channel: "pty:data", cb: (p: PtyDataEvent) => void): () => void;
  on(channel: "pty:state", cb: (p: PtyStateEvent) => void): () => void;
  on(channel: "snapshot", cb: (p: Snapshot) => void): () => void;
  on(channel: "telemetry:update", cb: (p: TelemetrySnapshot) => void): () => void;
  on(channel: "update:state", cb: (p: UpdateState) => void): () => void;
  on(channel: "win:displays", cb: (p: DisplayInfo[]) => void): () => void;
  on(channel: "wall:status", cb: (p: WallStatus) => void): () => void;
  on(channel: "attention:update", cb: (p: AttentionSnapshot) => void): () => void;
  on(channel: "attention:wall-update", cb: (p: AttentionWallSnapshot) => void): () => void;
}

declare global { interface Window { overlayApi?: OverlayApi } }

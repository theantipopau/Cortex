import type { Snapshot, UsageWindow } from "../../overlay/types";
import { pickClaude, pickFreebuff } from "../../overlay/panels/UsageBar";
import { usageExpired, usageLevel, type UsageLevel } from "../../overlay/usage-level";
import type { ApiWorkerCatalogEntry, CliStatus, CortexEngine, DelegateAttempt, EngineInfo, Job, WorkerConnector, WorkerInfo } from "../api";
import type { CortexActivityInfo } from "../cortexActivity";
import { modelName } from "./worker-model";
import { workerAvailability } from "../../../../shared/worker-state.mjs";

export type NodeStatus = "idle" | "busy" | "cooldown" | "exhausted" | "off";
export type NodeKind = "engine" | "worker" | "helper";

/** Current Cortex fallback order. Display-only; Fable is drawn only while it runs Cortex, because nothing falls back to it. Routing remains in electron/workers.js. */
export const ENGINE_ORDER: CortexEngine[] = ["claude", "claude-sonnet", "codex", "copilot", "freebuff"];
/** Claude tiers are aliases the CLI resolves; engineModel() has the exact model once the session reports it. */
export const ENGINE_MODEL: Record<CortexEngine, string> = {
  "claude-fable": "Fable",
  claude: "Opus",
  "claude-sonnet": "Sonnet",
  codex: "GPT-5.6 Terra",
  copilot: "Sonnet 5.5 via Copilot",
  freebuff: "DeepSeek V4.1 Flash",
};

/** The model an engine runs: for the active Claude engine, the one its session reports. */
export const engineModel = (id: CortexEngine, eng?: Pick<EngineInfo, "engine" | "sessionModel"> | null): string =>
  (eng?.engine === id && eng.sessionModel ? modelName(eng.sessionModel) : ENGINE_MODEL[id]);

export interface ProviderMeta {
  label: string;
  accent: string;
  provider: string;
  initials: string;
  /** null: no bundled mark, so the badge draws a letter tile in the accent. */
  logo: "openai" | "copilot" | "google" | "groq" | "zai" | "alibaba" | "freebuff" | "local" | "claude" | null;
}

// API workers known only from the main-process registry (apiworker:catalog). Set once when the
// workspace loads; the arguments below default to it so every view agrees.
let providerCatalog: ApiWorkerCatalogEntry[] = [];
export const setProviderCatalog = (c: ApiWorkerCatalogEntry[]) => { providerCatalog = Array.isArray(c) ? c : []; };
export const getProviderCatalog = () => providerCatalog;
const catalogEntry = (id: string, catalog = providerCatalog) => catalog.find((c) => c.id === id);

// 3.1.6 look: no accent sits within 40° hue of brand violet or live mint (model.test.ts).
export const PROVIDER: Record<string, ProviderMeta> = {
  "claude-fable": { label: "Fable", accent: "#F2C14E", provider: "Anthropic", initials: "F", logo: "claude" },
  claude: { label: "Claude", accent: "#D97757", provider: "Anthropic", initials: "C", logo: "claude" },
  "claude-sonnet": { label: "Sonnet", accent: "#76D454", provider: "Anthropic", initials: "S", logo: "claude" },
  "claude-haiku": { label: "Haiku", accent: "#F5B942", provider: "Anthropic", initials: "H", logo: "claude" },
  codex: { label: "Codex", accent: "#ED82D1", provider: "OpenAI", initials: "X", logo: "openai" },
  antigravity: { label: "Antigravity", accent: "#F66F5A", provider: "Google", initials: "A", logo: "google" },
  copilot: { label: "Copilot", accent: "#60A5FA", provider: "GitHub", initials: "G", logo: "copilot" },
  groq: { label: "Groq", accent: "#F472B6", provider: "Groq", initials: "Q", logo: "groq" },
  zai: { label: "Z.AI", accent: "#F17E9D", provider: "Z.AI", initials: "Z", logo: "zai" },
  alibaba: { label: "Alibaba", accent: "#FF6A00", provider: "Alibaba Cloud", initials: "A", logo: "alibaba" },
  freebuff: { label: "Freebuff", accent: "#EE63E9", provider: "Freebuff", initials: "F", logo: "freebuff" },
  "local-llm": { label: "Local", accent: "#8A9AA0", provider: "llama.cpp", initials: "L", logo: "local" },
};

// Node cards carry the short provider name; the full model stays in the
// tooltip and drawer. Config labels include parenthetical model names, so map
// by id instead of trying to parse each display label.
const SHORT_NODE_LABEL: Record<string, string> = {
  "claude-fable": "Fable", claude: "Claude", "claude-sonnet": "Sonnet", "claude-haiku": "Haiku",
  codex: "Codex", copilot: "Copilot", antigravity: "Antigravity",
  groq: "Groq", zai: "Z.AI", alibaba: "Alibaba", freebuff: "Freebuff", "local-llm": "Local LLM",
};
export const shortNodeLabel = (id: string, fallback: string): string => SHORT_NODE_LABEL[id] || fallback;
/** Hand-written meta first; a catalog-only provider gets its registry label, accent and initials. */
export function providerMeta(id: string, catalog = providerCatalog): ProviderMeta {
  if (PROVIDER[id]) return PROVIDER[id];
  const c = catalogEntry(id, catalog);
  if (c) return { label: c.label, accent: c.accent, provider: c.label, initials: c.initials, logo: null };
  return { label: id, accent: "#8A9AA0", provider: id, initials: id.slice(0, 1).toUpperCase(), logo: "local" };
}
export const providerOf = (id: string): ProviderMeta => providerMeta(id);

const windowsOf = (snap?: Snapshot): UsageWindow[] => {
  const d = snap?.data as { windows?: UsageWindow[] } | null | undefined;
  return Array.isArray(d?.windows) ? d.windows.filter(Boolean) : [];
};
const pctOf = (w?: UsageWindow): number | null => {
  if (!w) return null;
  if (typeof w.percentUsed === "number" && Number.isFinite(w.percentUsed)) return Math.min(100, Math.max(0, w.percentUsed));
  if (typeof w.used === "number" && typeof w.limit === "number" && w.limit > 0) return Math.min(100, Math.max(0, (w.used / w.limit) * 100));
  return null;
};
const weekOf = (snap?: Snapshot) => windowsOf(snap).find((w) => /week/i.test(w.label)) ?? windowsOf(snap).find((w) => pctOf(w) !== null);

export function resetIn(iso: string | null | undefined, now = Date.now()): string {
  if (typeof iso !== "string" || !iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.round((t - now) / 60_000));
  if (mins <= 0) return "resetting";
  if (mins >= 1440) return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

export interface QuotaReading {
  usedPct: number | null;
  leftPct: number | null;
  resetsAt: string | null;
  source: string;
  emptyReason: string;
  /** Exact reason the latest refresh failed while this older reading was kept. */
  probeReason?: string;
  expired: boolean;
  authFailed: boolean;
}

const AUTH_FAILED_REASON = "auth failed: replace key";
const emptyQuota = (source: string, reason: string): QuotaReading => ({ usedPct: null, leftPct: null, resetsAt: null, source, emptyReason: reason, expired: false, authFailed: false });

export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export function ageLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** The last known reading for one worker, with stale reset windows treated as unknown. */
export function quotaFor(worker: string, snaps: Record<string, Snapshot>, now = Date.now(), { includeExpired = false } = {}): QuotaReading {
  let snap: Snapshot | undefined;
  let win: UsageWindow | undefined;
  let source = worker;
  if (worker === "claude" || worker === "claude-fable" || worker === "claude-sonnet" || worker === "claude-haiku") {
    snap = pickClaude(snaps); win = weekOf(snap); source = snap?.source ?? "claude";
  } else if (worker === "antigravity") {
    snap = snaps["antigravity-usage"]; win = windowsOf(snap).find((w) => /gemini/i.test(w.label)) ?? windowsOf(snap).find((w) => pctOf(w) !== null); source = "antigravity-usage";
  } else if (worker === "codex") {
    snap = snaps["codex-usage"]; win = windowsOf(snap).filter((w) => pctOf(w) !== null).sort((a, b) => (pctOf(b) ?? 0) - (pctOf(a) ?? 0))[0]; source = "codex-usage";
  } else if (worker === "copilot") {
    snap = snaps["copilot-usage"]; win = windowsOf(snap).find((w) => pctOf(w) !== null); source = "copilot-usage";
  } else if (worker === "groq") {
    snap = snaps["groq-usage"]; win = windowsOf(snap).filter((w) => pctOf(w) !== null).sort((a, b) => (pctOf(b) ?? 0) - (pctOf(a) ?? 0))[0]; source = "groq-usage";
  } else if (worker === "zai" || worker === "alibaba" || catalogEntry(worker)) {
    snap = snaps[`${worker}-usage`]; win = windowsOf(snap).filter((w) => pctOf(w) !== null).sort((a, b) => (pctOf(b) ?? 0) - (pctOf(a) ?? 0))[0]; source = `${worker}-usage`;
  } else if (worker === "freebuff") {
    snap = pickFreebuff(snaps); win = windowsOf(snap).find((w) => pctOf(w) !== null); source = snap?.source ?? "freebuff";
  } else {
    return emptyQuota(source, "No usage source for this worker");
  }
  const keyOk = snap?.data ? (snap.data as { keyOk?: boolean }).keyOk : undefined;
  if (keyOk === false) return { ...emptyQuota(source, AUTH_FAILED_REASON), authFailed: true };
  if (worker === "zai" && keyOk) return emptyQuota(source, "key ok, no quota data");
  const probeReason = typeof (snap?.probe as { reason?: unknown } | null | undefined)?.reason === "string"
    ? String((snap?.probe as { reason: string }).reason)
    : typeof (snap?.data as { reason?: unknown } | null | undefined)?.reason === "string"
      ? String((snap?.data as { reason: string }).reason)
      : "";
  if (!win) return emptyQuota(source, probeReason || (worker === "copilot" ? "Copilot exposes no monthly balance" : worker === "groq" ? "Run a Groq job to load rate-limit headers" : "No usage reading yet"));
  const used = worker === "freebuff" && typeof win.used === "number" && typeof win.limit === "number" && win.limit > 0
    ? Math.min(100, Math.max(0, (win.used / win.limit) * 100)) : pctOf(win);
  if (used === null) return emptyQuota(source, "Reading has no usable percentage");
  const expired = usageExpired(win.resetsAt, now);
  if (expired && !includeExpired) return { usedPct: null, leftPct: null, resetsAt: win.resetsAt ?? null, source, emptyReason: "Last reading expired; waiting for a refresh", ...(probeReason ? { probeReason } : {}), expired: true, authFailed: false };
  return {
    usedPct: used,
    leftPct: Math.max(0, 100 - used),
    resetsAt: win.resetsAt ?? null,
    source,
    emptyReason: "",
    ...(probeReason ? { probeReason } : {}),
    expired,
    authFailed: false,
  };
}

export interface Gauge {
  id: string;
  label: string;
  /** Percentage remaining, which is what the dashboard rings show. */
  pctLeft: number | null;
  usedPct: number | null;
  level: UsageLevel | null;
  sub: string;
  hint: string;
  savedAt: number | null;
  age: string;
  stale: boolean;
  authFailed: boolean;
  probeReason?: string;
  cooldownStart?: number;
  cooldownUntil?: number;
}

function gaugeFrom(id: string, label: string, reading: QuotaReading, now: number, snapshotAt: number | null = null): Gauge {
  const pctLeft = reading.leftPct;
  const level = reading.usedPct === null ? null : usageLevel(reading.usedPct);
  const reset = resetIn(reading.resetsAt, now);
  const age = snapshotAt === null ? "" : ageLabel(Math.max(0, now - snapshotAt));
  const stale = snapshotAt !== null && now - snapshotAt > STALE_AFTER_MS;
  return {
    id, label, pctLeft, usedPct: reading.usedPct, level, authFailed: reading.authFailed,
    sub: reading.authFailed ? "auth failed" : pctLeft === null ? (reading.emptyReason === "key ok, no quota data" ? "key ok, no quota" : reading.emptyReason === "probe ran, no data" ? reading.emptyReason : "—") : stale ? `last seen ${age}` : reset && (reading.usedPct ?? 0) >= 80 ? `resets in ${reset}` : age ? age : reset ? `resets ${reset}` : "last reading",
    hint: reading.authFailed ? AUTH_FAILED_REASON : pctLeft === null ? reading.emptyReason : `${Math.round(100 - pctLeft)}% used, ${Math.round(pctLeft)}% left · saved ${age || "now"}${stale ? " · stale (over 6 h old)" : ""}${reset ? ` · resets in ${reset}` : ""}`,
    savedAt: snapshotAt, age, stale, ...(reading.probeReason ? { probeReason: reading.probeReason } : {}),
  };
}

const savedAtOf = (snap?: Snapshot) => {
  if (!snap) return null;
  const captured = Date.parse(String((snap.data as { capturedAt?: unknown } | null | undefined)?.capturedAt ?? ""));
  return Number.isFinite(captured) ? captured : Number.isFinite(snap.at) ? snap.at : null;
};

/** The latest finished job is the authority; an older 401 must not override a later success. */
export function authFailureFor(worker: string, jobs: Job[]): boolean {
  const last = jobs
    .filter((j) => j.worker === worker && j.state === "error" && typeof j.endedAt === "number")
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
  return !!last && /\bHTTP (401|403)\b/i.test(last.error ?? "");
}

const withAuthFailure = (reading: QuotaReading, failed: boolean): QuotaReading => failed
  ? { ...reading, usedPct: null, leftPct: null, emptyReason: AUTH_FAILED_REASON, authFailed: true }
  : reading;

/** The nine top-bar readings. Sonnet has no separate gauge: it shares Claude's weekly quota. */
export function gauges(snaps: Record<string, Snapshot>, now = Date.now(), jobs: Job[] = [], catalog = providerCatalog): Gauge[] {
  const claude = pickClaude(snaps);
  const claudeReason = claude?.health === "no-data" && typeof (claude.data as { reason?: unknown } | null | undefined)?.reason === "string" ? String((claude.data as { reason: string }).reason) : "";
  const cw = weekOf(claude);
  const session = windowsOf(claude).find((w) => /session|5-hour/i.test(w.label));
  const sessionReading: QuotaReading = session && pctOf(session) !== null && !usageExpired(session.resetsAt, now)
    ? { usedPct: pctOf(session), leftPct: 100 - (pctOf(session) ?? 0), resetsAt: session.resetsAt, source: "claude", emptyReason: "", expired: false, authFailed: false }
    : emptyQuota("claude", claudeReason || "No Claude session reading");
  const sessionValue: QuotaReading = session && pctOf(session) !== null
    ? { usedPct: pctOf(session), leftPct: 100 - (pctOf(session) ?? 0), resetsAt: session.resetsAt, source: "claude", emptyReason: "", expired: usageExpired(session.resetsAt, now), authFailed: false }
    : sessionReading;
  const weekReading: QuotaReading = cw && pctOf(cw) !== null
    ? { usedPct: pctOf(cw), leftPct: 100 - (pctOf(cw) ?? 0), resetsAt: cw.resetsAt, source: "claude", emptyReason: "", expired: false, authFailed: false }
    : emptyQuota("claude", claudeReason || "No Claude weekly reading");
  const fbReading = quotaFor("freebuff", snaps, now, { includeExpired: true });
  const fbSnap = pickFreebuff(snaps);
  const groqReading = withAuthFailure(quotaFor("groq", snaps, now, { includeExpired: true }), authFailureFor("groq", jobs));
  const zaiReading = withAuthFailure(quotaFor("zai", snaps, now, { includeExpired: true }), authFailureFor("zai", jobs));
  const alibabaReading = withAuthFailure(quotaFor("alibaba", snaps, now, { includeExpired: true }), authFailureFor("alibaba", jobs));
  // Other registry providers get a gauge once they have sent rate headers; none is guessed.
  const catalogGauges = catalog.filter((c) => c.id !== "zai" && c.id !== "alibaba" && c.id !== "groq" && snaps[`${c.id}-usage`]).map((c) => {
    const s = snaps[`${c.id}-usage`];
    const reading = windowsOf(s).filter((w) => pctOf(w) !== null).sort((a, b) => (pctOf(b) ?? 0) - (pctOf(a) ?? 0))[0];
    const q: QuotaReading = reading
      ? { usedPct: pctOf(reading), leftPct: 100 - (pctOf(reading) ?? 0), resetsAt: reading.resetsAt ?? null, source: `${c.id}-usage`, emptyReason: "", expired: usageExpired(reading.resetsAt, now), authFailed: false }
      : emptyQuota(`${c.id}-usage`, "No usage reading yet");
    return gaugeFrom(c.id, c.label, withAuthFailure(q, authFailureFor(c.id, jobs)), now, savedAtOf(s));
  });
  const monthStart = new Date(now); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const cpJobs = jobs.filter((j) => j.worker === "copilot" && j.startedAt >= monthStart.getTime());
  const cpPremium = cpJobs.filter((j) => typeof j.usage?.premiumRequests === "number");
  const cpAiu = cpJobs.filter((j) => typeof j.usage?.totalNanoAiu === "number");
  const cpCredits = cpPremium.reduce((n, j) => n + (j.usage?.premiumRequests ?? 0), 0);
  const cpAiuTotal = cpAiu.reduce((n, j) => n + (j.usage?.totalNanoAiu ?? 0), 0) / 1e9;
  const copilotBits = [
    ...(cpAiu.length ? [`${cpAiuTotal.toFixed(3)} AIU this month`] : []),
    ...(cpPremium.length ? [`${Math.round(cpCredits)} premium request${cpCredits === 1 ? "" : "s"} used this month`] : []),
  ];
  // GitHub's own monthly count (all Copilot use) wins over the app's per-job estimate.
  const cpGithub = windowsOf(snaps["copilot-usage"]).find((w) => pctOf(w) !== null && typeof (w as { used?: unknown }).used === "number") as (UsageWindow & { used: number; limit: number }) | undefined;
  const copilotGauge = cpGithub
    ? { ...gaugeFrom("copilot", "Copilot", quotaFor("copilot", snaps, now, { includeExpired: true }), now, savedAtOf(snaps["copilot-usage"])), sub: `${Math.round(cpGithub.used)} / ${cpGithub.limit} credits` }
    : copilotBits.length
    ? { ...gaugeFrom("copilot", "Copilot", quotaFor("copilot", snaps, now, { includeExpired: true }), now, null), pctLeft: null, usedPct: null, level: null,
        sub: `${copilotBits.join(" · ")} · tracked by app`,
        hint: `App estimate from ${cpJobs.length} recorded Copilot job${cpJobs.length === 1 ? "" : "s"}; AIU means AI units, not tokens, and is separate from premium requests; not GitHub's official count` }
    : gaugeFrom("copilot", "Copilot", quotaFor("copilot", snaps, now, { includeExpired: true }), now, savedAtOf(snaps["copilot-usage"]));
  const out = [
    gaugeFrom("claude-5h", "Claude 5h", sessionValue, now, savedAtOf(claude)),
    gaugeFrom("claude-week", "Claude week", weekReading, now, savedAtOf(claude)),
    gaugeFrom("antigravity", "Antigravity", quotaFor("antigravity", snaps, now, { includeExpired: true }), now, savedAtOf(snaps["antigravity-usage"])),
    gaugeFrom("codex", "Codex", quotaFor("codex", snaps, now, { includeExpired: true }), now, savedAtOf(snaps["codex-usage"])),
    copilotGauge,
    gaugeFrom("groq", "Groq", groqReading, now, savedAtOf(snaps["groq-usage"])),
    gaugeFrom("zai", "Z.AI", zaiReading, now, savedAtOf(snaps["zai-usage"])),
    gaugeFrom("alibaba", "Alibaba", alibabaReading, now, savedAtOf(snaps["alibaba-usage"])),
    ...catalogGauges,
    ((g) => { // hours left reads better than a percent for Freebuff's session hours
      const w = windowsOf(fbSnap).find((x) => typeof (x as { used?: unknown }).used === "number" && typeof (x as { limit?: unknown }).limit === "number") as (UsageWindow & { used: number; limit: number }) | undefined;
      return w && !g.stale && g.pctLeft !== null ? { ...g, sub: `${Math.max(0, Math.round(w.limit - w.used))}/${Math.round(w.limit)}h free` } : g;
    })(gaugeFrom("freebuff", "Freebuff", fbReading, now, savedAtOf(fbSnap))),
  ];
  return out.map((g) => {
    const worker = g.id === "claude-5h" || g.id === "claude-week" ? "claude" : g.id;
    const cooldown = cooldownInfoFor(worker, jobs, now);
    if (!cooldown || cooldown.until <= now) return g;
    const from = clockLabel(cooldown.start);
    const to = clockLabel(cooldown.until);
    return { ...g, cooldownStart: cooldown.start, cooldownUntil: cooldown.until, sub: `cooling ${from}–${to}`, hint: `${g.hint} · cooldown ${from}–${to}` };
  });
}

export interface BrainNode {
  id: string;
  label: string;
  provider: ProviderMeta;
  kind: NodeKind;
  engine: boolean;
  active: boolean;
  enabled: boolean;
  status: NodeStatus;
  statusLabel: string;
  reason: string;
  degraded?: boolean;
  degradedReason?: string;
  authFailed: boolean;
  quota: QuotaReading;
  model: string;
  role: string;
  version: string | null;
  powers: string[];
  connectors: WorkerConnector[];
  supportsUnreal: boolean;
  unrealConnected: boolean | null;
  apiOnly: boolean;
  jobs: Job[];
  current?: Job;
  cooldownStart: number;
  cooldownUntil: number;
  dimmed: boolean;
  /** Orbit: running (inner ring), resting, blocked, degraded or off (outer orbit). */
  state: NodeState;
  /** Why a node is blocked, degraded or off, in a few words. */
  stateReason?: string;
  /** Quota used (highest window), coloured by level. */
  ring: QuotaRing;
}

export type NodeState = "running" | "resting" | "blocked" | "degraded" | "off";
export interface QuotaRing { pct: number | null; level: "ok" | "warn" | "crit" }

/**
 * The Orbit state of one node. Only a running or queued job of its own makes a node "running";
 * a busy Cortex core never does. Blocked = cooling, out of quota or a failed key; off = switched off or no key.
 */
export function nodeState(id: string, jobs: Job[], a: {
  enabled: boolean; available?: boolean; reason?: string; authFailed?: boolean; leftPct?: number | null; coolingUntil?: number; now?: number;
}): { state: NodeState; reason?: string } {
  const now = a.now ?? Date.now();
  const mine = jobs.filter((j) => j.worker === id).sort((x, y) => y.startedAt - x.startedAt);
  if (!a.enabled) return { state: "off", reason: "switched off" };
  if (a.authFailed) return { state: "blocked", reason: "key failed" };
  if (a.available === false) return { state: "off", reason: /key/i.test(a.reason ?? "") ? "no key" : (a.reason || "not available") };
  if (mine.some((j) => j.state === "running" || j.state === "queued")) return { state: "running" };
  if (a.leftPct !== undefined && a.leftPct !== null && a.leftPct <= 0) return { state: "blocked", reason: "out of quota" };
  if ((a.coolingUntil ?? 0) > now) return { state: "blocked", reason: `cooling until ${clockLabel(a.coolingUntil!)}` };
  let streak = 0;
  for (const j of mine) { if (j.state === "no_output") streak++; else break; }
  if (streak >= 2) return { state: "degraded", reason: `no output on ${streak} jobs` };
  return { state: "resting" };
}

/** Quota used on the busiest window; warn from 80 %, critical from 95 % or when the node is blocked. */
export function quotaRing(id: string, snaps: Record<string, Snapshot>, now = Date.now(), blocked = false): QuotaRing {
  const pct = quotaFor(id, snaps, now).usedPct;
  const level = blocked || (pct ?? 0) >= 95 ? "crit" : (pct ?? 0) >= 80 ? "warn" : "ok";
  return { pct, level };
}

const ORBIT_WINDOW_MS = 7 * 24 * 3600_000;
/** Orbit order: most jobs in the last 7 days first (the jobs given are the open project's), then by name. */
export function orbitOrder(ids: string[], jobs: Job[], now = Date.now()): string[] {
  const count = (id: string) => jobs.filter((j) => j.worker === id && now - j.startedAt <= ORBIT_WINDOW_MS).length;
  const name = (id: string) => shortNodeLabel(id, providerMeta(id).label);
  return [...ids].sort((a, b) => count(b) - count(a) || name(a).localeCompare(name(b)));
}

const COOLDOWN_MS = 10 * 60 * 1000;
const RATE_RE = /rate.?limit|quota|\b429\b|too many requests|usage limit|overloaded/i;

const clockLabel = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function cooldownInfoFor(worker: string, jobs: Job[], now = Date.now()): { start: number; until: number } | null {
  let best: { start: number; until: number } | null = null;
  for (const j of jobs) {
    if (j.worker !== worker) continue;
    const declaredUntil = j.cooldownUntil;
    let until: number | null = typeof declaredUntil === "number" && Number.isFinite(declaredUntil) ? declaredUntil : null;
    if (until === null && j.state === "error" && RATE_RE.test(j.error ?? "") && Number.isFinite(j.endedAt)) until = (j.endedAt ?? now) + COOLDOWN_MS;
    if (until === null || until <= 0) continue;
    const start = typeof j.cooldownStart === "number" && Number.isFinite(j.cooldownStart) ? j.cooldownStart : (j.endedAt ?? until - COOLDOWN_MS);
    if (!best || until > best.until) best = { start, until };
  }
  return best;
}

export function cooldownUntilFor(worker: string, jobs: Job[], now = Date.now()): number {
  return cooldownInfoFor(worker, jobs, now)?.until ?? 0;
}

export function deriveNodeStatus({
  enabled, leftPct, running, cooldownUntil, now = Date.now(), coreBusy = false,
}: { enabled: boolean; leftPct: number | null; running: boolean; cooldownUntil: number; now?: number; coreBusy?: boolean }): NodeStatus {
  if (!enabled) return "off";
  if (leftPct !== null && leftPct <= 0) return "exhausted";
  if (running || coreBusy) return "busy";
  if (cooldownUntil > now) return "cooldown";
  return "idle";
}

const countdown = (ms: number) => {
  const m = Math.max(1, Math.ceil(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

export function nodeStatusLabel(status: NodeStatus, cooldownUntil = 0, resetAt: string | null = null, now = Date.now(), authFailed = false): string {
  if (authFailed) return "AUTH FAILED";
  if (status === "cooldown") return `COOLDOWN ${countdown(cooldownUntil - now)}`;
  if (status === "exhausted") {
    const reset = resetIn(resetAt, now);
    return reset ? `EXHAUSTED · ${reset}` : "EXHAUSTED";
  }
  return status.toUpperCase();
}

export interface BrainLink {
  jobId: string;
  worker: string;
  mode: string;
  scope: string;
  reason: string;
  locked: string[];
}

export function buildLinks(jobs: Job[]): BrainLink[] {
  return jobs.filter((j) => j.state === "running").map((j) => ({
    jobId: j.id,
    worker: j.worker,
    mode: j.mode,
    scope: j.files?.length ? `${j.files.length} ${j.files.length === 1 ? "file" : "files"}` : "",
    reason: j.reason ?? "",
    locked: (j.powers ?? []).filter((p) => p === "blender" || p === "unreal"),
  }));
}

export interface BrainModel {
  /** Every engine, worker and helper except the active engine. */
  nodes: BrainNode[];
  /** The active Cortex engine: drawn as the core, never as a node. */
  core: BrainNode | null;
  engines: BrainNode[];
  workers: BrainNode[];
  helpers: BrainNode[];
  links: BrainLink[];
}

export function buildBrain({
  workers, jobs, snaps, eng, cortex, cli = [], now = Date.now(), catalog = providerCatalog,
}: {
  workers: WorkerInfo[];
  jobs: Job[];
  snaps: Record<string, Snapshot>;
  eng: EngineInfo;
  cortex: CortexActivityInfo;
  cli?: CliStatus[];
  now?: number;
  catalog?: ApiWorkerCatalogEntry[];
}): BrainModel {
  const byId = new Map(workers.map((w) => [w.id, w]));
  const cliKey = (id: string) => {
    const key = id === "claude" || id === "claude-fable" || id === "claude-sonnet" || id === "claude-haiku" ? "claude" : id === "antigravity" ? "agy" : id;
    return key;
  };
  const cliFor = (id: string) => cli.find((c) => c.id === cliKey(id))?.installed ?? null;
  const make = (id: string, kind: NodeKind, engine: boolean): BrainNode => {
    const w = byId.get(id);
    const enabled = engine && (id === "claude" || id === "claude-fable") ? true : !!w?.enabled;
    const mine = jobs.filter((j) => j.worker === id).sort((a, b) => b.startedAt - a.startedAt);
    let q = quotaFor(id, snaps, now);
    const authFailed = !!w?.authFailed || q.authFailed || authFailureFor(id, jobs);
    if (authFailed) q = withAuthFailure(q, true);
    const cooldown = cooldownInfoFor(id, jobs, now);
    const cooldownUntil = cooldown?.until ?? 0;
    const running = mine.some((j) => j.state === "running");
    let noOutputStreak = 0;
    for (const prior of mine) { if (prior.state === "no_output") noOutputStreak++; else break; }
    const degraded = noOutputStreak >= 2;
    const coreBusy = engine && eng.engine === id && (cortex.working || cortex.label === "delegating");
    // Claude is one executable and one weekly quota. The engine has no worker
    // row of its own, so its health must come from the same Claude worker probe
    // as Sonnet/Haiku instead of defaulting to disconnected.
    const representative = id === "claude" || id === "claude-fable" ? byId.get("claude-sonnet") || byId.get("claude-haiku") : w;
    // The executable probe is authoritative. The CLI list may still be loading,
    // so it must not turn a successful probe into a false failure.
    const connected = representative?.available !== false;
    const probeReason = representative?.reason || "";
    const state = workerAvailability({ id, enabled, connected, coolingUntil: cooldownUntil, quota: q, activeEngine: eng.engine, running, coreBusy, now, authFailed, probeReason, authReason: w?.authFailed ? w.reason : "" });
    const status = state.status;
    const meta = providerMeta(id, catalog);
    const model = engineModel(id as CortexEngine, eng) || w?.model || "—";
    return {
      id, label: shortNodeLabel(id, kind === "engine" ? meta.label : w?.label || meta.label),
      provider: meta, kind, engine, active: state.isCortex, enabled,
      status, statusLabel: nodeStatusLabel(status, cooldownUntil, q.resetsAt, now, authFailed),
      reason: state.reason || "", degraded, ...(degraded ? { degradedReason: `no output on ${noOutputStreak} consecutive jobs` } : {}), authFailed, quota: q, model, role: w?.strengths?.length ? w.strengths.slice(0, 2).join(" · ") : engine ? "Cortex advisor" : "—",
      version: cliFor(id), powers: w?.powers ?? [], connectors: w?.connectors ?? [],
      supportsUnreal: !!w?.supportsUnreal, unrealConnected: w?.unrealConnected ?? null, apiOnly: !!w?.apiOnly,
      jobs: mine, current: mine.find((j) => j.state === "running"), cooldownStart: cooldown?.start ?? 0, cooldownUntil,
      dimmed: status === "exhausted" || status === "cooldown" || status === "off",
      ...((o) => ({ state: o.state, ...(o.reason ? { stateReason: o.reason } : {}), ring: quotaRing(id, snaps, now, o.state === "blocked") }))(
        nodeState(id, jobs, { enabled, available: connected, reason: probeReason, authFailed, leftPct: q.leftPct, coolingUntil: cooldownUntil, now })),
    };
  };
  const engines = (eng.engine === "claude-fable" ? [eng.engine, ...ENGINE_ORDER] : ENGINE_ORDER).map((id) => make(id, "engine", true));
  const engineSet = new Set<string>(ENGINE_ORDER);
  const outer = workers.filter((w) => !engineSet.has(w.id) && w.id !== "groq").map((w) => make(w.id, "worker", false));
  const named = ["claude-haiku", "antigravity", "local-llm"];
  outer.sort((a, b) => {
    const ai = named.indexOf(a.id); const bi = named.indexOf(b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.label.localeCompare(b.label);
  });
  const helpers = byId.has("groq") ? [make("groq", "helper", false)] : [];
  const all = [...engines, ...outer, ...helpers];
  return { nodes: all.filter((n) => !n.active), core: all.find((n) => n.active) ?? null, engines, workers: outer, helpers, links: buildLinks(jobs) };
}

export interface PlanStep {
  current: string;
  next: string;
  done: number;
  total: number;
}

/** Read-only checklist parser. A missing file is null; a plan without checkboxes falls back to its first line. */
/** The checklist lines of plan.md ("- [ ] step", "- [x] step (jobId)"). */
export function planRows(plan: string | null | undefined): { done: boolean; text: string }[] {
  if (typeof plan !== "string") return [];
  return plan.split(/\r?\n/).map((line) => {
    const m = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    return m ? { done: m[1]!.toLowerCase() === "x", text: m[2]!.trim() } : null;
  }).filter((r): r is { done: boolean; text: string } => !!r && !!r.text);
}

/**
 * Open plan steps addressed to the user ("Alex: pick the VFX route", "You: ...").
 * Cortex parks things for the user in the plan, so they belong in Your input too.
 */
export function userPlanSteps(plan: string | null | undefined, userName = "", answered: string[] = []): string[] {
  const names = ["you", "user", userName.trim().toLowerCase()].filter(Boolean);
  const done = new Set(answered.map((id) => id.toUpperCase()));
  return planRows(plan).filter((r) => !r.done).map((r) => {
    const m = /^([A-Za-z][\w .'-]{0,30}?)\s*:\s*(.+)$/.exec(r.text);
    if (!m || !names.includes(m[1]!.toLowerCase())) return null;
    // A step that only points at cards the user already answered is stale (12 Nov: D-32 to D-35).
    const ids = m[2]!.match(/\bD-\d+\b/gi) ?? [];
    return ids.length && ids.every((id) => done.has(id.toUpperCase())) ? null : m[2]!.trim();
  }).filter((t): t is string => !!t);
}

export function parsePlan(plan: string | null | undefined): PlanStep | null {
  if (typeof plan !== "string" || !plan.trim()) return null;
  const rows = planRows(plan);
  if (!rows.length) {
    const first = plan.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean);
    return first ? { current: first, next: "", done: 0, total: 0 } : null;
  }
  const open = rows.filter((r) => !r.done);
  if (!open.length) return { current: "Plan complete", next: "", done: rows.length, total: rows.length };
  return { current: open[0]!.text, next: open[1]?.text ?? "", done: rows.length - open.length, total: rows.length };
}

export interface ActivityItem { id: string; at: number; worker: string; state: string; text: string; detail: string }

/** Console Activity rows: "Claude Sonnet · no output" plus what the job was, not "claude-sonnet no_output". */
export function recentActivity(jobs: Job[], nameOf: (worker: string) => string = (w) => w): ActivityItem[] {
  return [...jobs].sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)).slice(0, 20).map((j) => ({
    id: j.id, at: j.endedAt ?? j.startedAt, worker: j.worker, state: j.state,
    text: `${nameOf(j.worker)} · ${j.state === "running" ? "started" : j.state.replace(/_/g, " ")}`,
    detail: jobTitle(j),
  }));
}

export type RecentKind = "job" | "routing" | "engine" | "exit" | "delegate";
export interface RecentEvent { id: string; type: "engine" | "exit"; at: number; title: string; detail?: string }
export interface RecentItem {
  id: string; type: RecentKind; at: number; title: string;
  worker?: string; state?: string; jobId?: string; error?: string; detail?: string;
}

/** A job's task as a short title, without the "TASK" header line Cortex puts first. */
export function jobTitle(j: Pick<Job, "task" | "worker">): string {
  return String(j.task || j.worker).replace(/^\s*TASK\s*[:-]?\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 80) || j.worker;
}

/** The sidebar list: terminal jobs (one row each, the routing reason as detail), engine switches, exit notices and the latest rejected delegate. */
export function recentItems(jobs: Job[], events: RecentEvent[] = [], limit = 10, delegates: DelegateAttempt[] = []): RecentItem[] {
  const final = new Set(["done", "no_changes", "no_output", "error", "timeout", "cancelled"]);
  const out: RecentItem[] = [];
  for (const j of jobs) {
    if (!final.has(j.state)) continue;
    out.push({
      id: `job:${j.id}`, type: "job", at: j.endedAt ?? j.startedAt, worker: j.worker,
      // The result says what happened; a task's opening words ("On the open map ...") did not (22 Nov).
      title: j.summary?.replace(/\s+/g, " ").trim().slice(0, 80) || jobTitle(j), state: j.state,
      jobId: j.id, error: j.error, detail: [jobTitle(j), j.reason ? `Routed to ${j.worker}: ${j.reason}` : ""].filter(Boolean).join(" · "),
    });
  }
  for (const e of events) out.push({ id: e.id, type: e.type, at: e.at, title: e.title, detail: e.detail, state: e.type });
  const rejected = delegates.filter((d) => !d.accepted).sort((a, b) => b.at - a.at)[0];
  if (rejected) out.push({
    id: `delegate:${rejected.id}`, type: "delegate", at: rejected.at,
    worker: rejected.worker ?? "local", state: "rejected",
    title: `Delegate rejected: ${rejected.worker ?? "unknown worker"}`,
    detail: rejected.rejectionReason || "No rejection reason was recorded.",
  });
  return out.sort((a, b) => b.at - a.at).slice(0, Math.max(1, limit));
}

export interface TokenRow { worker: string; input: number; output: number; total: number }

/** Only usage actually recorded on jobs that started today. Never estimates a provider balance. */
export function tokenUsageToday(jobs: Job[], now = Date.now()): TokenRow[] {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const rows = new Map<string, TokenRow>();
  for (const j of jobs) {
    if (j.startedAt < start.getTime()) continue;
    const input = j.usage?.inputTokens ?? 0;
    const output = j.usage?.outputTokens ?? 0;
    if (!input && !output) continue;
    const row = rows.get(j.worker) ?? { worker: j.worker, input: 0, output: 0, total: 0 };
    row.input += input; row.output += output; row.total += input + output;
    rows.set(j.worker, row);
  }
  return [...rows.values()].sort((a, b) => b.total - a.total);
}

export interface SystemOverview {
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  errorsToday: number;
}

/** No system-resource collector exists, so those readings stay null with an explicit reason in the UI. */
export function systemOverview(jobs: Job[], now = Date.now()): SystemOverview {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return {
    cpu: null, memory: null, disk: null,
    errorsToday: jobs.filter((j) => (j.state === "error" || j.state === "timeout") && (j.endedAt ?? j.startedAt) >= start.getTime()).length,
  };
}

export interface CortexSummary {
  engine: string;
  model: string;
  state: string;
  active: number;
  plan: PlanStep | null;
  ha: string;
}

export function cortexSummary({ eng, cortex, jobs, plan, snaps }: {
  eng: EngineInfo; cortex: CortexActivityInfo; jobs: Job[]; plan: PlanStep | null; snaps: Record<string, Snapshot>;
}): CortexSummary {
  const haRaw = (snaps["home-assistant"]?.data as { status?: unknown } | undefined)?.status;
  return {
    engine: eng.engine, model: engineModel(eng.engine, eng), state: cortex.label,
    active: jobs.filter((j) => j.state === "running" || j.state === "queued").length,
    plan,
    ha: typeof haRaw === "string" ? haRaw : "not-configured",
  };
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function agoShort(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

/** Display a project path with native Windows separators without rewriting POSIX paths. */
export function nativePath(path: string): string {
  if (!path) return path;
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")) return path.replace(/\//g, "\\");
  return path;
}

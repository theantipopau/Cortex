import type { AllowedCommandsInfo, AttentionSnapshot, CliStatus, ExitNotice, Job, TaskView, WorkerConnector, WorkerInfo } from "../api";
import type { Snapshot } from "../../overlay/types";
import { ageLabel, getProviderCatalog, type BrainNode, type Gauge } from "./model";

export type AttentionSeverity = "critical" | "action" | "degraded" | "info";
export type AttentionState = "active" | "acknowledged" | "resolved";
export type AttentionKind =
  | "stale" | "probe" | "worker" | "cooldown" | "auth" | "no_changes" | "no_output"
  | "allowed" | "review" | "policy" | "unexpected_change" | "exit" | "connector" | "task" | "update";
export type AttentionTarget = "job" | "task" | "worker" | "usage" | "provider" | "allowed" | "exit" | "connector" | "setup";

export interface AttentionAction {
  label: string;
  target: AttentionTarget;
  jobId?: string;
  taskId?: string;
  workerId?: string;
}

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  severity: AttentionSeverity;
  category: string;
  title: string;
  detail: string;
  sourceId: string;
  detectedAt: number;
  updatedAt: number;
  state: AttentionState;
  action: AttentionAction;
  fixHint: string;
  /** Acknowledging stores this value; a different fingerprint reactivates the item. */
  fingerprint: string;
}

export const ATTENTION_STALE_MS = 2 * 60 * 60 * 1000;
export const ATTENTION_WINDOW_MS = 6 * 60 * 60 * 1000;
export const ATTENTION_GROUPS: { severity: AttentionSeverity; label: string }[] = [
  { severity: "critical", label: "Critical" },
  { severity: "action", label: "Action required" },
  { severity: "degraded", label: "Degraded" },
  { severity: "info", label: "Informational" },
];
const RANK: Record<AttentionSeverity, number> = { critical: 0, action: 1, degraded: 2, info: 3 };
const AUTH_REASON = /auth failed|unauthori[sz]ed|\b401\b|\b403\b|invalid key|replace key/i;
// claude-usage is a legacy collector fallback with no approved token reader.
// The rendered Claude pane probe is the real probe; its no-data must not be
// outranked by the fallback's permanent no-data event.
const PROBE_SOURCES = new Set(["claude-pane-usage", "antigravity-usage", "codex-usage", "copilot-usage", "groq-usage", "zai-usage", "alibaba-usage", "freebuff-usage"]);

const recent = (at: number | undefined, cutoff: number) => typeof at === "number" && Number.isFinite(at) && at >= cutoff;
const probeFamily = (id: string) => {
  const base = id.replace(/-(5h|week)$/, "").replace(/-usage$/, "");
  return /^claude(?:-pane)?$/.test(base) ? "claude" : base;
};

/** Renderer-only fallback for fixtures and tests; the app uses the main store. */
export const emptyAttentionSnapshot = (): AttentionSnapshot => ({
  revision: 0, generatedAt: Date.now(), items: [], acknowledged: {}, resolved: [],
  counts: { active: 0, acknowledged: 0, resolved: 0, total: 0 },
});

export function localAttentionSnapshot(items: AttentionItem[]): AttentionSnapshot {
  return {
    revision: 0, generatedAt: Date.now(), items, acknowledged: {}, resolved: [],
    counts: { active: items.length, acknowledged: 0, resolved: 0, total: items.length },
  };
}

/** One current condition list for the desktop and (read-only) the wall. */
export function attentionItems({
  gauges: readings, nodes, jobs, snaps, allowed = null, workers = [], exitNotice = null, tasks = null, cli = [], now = Date.now(),
}: {
  gauges: Gauge[];
  nodes: BrainNode[];
  jobs: Job[];
  snaps: Record<string, Snapshot>;
  allowed?: AllowedCommandsInfo | null;
  workers?: WorkerInfo[];
  exitNotice?: ExitNotice | null;
  cliUpdate?: string | null;
  cli?: CliStatus[];
  tasks?: TaskView[] | null;
  now?: number;
}): AttentionItem[] {
  const cutoff = now - ATTENTION_WINDOW_MS;
  const items: AttentionItem[] = [];
  const push = (item: Omit<AttentionItem, "state" | "updatedAt">) => {
    const next: AttentionItem = { ...item, updatedAt: item.detectedAt, state: "active" };
    items.push(next);
    return next;
  };
  const staleByFamily = new Map<string, AttentionItem[]>();

  for (const g of readings) {
    if (g.pctLeft === null || g.savedAt === null || now - g.savedAt <= ATTENTION_STALE_MS) continue;
    const item = push({
      id: `stale:${g.id}`, kind: "stale", severity: "degraded", category: "Usage",
      title: `${g.label} reading is stale`,
      detail: `Last saved ${ageLabel(now - g.savedAt)}${g.probeReason ? `. Latest probe failed: ${g.probeReason}` : "."}`,
      sourceId: g.id, detectedAt: g.savedAt, action: { label: "Refresh usage", target: "usage" },
      fixHint: "Refresh usage or run the provider probe.",
      fingerprint: `stale|${g.savedAt}`,
    });
    const family = probeFamily(g.id);
    staleByFamily.set(family, [...(staleByFamily.get(family) || []), item]);
  }

  // Only the newest probe in a provider family is a current condition. An
  // older no-data result is a historical event even if no newer result has
  // arrived yet; it must not stay in the list just because it is under 6h old.
  const latestProbe = new Map<string, { source: string; snap: Snapshot }>();
  for (const [source, snap] of Object.entries(snaps)) {
    if (!snap || !Number.isFinite(snap.at)) continue;
    if (!PROBE_SOURCES.has(source) && !getProviderCatalog().some((c) => source === `${c.id}-usage`)) continue;
    const family = probeFamily(source);
    const previous = latestProbe.get(family);
    if (!previous || snap.at > previous.snap.at || (snap.at === previous.snap.at && snap.health !== "no-data")) {
      latestProbe.set(family, { source, snap });
    }
  }
  for (const [family, { source, snap }] of latestProbe) {
    if (snap.health !== "no-data") continue;
    const reason = typeof (snap.data as { reason?: unknown } | null | undefined)?.reason === "string"
      ? String((snap.data as { reason: string }).reason) : "";
    const stale = staleByFamily.get(family) || [];
    if (stale.length) {
      // The stale reading and the failed refresh are one condition, not two.
      for (const item of stale) {
        item.detail = `${item.detail} Latest probe returned no data: ${reason || "no usage reading"}.`;
        item.fingerprint = `${item.fingerprint}|probe|${snap.at}|${reason}`;
      }
      continue;
    }
    push({
      id: `probe:${source}`, kind: "probe", severity: "info", category: "Probe",
      title: `${source} probe returned no data`, detail: reason || "The probe ran without a usage reading.",
      sourceId: source, detectedAt: snap.at, action: { label: "View usage", target: "usage" },
      fixHint: "Re-run the probe or sign in to the provider.",
      fingerprint: `probe|${snap.at}|${reason}`,
    });
  }

  for (const c of cli) {
    if (!c.modelNote) continue;
    push({
      id: `update:models:${c.id}`, kind: "update", severity: "degraded", category: "Update",
      title: "Claude Code is too old for the newest models", detail: c.modelNote,
      sourceId: c.id, detectedAt: now, action: { label: "Open workers", target: "worker" },
      fixHint: "Update Claude Code, then restart Cortex. WinGet can lag behind npm and the native installer.",
      fingerprint: `models|${c.installed}`,
    });
  }

  const authSeen = new Set<string>();
  const laterSuccess = (worker: string, after: number | null) => after !== null
    && jobs.some((j) => j.worker === worker && j.state === "done" && (j.endedAt ?? j.startedAt) > after);
  for (const n of nodes) {
    if (n.authFailed) {
      authSeen.add(n.id);
      const after = readings.find((g) => g.id === n.id)?.savedAt ?? null;
      if (laterSuccess(n.id, after)) continue;
      // A CLI that is signed out has no key to replace: Setup check (the top of Settings) has its Sign in button.
      if (/^signed out/.test(n.reason ?? "")) {
        push({
          id: `auth:${n.id}`, kind: "auth", severity: "action", category: "Provider",
          title: `${n.label} is signed out`, detail: n.reason ?? "",
          sourceId: n.id, detectedAt: now, action: { label: "Sign in", target: "setup", workerId: n.id },
          fixHint: "Press Sign in beside it in Settings → Setup check.",
          fingerprint: `auth|${n.reason}`,
        });
        continue;
      }
      push({
        id: `auth:${n.id}`, kind: "auth", severity: "critical", category: "Provider",
        title: `${n.label} authentication failed`, detail: n.reason || "The provider rejected the saved credential.",
        sourceId: n.id, detectedAt: now, action: { label: "Replace key", target: "provider", workerId: n.id },
        fixHint: "Replace the API key in Settings → Providers.",
        fingerprint: `auth|${n.reason || AUTH_REASON.source}`,
      });
      continue;
    }
    if (!n.enabled) continue;
    if (n.cooldownUntil > now) {
      push({
        id: `cooldown:${n.id}`, kind: "cooldown", severity: "degraded", category: "Worker",
        title: `${n.label} is cooling down`,
        detail: `Available again at ${new Date(n.cooldownUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`,
        sourceId: n.id, detectedAt: n.cooldownUntil - 10 * 60 * 1000,
        action: { label: "View provider", target: "provider", workerId: n.id },
        fixHint: "Use another worker or wait for the cooldown.",
        fingerprint: `cooldown|${n.cooldownUntil}`,
      });
    }
    if (n.degraded) {
      push({
        id: `degraded:${n.id}`, kind: "no_output", severity: "degraded", category: "Worker",
        title: `${n.label} is producing empty jobs`, detail: n.degradedReason || "Two consecutive jobs returned no output.",
        sourceId: n.id, detectedAt: now, action: { label: "Inspect jobs", target: "worker", workerId: n.id },
        fixHint: "Inspect the job diagnostics, then retry or route to another worker.",
        fingerprint: `degraded|${n.degradedReason}`,
      });
    }
  }

  // Claude, Sonnet and Haiku share one executable and one weekly quota. Group
  // the same cause once and name every affected worker instead of emitting
  // three indistinguishable cards. A different worker/reason stays separate.
  const workerGroups = new Map<string, BrainNode[]>();
  for (const n of nodes) {
    if (!n.enabled || (n.status !== "off" && n.status !== "exhausted")) continue;
    const key = `${n.status}|${n.provider.provider}|${n.reason || n.statusLabel}`;
    workerGroups.set(key, [...(workerGroups.get(key) || []), n]);
  }
  for (const group of workerGroups.values()) {
    const first = group[0]!;
    const labels = group.map((n) => n.label);
    const reset = group.find((n) => n.quota.resetsAt)?.quota.resetsAt ?? null;
    const resetText = reset ? new Date(reset).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
    const title = group.length > 1 && first.id.startsWith("claude")
      ? (first.status === "exhausted" ? "Claude quota exhausted" : "Claude is unavailable")
      : `${first.label} is unavailable`;
    const detail = group.length > 1 ? `Affects ${labels.join(", ")}. ${first.reason || first.statusLabel}` : first.reason || first.statusLabel;
    const hint = first.status === "exhausted"
      ? resetText ? `Claude week resets ${resetText}; use another worker until then.` : "Wait for the quota reset or use another worker."
      : "Fix the worker executable or launch probe, then retry.";
    push({
      id: group.length === 1 ? `worker:${first.id}` : `worker-group:${first.status}:${encodeURIComponent(first.provider.provider)}`,
      kind: "worker", severity: "action", category: "Worker", title, detail,
      sourceId: group.map((n) => n.id).join(","), detectedAt: now,
      action: group.length > 1 && first.status === "exhausted"
        ? { label: "View usage", target: "usage" }
        : { label: "Open worker", target: "worker", workerId: first.id },
      fixHint: hint,
      fingerprint: `worker|${first.status}|${first.reason}${group.length > 1 ? `|${group.map((n) => n.id).join(",")}` : ""}`,
    });
  }

  for (const g of readings) {
    if (!g.authFailed) continue;
    const id = g.id.replace(/-(5h|week)$/, "");
    if (authSeen.has(id)) continue;
    const after = typeof g.savedAt === "number" ? g.savedAt : null;
    if (laterSuccess(id, after)) continue;
    authSeen.add(id);
    push({
      id: `auth:${g.id}`, kind: "auth", severity: "critical", category: "Provider",
      title: `${g.label} authentication failed`, detail: g.hint,
      sourceId: g.id, detectedAt: now, action: { label: "Replace key", target: "provider", workerId: id },
      fixHint: "Replace the API key in Settings → Providers.",
      fingerprint: `auth|${g.hint}`,
    });
  }

  // A task owns its linked jobs' review and failure attention. Emit one task
  // item instead of a job result card plus the same condition again.
  const taskByJob = new Map<string, TaskView>();
  for (const task of tasks || []) for (const jobId of task.linkedJobIds) taskByJob.set(jobId, task);
  const named = (id: string) => workers.find((w) => w.id === id)?.label ?? nodes.find((n) => n.id === id)?.label ?? id;
  const recovered = (j: Job) => jobs.some((o) => o.worker === j.worker && o.state === "done" && (o.endedAt ?? 0) > (j.endedAt ?? j.startedAt));
  for (const j of jobs) {
    const at = j.endedAt ?? j.startedAt;
    if (!recent(at, cutoff)) continue;
    if (taskByJob.has(j.id)) continue;
    if (j.state === "no_output" && !recovered(j)) {
      push({
        id: `no_output:${j.id}`, kind: "no_output", severity: "action", category: "Job",
        title: `${named(j.worker)} returned no output`, detail: j.summary || j.lastLine || "The turn finished without assistant text or a tool call.",
        sourceId: j.id, detectedAt: at, action: { label: "Open job", target: "job", jobId: j.id },
        fixHint: "Open the diagnostics, then retry or route to another worker.",
        fingerprint: `no_output|${j.id}`,
      });
    }
    if (j.state === "no_changes") {
      push({
        id: `no_changes:${j.id}`, kind: "no_changes", severity: "info", category: "Job",
        title: `${named(j.worker)} changed nothing`, detail: j.summary || j.lastLine || "The worker finished without changing files.",
        sourceId: j.id, detectedAt: at, action: { label: "Open job", target: "job", jobId: j.id },
        fixHint: "Check the output, then retry with a narrower task.",
        fingerprint: `no_changes|${j.id}`,
      });
    }
    if (j.state === "done" && j.result && !Number.isFinite(j.resultReadAt)) {
      push({
        id: `review:${j.id}`, kind: "review", severity: "action", category: "Job",
        title: `${named(j.worker)} result is waiting`, detail: j.summary || j.result.replace(/\s+/g, " ").slice(0, 180),
        sourceId: j.id, detectedAt: at, action: { label: "Open result", target: "job", jobId: j.id },
        fixHint: "Open the result, review the changes, then accept or retry.",
        fingerprint: `review|${j.resultReadAt ?? "unread"}`,
      });
    }
    if (j.policyViolation) {
      const files = j.policyViolation.files || [];
      push({
        id: `policy:${j.id}`, kind: "policy", severity: "critical", category: "Policy",
        title: "Read job modified the project",
        detail: `${named(j.worker)} job ${j.id} changed ${files.length} path${files.length === 1 ? "" : "s"}: ${files.slice(0, 4).join(", ")}${files.length > 4 ? "…" : ""}`,
        sourceId: j.id, detectedAt: at, action: { label: "Review files", target: "job", jobId: j.id },
        fixHint: "Review the exact changed files; a read job must not write to the project.",
        fingerprint: `policy|${files.join("|")}`,
      });
    }
    if (j.unexpectedChange) {
      const files = j.unexpectedChange.files || [];
      push({
        id: `unexpected:${j.id}`, kind: "unexpected_change", severity: "degraded", category: "Policy",
        title: "Read job had unattributed changes",
        detail: `${files.length} path${files.length === 1 ? "" : "s"} changed during the read job (${j.unexpectedChange.confidence} attribution): ${files.slice(0, 4).join(", ")}${files.length > 4 ? "…" : ""}`,
        sourceId: j.id, detectedAt: at, action: { label: "Review files", target: "job", jobId: j.id },
        fixHint: "Check the exact files and job timeline; another job or the user may have made this change.",
        fingerprint: `unexpected|${j.unexpectedChange.confidence}|${files.join("|")}`,
      });
    }
  }

  for (const task of tasks || []) {
    if (task.archived || task.status !== "awaiting_review") continue;
    const at = task.latestJob?.endedAt ?? task.updatedAt;
    if (!recent(at, cutoff)) continue;
    const unread = task.resultReadAt === null;
    const critical = task.warnings.some((warning) => warning.severity === "critical");
    push({
      id: `task-review:${task.id}`, kind: "task", severity: unread || critical ? "action" : "info", category: "Task",
      title: unread ? "Task result is waiting" : "Task is ready for acceptance",
      detail: unread
        ? `${task.title} · result not opened yet. Opening it does not accept the task.`
        : `${task.title} · result opened; the review decision is still pending.`,
      sourceId: task.id, detectedAt: at,
      action: { label: "Review task", target: "task", taskId: task.id },
      fixHint: "Open the task, check the observed evidence, then accept or request changes.",
      fingerprint: `task-review|${task.resultReadAt ?? "unread"}|${task.review.state}|${task.updatedAt}`,
    });
  }

  if (allowed) {
    if (!allowed.exists) {
      push({
        id: "allowed:missing", kind: "allowed", severity: "action", category: "Settings",
        title: "Allowed commands file is missing", detail: allowed.file,
        sourceId: allowed.file, detectedAt: now, action: { label: "Open Cortex settings", target: "allowed" },
        fixHint: "Add trusted commands in Settings → Cortex → Allowed commands.",
        fingerprint: "allowed|missing",
      });
    } else if (allowed.error) {
      push({
        id: "allowed:error", kind: "allowed", severity: "critical", category: "Settings",
        title: "Allowed commands could not be read", detail: allowed.error,
        sourceId: allowed.file, detectedAt: now, action: { label: "Open Cortex settings", target: "allowed" },
        fixHint: "Fix the JSON in Settings → Cortex → Allowed commands, then save it again.",
        fingerprint: `allowed|error|${allowed.error}`,
      });
    } else if (allowed.commands.length === 0) {
      push({
        id: "allowed:empty", kind: "allowed", severity: "info", category: "Settings",
        title: "Allowed commands list is empty", detail: allowed.file,
        sourceId: allowed.file, detectedAt: now, action: { label: "Open Cortex settings", target: "allowed" },
        fixHint: "Add a command or leave shell power off for this project.",
        fingerprint: "allowed|empty",
      });
    }
    const unapproved = allowed.unapproved || [];
    if (unapproved.length) {
      push({
        id: "allowed:unapproved", kind: "allowed", severity: "action", category: "Settings",
        title: "Allowed commands changed outside Settings",
        detail: unapproved.slice(0, 3).join(", ") + (unapproved.length > 3 ? ` (+${unapproved.length - 3})` : ""),
        sourceId: allowed.file, detectedAt: now, action: { label: "Review in Cortex settings", target: "allowed" },
        fixHint: "Save the list in Settings to approve it, or remove the commands.",
        fingerprint: `allowed|unapproved|${[...unapproved].sort().join("|")}`,
      });
    }
  }

  const jobsForPower = (power: string) => jobs.filter((j) =>
    (j.state === "running" || j.state === "queued") && (j.powers || []).includes(power));
  const connectorGroups = new Map<string, { workers: WorkerInfo[]; connector: WorkerConnector; jobs: Job[] }>();
  for (const w of workers) {
    for (const c of w.connectors || []) {
      if (!c.power) continue;
      const requested = jobsForPower(c.power);
      const relevant = !!c.sourceWarning || c.status === "not configured" || c.status === "configuration failure" || (c.status === "editor offline" && requested.length > 0);
      if (!relevant) continue;
      const key = `${c.name}|${c.status}|${c.reason || ""}|${c.sourceWarning || ""}`;
      const group = connectorGroups.get(key) || { workers: [], connector: c, jobs: requested };
      if (!group.workers.some((x) => x.id === w.id)) group.workers.push(w);
      group.jobs = group.jobs.length ? group.jobs : requested;
      connectorGroups.set(key, group);
    }
  }
  for (const group of connectorGroups.values()) {
    const { connector: c, workers: affected, jobs: requested } = group;
    const labels = affected.map((w) => w.label);
    const severity = c.sourceWarning
      ? (requested.length ? "action" : "degraded")
      : requested.length ? (c.status === "editor offline" ? "degraded" : "action") : c.status === "configuration failure" ? "degraded" : "info";
    const title = c.sourceWarning ? `${c.name} uses a recovered definition`
      : c.status === "not configured" ? `${c.name} is not configured`
        : c.status === "configuration failure" ? `${c.name} configuration is invalid` : `${c.name} is offline`;
    const who = labels.length > 1 ? `Affects ${labels.join(", ")}. ` : `${labels[0]} · `;
    const request = requested.length ? ` Requested by ${requested.map((j) => j.id).join(", ")}.` : " No active job requested this connector.";
    const hint = c.sourceWarning ? "Repair the source JSON shown in Settings → Cortex → Editor connectors. Cortex can read this recovered definition, but the source app may not."
      : c.status === "not configured" ? "Configure the connector; opening the worker drawer does not repair it."
        : c.status === "configuration failure" ? "Fix the registration shown in Settings → Cortex → Editor connectors, then retry."
          : "Start the editor or connector, then retry the blocked work.";
    push({
      id: `connector:${encodeURIComponent(c.name)}:${encodeURIComponent(c.reason || c.status)}`,
      kind: "connector", severity, category: "Connector", title,
      detail: `${who}${c.sourceWarning || c.reason || `${c.name} is not available.`}${request}`,
      sourceId: labels.join(", "), detectedAt: now,
      action: c.status === "editor offline" && requested[0] && !c.sourceWarning
        ? { label: "Open job", target: "job", jobId: requested[0].id }
        : { label: "Configure", target: "connector" },
      fixHint: hint,
      fingerprint: `connector|${c.name}|${c.status}|${c.reason || ""}|${c.sourceWarning || ""}|${labels.join(",")}|${requested.length > 0}`,
    });
  }

  if (exitNotice) {
    const at = exitNotice.at ? Date.parse(exitNotice.at) : now;
    push({
      id: `exit:${exitNotice.at || "current"}`, kind: "exit", severity: "critical", category: "Application",
      title: "Cortex closed unexpectedly", detail: exitNotice.reason,
      sourceId: "exit.log", detectedAt: Number.isFinite(at) ? at : now,
      action: { label: "Open exit.log", target: "exit" },
      fixHint: "Read exit.log, fix the cause, then relaunch.",
      fingerprint: `exit|${exitNotice.reason}`,
    });
  }

  return items.sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.detectedAt - a.detectedAt);
}

export function splitAttention(items: AttentionItem[], acknowledged: Record<string, string> = {}) {
  const active: AttentionItem[] = [];
  const acked: AttentionItem[] = [];
  for (const item of items) {
    if (acknowledged[item.id] === item.fingerprint) acked.push({ ...item, state: "acknowledged" });
    else active.push(item);
  }
  return { active, acknowledged: acked };
}

export function attentionBadgeCount(items: AttentionItem[], acknowledged: Record<string, string> = {}): number {
  return splitAttention(items, acknowledged).active.length;
}

/** The wall is a read-only projection: no actions, acknowledgements or new calculations. */
export function wallAttention(items: AttentionItem[], acknowledged: Record<string, string> = {}, limit = 5) {
  const { active } = splitAttention(items, acknowledged);
  return {
    count: active.length,
    items: active.slice(0, limit).map((i) => ({ id: i.id, severity: i.severity, title: i.title, detail: i.detail, detectedAt: i.detectedAt })),
  };
}

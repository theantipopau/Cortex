import type { Decision, Job, WorkerInfo } from "../api";
import { jobTitle, planRows, userPlanSteps } from "./model";
import { clip } from "./now-line";

export interface SummaryItem { done: boolean; text: string; jobId?: string }
export interface SummarySection { id: "you" | "now" | "done" | "next" | "problems" | "reports"; title: string; items: SummaryItem[] }
export interface Summary { sections: SummarySection[]; fromCortex: boolean }

const FAILED = new Set(["error", "timeout", "cancelled"]);
const FINISHED = new Set(["done", "no_changes", "no_output", ...FAILED]);

/**
 * Plain words from plan or job text: drops IDs, paths, line refs and bracketed
 * detail, keeps the first sentences. Only a fallback: Cortex writes summary.md itself.
 */
export function plain(text: string, max = 150, sentences = 1): string {
  const t = String(text)
    .replace(/\([^()]*\)/g, " ").replace(/\([^()]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b(?:tsk_\w+|D-\d+|[0-9a-f]{8})\b:?/gi, " ")
    .replace(/\S+[\\/]\S+|\S+\.(?:py|cpp|h|md|json|ini|uasset|umap|txt|csv|ts|js)\b|:\d+(?:-\d+)?\b/gi, " ")
    .replace(/\s*(?:->|=>|→)\s*/g, ", then ")
    .replace(/^\s*(?:you|user|alex|[A-Z][a-z]+)\s*:\s*/, "")
    .replace(/\s+([,.;])/g, "$1").replace(/([,;])\s*(?=[,;])/g, "").replace(/\s+/g, " ")
    .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, "");
  const parts = t.match(/.+?(?:[.!?](?=\s|$)|$)/g) ?? [t];
  const out = clip(parts.slice(0, sentences).join(" ").replace(/\s+/g, " ").trim(), max);
  return out ? out[0]!.toUpperCase() + out.slice(1) : "";
}

export interface SessionGoal { text: string; source: "autopilot" | "cortex" | "plan" }

/**
 * What this session is for, shown above the Summary (3.1.2): the running Autopilot goal, else the
 * "## Goal" line Cortex writes in summary.md, else plan.md's title without its "Autopilot <date> run <id>:" prefix.
 */
export function sessionGoal({ runGoal, summaryMd, planText }: { runGoal: string | null | undefined; summaryMd: string | null; planText: string | null }): SessionGoal | null {
  if (runGoal && runGoal.trim()) return { text: clip(runGoal.replace(/\s+/g, " ").trim(), 220), source: "autopilot" };
  if (summaryMd) {
    const lines = summaryMd.split(/\r?\n/);
    const at = lines.findIndex((l) => /^#{1,3}\s*goal\b/i.test(l));
    if (at >= 0) {
      const body: string[] = [];
      for (const l of lines.slice(at + 1)) { if (/^#/.test(l)) break; const t = l.replace(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?/, "").trim(); if (t) body.push(t); }
      if (body.length) return { text: clip(body.join(" "), 220), source: "cortex" };
    }
  }
  const title = (planText ?? "").split(/\r?\n/).find((l) => /^#\s+\S/.test(l));
  if (title) {
    const t = title.replace(/^#\s+/, "").replace(/^autopilot\b[^:]*:\s*/i, "").trim();
    if (t) return { text: clip(t[0]!.toUpperCase() + t.slice(1), 220), source: "plan" };
  }
  return null;
}

const TITLES = { done:"Done lately", now: "Doing now", next: "Coming next", problems: "Problems and risks" } as const;

/** "## Done / ## Now / ## Next / ## Problems" checklists from .cortex/summary.md. */
function parseSummaryMd(md: string): SummarySection[] {
  const map: Partial<Record<keyof typeof TITLES, SummarySection>> = {};
  let cur: SummarySection | null = null;
  for (const line of md.split(/\r?\n/)) {
    const h = /^#{1,3}\s*(done|now|next|problems?)\b/i.exec(line);
    if (h) {
      const id = h[1]!.toLowerCase().replace(/^problem$/, "problems") as keyof typeof TITLES;
      cur = map[id] ??= { id, title: TITLES[id], items: [] };
      continue;
    }
    if (/^#/.test(line)) { cur = null; continue; }
    const m = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (cur && m) cur.items.push({ done: cur.id === "done" || (m[1] ?? " ").toLowerCase() === "x", text: m[2]!.trim() });
  }
  return (["problems", "done", "now", "next"] as const).map((id) => map[id]).filter((s): s is SummarySection => !!s && s.items.length > 0);
}

export function buildSummary({ summaryMd, planText, jobs, decisions, workers, userName = "", answered = [] }: {
  summaryMd: string | null; planText: string | null; jobs: Job[]; decisions: Decision[];
  workers: WorkerInfo[]; userName?: string; answered?: string[];
}): Summary {
  const label = (id: string) => workers.find((w) => w.id === id)?.label ?? id;
  const you: SummaryItem[] = [
    ...decisions.map((d) => ({ done: false, text: clip(d.question, 160) })),
    ...userPlanSteps(planText, userName, answered).map((s) => ({ done: false, text: plain(s) })),
  ].filter((i) => i.text);
  // Live jobs come from the app, so they are right even when summary.md is a wake old.
  const live: SummaryItem[] = jobs.filter((j) => j.state === "running" || j.state === "queued")
    .map((j) => ({ done: false, jobId: j.id, text: `${plain(jobTitle(j), 120)} (${label(j.worker)}${j.state === "queued" ? ", waiting to start" : ""})` }));
  const head: SummarySection[] = [
    ...(you.length ? [{ id: "you" as const, title: "Waiting on you", items: you }] : []),
    ...(live.length ? [{ id: "now" as const, title: "Working on now", items: live }] : []),
  ];
  const finished = jobs.filter((j) => FINISHED.has(j.state)).sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)).slice(0, 10);
  const report = (j: Job): SummaryItem => {
    const what = plain(j.summary || jobTitle(j), 280, 2);
    return { done: !FAILED.has(j.state), jobId: j.id, text: FAILED.has(j.state) ? `Did not finish: ${what}` : what };
  };

  const md = summaryMd && summaryMd.trim() ? parseSummaryMd(summaryMd) : [];
  if (md.length) {
    // The workers' own reports under Cortex's summary: more detail, newest first.
    const reports = finished.slice(0, 6).map(report).filter((i) => i.text);
    return {
      sections: [...head, ...md.filter((s) => !(s.id === "now" && live.length)), ...(reports.length ? [{ id: "reports" as const, title: "Latest job reports", items: reports }] : [])],
      fromCortex: true,
    };
  }

  const done = finished.map(report).filter((i) => i.text);
  const next: SummaryItem[] = planRows(planText).filter((r) => !r.done).slice(0, 6).map((r) => ({ done: false, text: plain(r.text) })).filter((i) => i.text);
  return {
    sections: [...head, ...(done.length ? [{ id: "done" as const, title: "Done lately", items: done }] : []), ...(next.length ? [{ id: "next" as const, title: "Coming next", items: next }] : [])],
    fromCortex: false,
  };
}

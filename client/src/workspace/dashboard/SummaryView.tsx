import { useEffect, useMemo, useState } from "react";
import { Activity, AlertTriangle, ArrowRight, CheckCircle2, Circle, FileText, Hand, ListChecks, Target, XCircle, type LucideIcon } from "lucide-react";
import type { CortexCard, Decision, EvidenceRun, Job, OverlayApi, WorkerInfo } from "../api";
import { EvidenceRuns, evidenceUrl } from "./EvidenceRuns";
import { buildSummary, sessionGoal, type SummarySection } from "./summary";
import { planRows } from "./model";

const SECTION_ICON: Record<SummarySection["id"], LucideIcon> = { you: Hand, now: Activity, done: CheckCircle2, next: ArrowRight, problems: AlertTriangle, reports: FileText };
const GOAL_FROM = { autopilot: "Autopilot goal", cortex: "Session goal", plan: "Plan goal" } as const;
const minutes = (ms: number) => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min` : `${Math.max(1, Math.round(ms / 60_000))} min`);

/** Plain-English checklist: what needs the user, what runs now, what Cortex did lately and what comes next. */
export function SummaryView({ api, activeId, planText, jobs, decisions, recentDecisions, workers, userName, run = null, onOpenJob, onOpenInput }: {
  api: Pick<OverlayApi, "summaryRead" | "evidenceRuns" | "evidenceOpen" | "cardsList" | "on">; activeId: string | null; planText: string | null; jobs: Job[]; decisions: Decision[];
  recentDecisions: Decision[]; workers: WorkerInfo[]; userName: string; onOpenJob: (id: string) => void; onOpenInput: () => void;
  /** The running Autopilot run, if any: its goal leads the page. */
  run?: { goal: string; remainingMs: number } | null;
}) {
  const [md, setMd] = useState<string | null>(null);
  const [runs, setRuns] = useState<EvidenceRun[]>([]);
  const [cards, setCards] = useState<CortexCard[]>([]);
  useEffect(() => {
    void api.cardsList?.().then((c) => { if (Array.isArray(c)) setCards(c); }).catch(() => {});
    return typeof api.on === "function" ? api.on("cards:update", (c) => { if (Array.isArray(c)) setCards(c); }) : undefined;
  }, [api]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try { const r = await api.summaryRead?.(); if (live) setMd(typeof r === "string" ? r : null); } catch { /* keep the last one */ }
      try { const e = await api.evidenceRuns?.(); if (live && Array.isArray(e)) setRuns(e); } catch { /* keep the last ones */ }
    };
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => { live = false; clearInterval(t); };
  }, [api, activeId]);
  const s = useMemo(() => buildSummary({ summaryMd: md, planText, jobs, decisions, workers, userName, answered: recentDecisions.map((d) => d.id) }),
    [md, planText, jobs, decisions, workers, userName, recentDecisions]);
  const goal = useMemo(() => sessionGoal({ runGoal: run?.goal, summaryMd: md, planText }), [run?.goal, md, planText]);
  const steps = useMemo(() => planRows(planText), [planText]);
  const stepsDone = steps.filter((r) => r.done).length;
  const running = jobs.filter((j) => j.state === "running" || j.state === "queued").length;
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const doneToday = jobs.filter((j) => j.state === "done" && (j.endedAt ?? 0) >= dayStart.getTime()).length;
  const problems = s.sections.find((x) => x.id === "problems")?.items.length ?? 0;
  return (
    <section className="dash-panel dash-summary" aria-label="Summary">
      <header className="dash-panel-head">
        <div><span className="dash-eyebrow">{s.fromCortex ? "Written by Cortex" : "From finished jobs and plan.md"}</span><h2>Summary</h2></div>
      </header>
      <div className={`dash-goal${goal ? ` is-${goal.source}` : " is-empty"}`} role="group" aria-label="Session goal">
        <span className="dash-goal-icon"><Target size={20} aria-hidden="true" /></span>
        <div className="dash-goal-body">
          <span className="dash-eyebrow">{goal ? GOAL_FROM[goal.source] : "Session goal"}{run && run.remainingMs > 0 ? <em> · {minutes(run.remainingMs)} left</em> : null}</span>
          <p className="dash-goal-text">{goal ? goal.text : "No goal yet. Start Autopilot with a goal, or Cortex sets one in its next summary."}</p>
          {steps.length > 0 && (
            <div className="dash-goal-progress" title={`${stepsDone} of ${steps.length} plan steps done`}>
              <span style={{ width: `${Math.round((stepsDone / steps.length) * 100)}%` }} />
            </div>
          )}
        </div>
        <ul className="dash-goal-stats" aria-label="At a glance">
          {steps.length > 0 && <li><strong>{stepsDone}/{steps.length}</strong><span>plan steps</span></li>}
          <li className={running ? "is-live" : ""}><strong>{running}</strong><span>running</span></li>
          <li className={decisions.length ? "is-warn" : ""}><strong>{decisions.length}</strong><span>need you</span></li>
          <li className={doneToday ? "is-ok" : ""}><strong>{doneToday}</strong><span>done today</span></li>
          {problems > 0 && <li className="is-crit"><strong>{problems}</strong><span>problems</span></li>}
        </ul>
      </div>
      {cards.length > 0 && (
        <div className="dash-cards">
          {cards.map((c) => (
            <article key={c.at} className="dash-card">
              {c.thumb && <button type="button" className="dash-evidence" title="Open full size" onClick={() => c.image && void api.evidenceOpen?.(c.image)}><img src={c.thumb} alt={c.title} /></button>}
              <div><span className="dash-eyebrow">From Cortex · {new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span><h3>{c.title}</h3>{c.text && <p>{c.text}</p>}</div>
            </article>
          ))}
        </div>
      )}
      {!s.sections.length ? <div className="dash-empty"><ListChecks size={28} /><strong>Nothing to report yet</strong><span>Cortex writes this after its next cycle.</span></div> : (
        <div className="dash-summary-grid">
          {s.sections.map((sec) => (
            <div key={sec.id} className={`dash-summary-sec is-${sec.id}`}>
              {(() => { const Icon = SECTION_ICON[sec.id]; return <h3><Icon size={13} aria-hidden="true" />{sec.title}<span className="dash-summary-count">{sec.items.length}</span></h3>; })()}
              <ul>
                {sec.items.map((it, i) => {
                  const failed = it.text.startsWith("Did not finish");
                  const Icon = it.done ? CheckCircle2 : failed ? XCircle : Circle;
                  const go = it.jobId ? () => onOpenJob(it.jobId!) : sec.id === "you" ? onOpenInput : null;
                  // A job that wrote evidence shows its newest picture beside its report.
                  const shot = it.jobId ? runs.find((r) => r.jobId === it.jobId)?.items.find((x) => x.kind !== "video") : undefined;
                  const body = <><Icon size={15} aria-hidden="true" className={it.done ? "is-done" : failed ? "is-failed" : ""} /><span>{it.text}</span>{shot && <img className="dash-summary-thumb" src={shot.kind === "gif" ? evidenceUrl(shot.rel) : shot.thumb ?? evidenceUrl(shot.rel)} alt="" />}</>;
                  return <li key={i}>{go ? <button type="button" onClick={go}>{body}</button> : <div>{body}</div>}</li>;
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
      <EvidenceRuns api={api} runs={runs} onOpenJob={onOpenJob} />
      {!s.fromCortex && <p className="dash-muted">Cortex keeps .cortex/summary.md once per cycle; until then this is built from job reports.</p>}
    </section>
  );
}

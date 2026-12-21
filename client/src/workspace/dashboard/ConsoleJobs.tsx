import { Activity, Briefcase } from "lucide-react";
import type { Job, WorkerInfo } from "../api";
import { agoShort, elapsed, type recentActivity } from "./model";
import { StatusPill } from "./parts";

export function ActiveJobs({ jobs, workers, now, onOpenJob }: { jobs: Job[]; workers: WorkerInfo[]; now: number; onOpenJob: (id: string) => void }) {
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

export function RecentActivity({ activity, now, onOpenJob }: { activity: ReturnType<typeof recentActivity>; now: number; onOpenJob: (id: string) => void }) {
  if (!activity.length) return <div className="dash-console-empty"><Activity size={26} /><strong>No recent activity</strong><span>No event in this session.</span></div>;
  return <ul className="dash-activity dash-console-activity">{activity.map((a) => <li key={a.id}><i className={`dash-dot ${a.state}`} /><button type="button" onClick={() => onOpenJob(a.id)} title={a.detail}><span className="dash-activity-text"><span className="truncate">{a.text}</span><small className="truncate">{a.detail}</small></span><time>{agoShort(now - a.at)}</time></button></li>)}</ul>;
}

import { AlertTriangle, ArrowRightLeft, Check, LogOut, X } from "lucide-react";
import type { TaskSummary } from "../api";
import { ProviderBadge } from "./icons";
import { agoShort, type recentItems } from "./model";

export function TaskPulse({ summary, onOpen }: { summary: TaskSummary | null | undefined; onOpen: () => void }) {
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

export function SidebarRecent({ items, now, onOpenJob }: { items: ReturnType<typeof recentItems>; now: number; onOpenJob: (id: string) => void }) {
  return (
    <section className="dash-recent" aria-label="Recent activity">
      <header><span className="dash-eyebrow">Recent</span><span className="dash-recent-count">{items.length}</span></header>
      {items.length === 0 ? <p className="dash-muted" title="Jobs, routes and engine changes show here when they end.">Nothing finished yet.</p> : (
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

import { AlertTriangle, HardDrive, ShieldCheck, Sparkles } from "lucide-react";
import { planRows, type PlanStep, type tokenUsageToday } from "./model";
import { plain } from "./summary";
import tips from "./tips.json";

/** The row under the Brain: Health, Token usage, and the plan (or a tip without one). */
export function SessionPanels({ disk, diskReason, errorsToday, tokens, tokenDay, workerName, plan, planText, onOpenPlan, now }: {
  disk: string | null; diskReason: string | null; errorsToday: number; tokens: ReturnType<typeof tokenUsageToday>; tokenDay: string;
  workerName: (id: string) => string; plan: PlanStep | null; planText: string | null; onOpenPlan: () => void; now: number;
}) {
  const maxToken = Math.max(1, ...tokens.map((t) => t.total));
  const tokenTotal = tokens.reduce((n, t) => n + t.total, 0);
  const tip = tips.tips[(Math.floor(now / 60_000) % tips.tips.length)]!;
  return (
    <div className="dash-bottom-grid">
        <section className="dash-card dash-sys" aria-label="Runtime overview">
          {/* 19 Dec: CPU, RAM, GPU and VRAM already sit in the status bar above; this card keeps what it does not show. */}
          <header className="dash-panel-head"><div><h2>Health</h2></div><ShieldCheck size={15} /></header>
          <div className="dash-sys-grid">
            <div title={diskReason || "Project drive free space"}><HardDrive size={14} /><span>Disk</span><strong>{disk ?? "Unavailable"}</strong></div>
            <div title="Jobs ending in error or timeout today"><AlertTriangle size={14} /><span>Job errors</span><strong className={errorsToday ? "dash-warn-text" : ""}>{errorsToday}</strong></div>
          </div>
        </section>

        <section className="dash-card dash-tokens" aria-label="Token usage today">
          <header className="dash-panel-head"><div><span className="dash-eyebrow">From finished jobs</span><h2>{tokenDay === "Today" ? "Token Usage Today" : `Token Usage · ${tokenDay}`}</h2></div><span className="dash-muted">{tokens.length > 0 ? `${tokenTotal.toLocaleString()} tokens` : "—"}</span></header>
          {tokens.length === 0 ? <p className="dash-muted" title="No job.usage token counts were recorded today">Counts appear here after the first finished job today.</p> : <div className="dash-token-bars">{tokens.map((t) => <div key={t.worker} className="dash-token-row"><span>{workerName(t.worker)}</span><span className="dash-token-track"><span style={{ width: `${(t.total / maxToken) * 100}%` }} /></span><strong>{t.total.toLocaleString()}</strong></div>)}</div>}
        </section>

        {plan && plan.total > 0 ? (
          <section className="dash-card dash-plan-card" aria-label="Plan">
            <header className="dash-panel-head"><div><span className="dash-eyebrow">.cortex/plan.md</span><h2>Plan</h2></div><button type="button" className="dash-input-link" onClick={onOpenPlan} title="Open the full plan">{plan.done} of {plan.total} done · open</button></header>
            <span className="dash-plan-bar" role="progressbar" aria-label="Plan progress" aria-valuemin={0} aria-valuemax={plan.total} aria-valuenow={plan.done}><span style={{ width: `${(plan.done / plan.total) * 100}%` }} /></span>
            <ul className="dash-plan-list">
              {planRows(planText).filter((r) => !r.done).slice(0, 3).map((r, i) => (
                <li key={`${i}-${r.text}`} className={i === 0 ? "is-current" : ""}><i aria-hidden="true" /><span className="truncate" title={r.text}>{plain(r.text, 160) || r.text}</span></li>
              ))}
            </ul>
          </section>
        ) : (
          <section className="dash-card dash-tips" aria-label="Tips">
            <header className="dash-panel-head"><div><h2>Tips</h2></div><Sparkles size={15} /></header>
            <p>{tip}</p>
          </section>
        )}
        </div>
  );
}

import { Play, TerminalSquare, X } from "lucide-react";
import { CortexMark } from "../CortexMark";
import type { Job } from "../api";
import type { BrainNode } from "./model";
import { ProviderBadge } from "./icons";

export type PanelTarget = { kind: "worker"; id: string } | { kind: "core" };
export type CorePanelInfo = { engine: string; model: string; status: string; contextTokens?: number | null; compactAt?: number };

const timeLabel = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
// The meter fills toward the engine's compaction point (it compacts there); 200k when it reports none.
const CONTEXT_WINDOW = 200_000;

/** The Brain's side panel: a worker's state, jobs, quota and actions, or Cortex's own engine and context. The wall (readOnly) never renders it. */
export function BrainPanel({ target, nodes, core, links, now, onClose, onStartJob, onTerminal, onOpenJob, onOpenCortex }: {
  target: PanelTarget; nodes: BrainNode[]; core: CorePanelInfo; links: { worker: string; reason: string }[]; now: number;
  onClose: () => void; onStartJob: (id: string) => void; onTerminal: (id: string) => void; onOpenJob: (id: string) => void; onOpenCortex?: () => void;
}) {
  if (target.kind === "core") return <CorePanel core={core} onClose={onClose} onOpenCortex={onOpenCortex} />;
  const node = nodes.find((n) => n.id === target.id);
  if (!node) return null;
  const reason = [...links].reverse().find((l) => l.worker === node.id && l.reason)?.reason;
  return <WorkerPanel node={node} reason={reason} now={now} onClose={onClose} onStartJob={onStartJob} onTerminal={onTerminal} onOpenJob={onOpenJob} />;
}

function CorePanel({ core, onClose, onOpenCortex }: { core: CorePanelInfo; onClose: () => void; onOpenCortex?: () => void }) {
  const ctx = core.contextTokens ?? null;
  const max = core.compactAt && core.compactAt > 0 ? core.compactAt : CONTEXT_WINDOW;
  return (
    <aside className="brain-drawer" aria-label="Cortex details">
      <header className="brain-drawer-head">
        <CortexMark size={36} label="" />
        <div className="brain-drawer-title"><strong>Cortex</strong><span>Engine</span></div>
        <button type="button" className="dash-icon-btn" aria-label="Close Cortex details" onClick={onClose}><X size={16} /></button>
      </header>
      <dl className="brain-drawer-grid">
        <dt>Engine</dt><dd>{core.engine}</dd>
        <dt>Model</dt><dd>{core.model || "—"}</dd>
        <dt>State</dt><dd>{core.status}</dd>
        <dt>Context</dt><dd>{ctx === null ? "—" : `${Math.round(ctx / 1000)}k of ${Math.round(max / 1000)}k`}</dd>
      </dl>
      {ctx !== null && <meter className="brain-context-meter" aria-label="Context used" min={0} max={max} low={max * 0.6} high={max * 0.85} optimum={0} value={ctx} />}
      {onOpenCortex && (
        <div className="brain-drawer-actions">
          <button type="button" className="dash-primary-btn" onClick={onOpenCortex}>Open chat</button>
        </div>
      )}
    </aside>
  );
}

function WorkerPanel({ node, reason, now, onClose, onStartJob, onTerminal, onOpenJob }: {
  node: BrainNode; reason?: string; now: number; onClose: () => void; onStartJob: (id: string) => void; onTerminal: (id: string) => void; onOpenJob: (id: string) => void;
}) {
  const byNewest = [...node.jobs].sort((a, b) => b.startedAt - a.startedAt);
  const current = byNewest.filter((j) => j.state === "running" || j.state === "queued");
  const jobs = byNewest.filter((j) => !current.includes(j)).slice(0, 10);
  return (
    <aside className="brain-drawer" aria-label={`${node.label} details`}>
      <header className="brain-drawer-head">
        <ProviderBadge id={node.id} size={36} />
        <div className="brain-drawer-title">
          <strong>{node.label}</strong>
          <span>{node.engine ? "Cortex engine" : node.kind === "helper" ? "Read-only helper" : "Worker"}</span>
        </div>
        <button type="button" className="dash-icon-btn" aria-label="Close node details" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="brain-drawer-status">
        <span className={`dash-status-pill ${node.status}`}>{node.state[0]!.toUpperCase() + node.state.slice(1)}</span>
        {node.stateReason && <span className="dash-muted">{node.stateReason}</span>}
      </div>
      <dl className="brain-drawer-grid">
        <dt>Model</dt><dd>{node.model || "—"}</dd>
        <dt>Quota</dt><dd>{node.quota.leftPct === null ? "—" : `${Math.round(node.quota.leftPct)}% left`}</dd>
        <dt>Reset</dt><dd>{node.quota.resetsAt ? new Date(node.quota.resetsAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</dd>
        <dt>Cooldown</dt><dd>{node.cooldownUntil > now ? `${timeLabel(node.cooldownStart)} – ${timeLabel(node.cooldownUntil)}` : "—"}</dd>
        <dt>Reading</dt><dd>{node.quota.source || "—"}</dd>
        <dt>Version</dt><dd>{node.version ?? "—"}</dd>
      </dl>
      <section className="brain-connectors" aria-label="Powers">
        <h3 className="brain-drawer-h">Powers</h3>
        <div className="brain-power-chips">
          {node.powers.length ? node.powers.map((p) => <span key={p} className="brain-power-chip">{p}</span>) : <span className="dash-muted">None</span>}
        </div>
      </section>
      <section className="brain-connectors" aria-label="Connectors">
        <h3 className="brain-drawer-h">Connectors</h3>
        {node.connectors.length ? (
          <ul className="brain-connector-list">
            {node.connectors.map((c) => {
              const tone = c.status === "ready" ? "ok" : c.status === "editor offline" ? "warn" : c.status === "configuration failure" ? "crit" : "off";
              return <li key={`${c.name}:${c.status}`} title={c.reason || c.status}>
                <span className={`brain-connector-dot ${tone}`} aria-hidden="true" />
                <span className="brain-connector-name">{c.name}</span>
                <span className={`brain-connector-status ${tone}`}>{c.status}</span>
              </li>;
            })}
          </ul>
        ) : <p className="dash-muted">No editor connector for this worker.</p>}
      </section>
      {node.reason && <p className="brain-drawer-note reason">{node.reason}</p>}
      {node.degraded && <p className="brain-drawer-note reason">Degraded: {node.degradedReason}</p>}
      {node.quota.leftPct === null && <p className="brain-drawer-note" title={node.quota.emptyReason}>{node.quota.expired ? "Last reading expired." : node.quota.emptyReason}</p>}
      <div className="brain-drawer-actions">
        <button type="button" className="dash-primary-btn" disabled={!node.enabled} title={node.enabled ? "Open the composer with this worker selected" : "This worker is disabled"} onClick={() => onStartJob(node.id)}><Play size={13} /> Start job here</button>
        {node.id !== "claude" && !node.apiOnly && (
          <button type="button" className="dash-secondary-btn" onClick={() => onTerminal(node.id)} title="Open this worker's CLI terminal"><TerminalSquare size={13} /> Open terminal</button>
        )}
      </div>
      {reason && <p className="brain-drawer-note"><span className="dash-muted">Routing reason: </span>{reason}</p>}
      <section aria-label="Current jobs">
        <h3 className="brain-drawer-h">Current jobs</h3>
        {current.length ? <div className="brain-drawer-jobs">{current.map((j) => <JobRow key={j.id} job={j} onOpenJob={onOpenJob} />)}</div> : <p className="dash-muted">No running job.</p>}
      </section>
      <section aria-label="Last 10 jobs">
        <h3 className="brain-drawer-h">Last 10 jobs</h3>
        {jobs.length ? <div className="brain-drawer-jobs">{jobs.map((j) => <JobRow key={j.id} job={j} onOpenJob={onOpenJob} />)}</div> : <p className="dash-muted">No jobs recorded in this run.</p>}
      </section>
    </aside>
  );
}

function JobRow({ job, onOpenJob }: { job: Job; onOpenJob: (id: string) => void }) {
  return (
    <button type="button" className="brain-job-row" onClick={() => onOpenJob(job.id)} title={job.task}>
      <span className={`dash-status-pill ${job.state}`}>{job.state}</span>
      <span className="truncate">{job.task.replace(/\s+/g, " ").slice(0, 70)}</span>
      <span className="brain-job-row-meta">{job.mode}</span>
    </button>
  );
}

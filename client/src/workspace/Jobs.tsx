import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Job, OverlayApi } from "./api";
import { DiffView } from "./dashboard/DiffView";
import { firstLine } from "./WorkerCard";

const LIVE = new Set(["queued", "running"]);
const fmt = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

const tok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const yesNo = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "unknown");
const since = (at: number | null | undefined, start: number) => (typeof at === "number" ? fmt(at - start) : null);
/** e.g. "12.3k in / 450 out · $0.0123"; empty when the stream exposed no usage */
export function usageText(u: Job["usage"]): string {
  if (!u) return "";
  const parts: string[] = [];
  if (u.inputTokens || u.outputTokens) parts.push(`${tok(u.inputTokens ?? 0)} in / ${tok(u.outputTokens ?? 0)} out`);
  if (typeof u.premiumRequests === "number") parts.push(`${u.premiumRequests} premium request${u.premiumRequests === 1 ? "" : "s"}`);
  if (typeof u.totalNanoAiu === "number") parts.push(`${(u.totalNanoAiu / 1e9).toFixed(3)} AIU`);
  if (typeof u.costUsd === "number") parts.push(`$${u.costUsd.toFixed(4)}`);
  return parts.join(" · ");
}

/** Jobs list (newest first) plus a read-only output view; output is always rendered as text. */
/** A finished process can still be work that failed: show what the worker reported. */
const shownState = (j: Job) => (j.state === "done" && (j.report?.status === "blocked" || j.report?.status === "partial") ? j.report.status : j.state);

/** Cancel asks once more before it acts: the first click arms it for 4 s (19 Dec: a stray click cancelled a job). */
function CancelJob({ onCancel }: { onCancel: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return <button type="button" className={`ws-job-cancel${armed ? " is-armed" : ""}`} onBlur={() => setArmed(false)}
    onClick={() => { if (armed) { setArmed(false); onCancel(); } else setArmed(true); }}>{armed ? "Confirm cancel" : "Cancel"}</button>;
}

export function JobsPanel({ jobs, api, now, labelOf, sel: selProp, onSel, filter, onClearFilter }: {
  jobs: Job[]; api: Pick<OverlayApi, "jobsOutput" | "jobsCancel" | "jobsDiff">; now: number; labelOf: (id: string) => string;
  /** controlled selection (the parent can open a job); falls back to local state */
  sel?: string | null; onSel?: (id: string | null) => void;
  /** worker id applied by a report view; the visible list is already filtered */
  filter?: string | null; onClearFilter?: () => void;
}) {
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [own, setOwn] = useState<string | null>(null);
  const sel = selProp !== undefined ? selProp : own;
  const setSel = onSel ?? setOwn;
  const [out, setOut] = useState("");
  const pre = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const selJob = jobs.find((j) => j.id === sel);
  // refetch whenever the selected job changes (its lastLine/state move while it runs)
  useEffect(() => {
    if (!sel) return;
    let stale = false;
    void (async () => {
      try { const r = await api.jobsOutput(sel); if (!stale) setOut(typeof r === "string" ? r : ""); } catch { /* keep previous text */ }
    })();
    return () => { stale = true; };
  }, [api, sel, selJob]);

  // follow new output while the job is live, unless the reader scrolled up
  useLayoutEffect(() => {
    const el = pre.current;
    if (el && stick.current && selJob && LIVE.has(selJob.state)) el.scrollTop = el.scrollHeight;
  }, [out, selJob?.state, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { stick.current = true; setOut(""); }, [sel]);

  if (!jobs.length) return filter ? (
    <section className="ws-jobs" aria-label="Jobs">
      <div className="ws-jobfilter"><span>Worker filter: <strong>{labelOf(filter)}</strong></span><button type="button" className="ws-job-back" onClick={onClearFilter}>Clear filter</button></div>
      <p className="ws-jobs-empty">No jobs match this worker filter. <button type="button" className="ws-job-back" onClick={onClearFilter}>Show all jobs</button></p>
    </section>
  ) : null;
  if (selJob) {
    const files = selJob.changedFiles ?? [];
    // a failed job often has no stdout at all; show why instead of an empty pane
    const rawOut = out || selJob.lastLine || selJob.result || "";
    const noOut = !rawOut.trim();
    const fallback = selJob.error
      ? `No output was captured.\n\n${selJob.error}`
      : LIVE.has(selJob.state) ? "Waiting for output…" : "No output was captured for this job.";
    const usage = usageText(selJob.usage);
    const d = selJob.worker === "freebuff" ? selJob.diagnostics : null;
    const bridgeReady = since(d?.start?.returnedAt, selJob.startedAt);
    const turnStarted = d?.turn?.started ? since(d.turn.firstEventAt ?? d.turn.submittedAt, selJob.startedAt) : null;
    const completion = d?.turn ? yesNo(d.turn.completionProven) : "unknown";
    const recovered = d?.turn ? (d.turn.recoveredAt ? "yes" : d.turn.returnedAt ? "no" : "unknown") : "unknown";
    const concurrent = d ? yesNo(d.cortexConcurrent) : "unknown";
    return (
      <section className="ws-jobview" aria-label="Job view">
        <header className="ws-jobview-head">
          <button type="button" className="ws-job-back" onClick={() => setSel(null)} aria-label="Back to jobs">&larr; Jobs</button>
          <span className="truncate">{labelOf(selJob.worker)}</span>
          <span className={`ws-job-state ${shownState(selJob)}`}>{shownState(selJob)}</span>
          {selJob.model && <span className="ws-job-model">{selJob.model}</span>}
          {selJob.model && selJob.modelActive && selJob.modelActive !== selJob.model && <span className="ws-job-warn" title={`Asked for ${selJob.model}; the Freebuff footer showed ${selJob.modelActive}`}>ran {selJob.modelActive}</span>}
          <span className="ws-job-meta">{fmt((selJob.endedAt ?? now) - selJob.startedAt)}</span>
          {LIVE.has(selJob.state) && <CancelJob onCancel={() => void api.jobsCancel(selJob.id)} />}
        </header>
        {(usage || selJob.usageStatus === "unavailable") && <p className="ws-job-meta ws-jobview-usage">{usage || "usage unavailable"}</p>}
        {d && (
          <dl className="ws-jobview-diag" aria-label="Freebuff live diagnostics">
            <div><dt>Bridge ready</dt><dd>{bridgeReady ?? "not reached"}</dd></div>
            <div><dt>Turn started</dt><dd>{turnStarted ?? "not observed"}</dd></div>
            <div><dt>Completion marker</dt><dd>{completion}</dd></div>
            <div><dt>Response recovered</dt><dd>{recovered}</dd></div>
            <div title="Sampled at job start and finish; unknown when the app cannot tell."><dt>Cortex + worker</dt><dd>{concurrent}</dd></div>
          </dl>
        )}
        {selJob.error && !noOut && <p className="ws-job-warn" role="alert">{selJob.error}</p>}
        {(selJob.outOfScope?.length ?? 0) > 0 && <p className="ws-job-warn" role="alert">Changed outside scope: {selJob.outOfScope!.join(", ")}</p>}
        {files.length > 0 && (
          <details className="ws-jobview-files">
            <summary>{files.length} changed {files.length === 1 ? "file" : "files"}</summary>
            <ul>{files.map((f) => (
              <li key={f} className="ws-jobview-file">
                <button type="button" className={`task-file-btn${diffFile === f ? " is-open" : ""}`} aria-expanded={diffFile === f} title="Show the diff" onClick={() => setDiffFile((cur) => (cur === f ? null : f))}>{f}</button>
              </li>
            ))}</ul>
            {diffFile && files.includes(diffFile) && <DiffView api={api} jobId={selJob.id} file={diffFile} />}
          </details>
        )}
        <details className="ws-jobview-task">
          <summary>Task</summary>
          <p>{selJob.task}</p>
        </details>
        <pre ref={pre} className={`ws-joboutput${noOut ? " is-empty" : ""}${noOut && selJob.error ? " is-error" : ""}`}
          aria-label="Job output" tabIndex={0} role={noOut && selJob.error ? "alert" : undefined}
          onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>{noOut ? fallback : rawOut}</pre>
      </section>
    );
  }
  const sorted = [...jobs].sort((a, b) => b.startedAt - a.startedAt);
  return (
    <section className="ws-jobs" aria-label="Jobs">
      {filter && <div className="ws-jobfilter"><span>Worker filter: <strong>{labelOf(filter)}</strong></span><button type="button" className="ws-job-back" onClick={onClearFilter}>Clear filter</button></div>}
      <ul className="ws-joblist">
        {sorted.map((j) => (
          <li key={j.id} className={`ws-job${j.id === sel ? " is-sel" : ""}`}>
            <button type="button" className="ws-job-main" onClick={() => setSel(j.id === sel ? null : j.id)} aria-pressed={j.id === sel}>
              <span className="ws-job-head">
                <span className="truncate">{labelOf(j.worker)}</span>
                <span className={`ws-job-state ${shownState(j)}`}>{shownState(j)}</span>
                {j.state === "running" && now - (j.lastOutputAt ?? j.startedAt) >= 60000 && <span className="ws-job-meta" title="This worker has printed nothing for a while. Some workers only report when they finish.">no output {Math.round((now - (j.lastOutputAt ?? j.startedAt)) / 60000)}m</span>}
                {(j.unrestricted || j.worker === "freebuff") && <span className="ws-job-warn" title="Runs without tool restrictions">unrestricted</span>}
                {j.model && <span className="ws-job-model" title={`Model: ${j.model}`}>{j.model}</span>}
                {j.model && j.modelActive && j.modelActive !== j.model && <span className="ws-job-warn" title={`Asked for ${j.model}; the Freebuff footer showed ${j.modelActive}`}>ran {j.modelActive}</span>}
              </span>
              <span className="truncate ws-job-task">{firstLine(j.task)}</span>
              <span className="ws-job-meta">
                {fmt((j.endedAt ?? now) - j.startedAt)}
                {j.changedFiles ? ` · ${j.changedFiles.length} ${j.changedFiles.length === 1 ? "file" : "files"}` : ""}
              </span>
            </button>
            {LIVE.has(j.state) && <CancelJob onCancel={() => void api.jobsCancel(j.id)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

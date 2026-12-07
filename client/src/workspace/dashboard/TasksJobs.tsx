import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronRight, FileWarning, Plus } from "lucide-react";
import type { Job, OverlayApi, TaskJobSummary, TaskSnapshot, TaskStatus, TaskView, WorkerInfo } from "../api";
import { JobsPanel, usageText } from "../Jobs";

/** Usage summed over every job linked to a task: what the whole task cost across attempts (29 Nov). */
export function taskSpend(linkedJobIds: string[], jobs: Pick<Job, "id" | "usage">[]): NonNullable<Job["usage"]> | null {
  const ids = new Set(linkedJobIds);
  const sum: NonNullable<Job["usage"]> = {};
  let any = false;
  for (const j of jobs) {
    if (!ids.has(j.id) || !j.usage) continue;
    for (const k of ["inputTokens", "outputTokens", "costUsd", "premiumRequests", "totalNanoAiu"] as const) {
      const v = j.usage[k];
      if (typeof v === "number" && Number.isFinite(v)) { sum[k] = (sum[k] ?? 0) + v; any = true; }
    }
  }
  return any ? sum : null;
}
import { DiffView } from "./DiffView";
import { TaskGraph } from "./TaskGraph";

const STATUS_LABEL: Record<TaskStatus, string> = {
  ready: "Ready",
  running: "Running",
  blocked: "Blocked",
  awaiting_review: "Awaiting review",
  completed: "Completed",
};
const GROUP_ORDER: TaskStatus[] = ["ready", "running", "blocked", "awaiting_review", "completed"];
const COMPLETED_PREVIEW = 3;
const when = (at: number | null | undefined) => (typeof at === "number"
  ? new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
  : "—");
const countLabel = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const workerLabel = (id: string | null | undefined, workers: WorkerInfo[]) =>
  (id ? workers.find((w) => w.id === id)?.label ?? id : "Unassigned");
const isTaskSnapshot = (value: unknown): value is TaskSnapshot =>
  !!value && typeof value === "object" && "tasks" in value && "summary" in value;
const FAILED_JOB_LABEL: Record<string, string> = {
  error: "error", timeout: "timeout", cancelled: "cancelled", no_output: "no output", no_changes: "no changes",
};
const failedAttempt = (task: TaskView) =>
  (task.status === "awaiting_review" && task.latestJob ? (task.latestJob.reportedStatus === "blocked" ? "worker reported blocked" : FAILED_JOB_LABEL[task.latestJob.state] ?? null) : null);

function StatusPill({ status }: { status: TaskStatus }) {
  return <span className={`task-status task-status-${status}`}><i aria-hidden="true" />{STATUS_LABEL[status]}</span>;
}

function Warnings({ warnings, compact = false }: { warnings: TaskView["warnings"]; compact?: boolean }) {
  if (!warnings.length) return null;
  if (compact) {
    const critical = warnings.some((w) => w.severity === "critical");
    return <span className={`task-warning-chip${critical ? " is-critical" : ""}`}><AlertTriangle size={12} aria-hidden="true" />{countLabel(warnings.length, "warning")}</span>;
  }
  return (
    <ul className="task-warnings" aria-label="Warnings">
      {warnings.map((warning) => (
        <li key={warning.code} className={`task-warning task-warning-${warning.severity}`}>
          <span className="task-warning-sev">{warning.severity === "critical" ? "Needs attention" : warning.severity === "action" ? "Check" : "Note"}</span>
          <strong>{warning.title}</strong>
          <p>{warning.detail}</p>
        </li>
      ))}
    </ul>
  );
}

function TaskCard({ task, workers, onOpen }: { task: TaskView; workers: WorkerInfo[]; onOpen: () => void }) {
  const failure = failedAttempt(task);
  const action = failure ? `Attempt failed: ${failure}` : task.status === "blocked" ? task.reason : task.nextAction;
  return (
    <button type="button" className="task-card" onClick={onOpen} aria-label={`${task.title}. ${STATUS_LABEL[task.status]}. ${action}`}>
      <span className="task-card-top">
        <strong title={task.title}>{task.title}</strong>
        <StatusPill status={task.status} />
      </span>
      <span className="task-card-meta">
        {task.worker && <span>{workerLabel(task.worker, workers)}</span>}
        <span>{countLabel(task.linkedJobCount, "job")}</span>
        {task.archived && <span>Archived</span>}
        {task.reassessment && <span>Reassess</span>}
      </span>
      <span className="task-card-action" title={action}>{action}</span>
      <Warnings warnings={task.warnings} compact />
    </button>
  );
}

function TaskForm({ snapshot, api, onDone, onCancel }: {
  snapshot: TaskSnapshot; api: OverlayApi; onDone: () => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [criteria, setCriteria] = useState("");
  const [planStep, setPlanStep] = useState("");
  const [dependencies, setDependencies] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = snapshot.tasks.filter((task) => !task.archived);
  const submit = async () => {
    if (!title.trim() || busy) return;
    setBusy(true); setError(null);
    try {
      const r = await api.tasksCreate?.({
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(planStep.trim() ? { planStep: planStep.trim() } : {}),
        ...(criteria.trim() ? { acceptanceCriteria: criteria.split("\n").map((line) => line.trim()).filter(Boolean) } : {}),
        ...(dependencies.length ? { dependencyIds: dependencies } : {}),
      });
      if (!r) { setError("Task creation is unavailable."); return; }
      if ("error" in r) { setError(r.error); return; }
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the task.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="task-form" aria-label="New task">
      <header className="task-section-head"><div><span className="dash-eyebrow">New task</span><h3>Define the intended outcome</h3></div></header>
      <p className="task-note">Creating a task records the outcome. It does not start a worker or schedule anything.</p>
      <label className="task-field"><span>Title</span><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="What should be true when this is done?" autoFocus /></label>
      <label className="task-field"><span>Description <small>optional</small></span><textarea value={description} maxLength={4000} rows={3} onChange={(e) => setDescription(e.target.value)} placeholder="Scope, context or constraints." /></label>
      <label className="task-field"><span>Acceptance criteria <small>one per line</small></span><textarea value={criteria} rows={3} onChange={(e) => setCriteria(e.target.value)} placeholder={"Tests pass\nDocs updated"} /></label>
      <label className="task-field"><span>plan.md step <small>optional, read-only context</small></span><input value={planStep} maxLength={200} onChange={(e) => setPlanStep(e.target.value)} placeholder="e.g. Phase 2 — board" /></label>
      {candidates.length > 0 && (
        <fieldset className="task-deps">
          <legend>Depends on <small>{dependencies.length ? `${dependencies.length} selected` : "same project only"}</small></legend>
          {candidates.map((task) => (
            <label key={task.id}>
              <input type="checkbox" checked={dependencies.includes(task.id)}
                onChange={(e) => setDependencies((prev) => (e.target.checked ? [...prev, task.id] : prev.filter((id) => id !== task.id)))} />
              <span>{task.title}</span><em>{STATUS_LABEL[task.status]}</em>
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="task-error" role="alert">{error}</p>}
      <div className="task-form-actions">
        <button type="button" className="task-primary" disabled={!title.trim() || busy} onClick={() => void submit()}>{busy ? "Creating…" : "Create task"}</button>
        <button type="button" className="task-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </section>
  );
}

function Board({ snapshot, workers, onSelect, onCreate }: {
  snapshot: TaskSnapshot; workers: WorkerInfo[]; onSelect: (id: string) => void; onCreate: () => void;
}) {
  const [completedOpen, setCompletedOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const active = snapshot.tasks.filter((task) => !task.archived);
  const linkedTasks = active.some((task) => task.dependencyIds.length > 0);
  const archived = snapshot.tasks.filter((task) => task.archived);
  const completed = active.filter((task) => task.status === "completed")
    .sort((a, b) => (b.review.acceptedAt ?? b.updatedAt) - (a.review.acceptedAt ?? a.updatedAt));
  const visibleCompleted = completedOpen ? completed : completed.slice(0, COMPLETED_PREVIEW);
  const groups = GROUP_ORDER.filter((status) => status !== "completed")
    .map((status) => ({ status, tasks: active.filter((task) => task.status === status) }))
    .filter((group) => group.tasks.length > 0);

  if (!snapshot.tasks.length) {
    return (
      <div className="task-empty">
        <Check size={26} aria-hidden="true" />
        <strong>No tasks yet</strong>
        <span>Tasks track intended outcomes and explicit review. Jobs remain available under the Jobs tab.</span>
        <button type="button" className="task-primary" onClick={onCreate}><Plus size={13} /> New task</button>
      </div>
    );
  }

  return (
    <div className="task-board">
      <div className="task-board-actions">
        <span className="task-board-count">{countLabel(active.length, "task")} · {archived.length} archived</span>
        {linkedTasks && <button type="button" className="task-link" aria-pressed={graphOpen} onClick={() => setGraphOpen((v) => !v)}>{graphOpen ? "Hide graph" : "Dependency graph"}</button>}
        <button type="button" className="task-primary" onClick={onCreate}><Plus size={13} /> New task</button>
      </div>
      {linkedTasks && graphOpen && <TaskGraph tasks={active} onSelect={onSelect} />}
      {groups.map((group) => (
        <section key={group.status} className="task-group" aria-label={`${STATUS_LABEL[group.status]} tasks`}>
          <header><StatusPill status={group.status} /><span>{group.tasks.length}</span></header>
          <div className="task-cards">
            {group.tasks.map((task) => <TaskCard key={task.id} task={task} workers={workers} onOpen={() => onSelect(task.id)} />)}
          </div>
        </section>
      ))}
      {completed.length > 0 && (
        <section className="task-group task-group-completed" aria-label="Completed tasks">
          <header>
            <StatusPill status="completed" /><span>{completed.length}</span>
            {completed.length > COMPLETED_PREVIEW && (
              <button type="button" className="task-link" aria-expanded={completedOpen} onClick={() => setCompletedOpen((v) => !v)}>
                {completedOpen ? "Show recent" : `View completed (${completed.length})`}
              </button>
            )}
          </header>
          <div className="task-cards">
            {visibleCompleted.map((task) => <TaskCard key={task.id} task={task} workers={workers} onOpen={() => onSelect(task.id)} />)}
          </div>
        </section>
      )}
      {archived.length > 0 && (
        <section className="task-group task-group-archived" aria-label="Archived tasks">
          <header>
            <span className="task-status task-status-archived"><i aria-hidden="true" />Archived</span><span>{archived.length}</span>
            <button type="button" className="task-link" aria-expanded={archivedOpen} onClick={() => setArchivedOpen((v) => !v)}>{archivedOpen ? "Hide" : "Show archived"}</button>
          </header>
          {archivedOpen && <div className="task-cards">{archived.map((task) => <TaskCard key={task.id} task={task} workers={workers} onOpen={() => onSelect(task.id)} />)}</div>}
        </section>
      )}
    </div>
  );
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
  return <div className="task-fact"><dt>{label}</dt><dd title={title}>{value}</dd></div>;
}

function Attempt({ job, index, workers, onOpenOutput }: {
  job: TaskJobSummary; index: number; workers: WorkerInfo[]; onOpenOutput: () => void;
}) {
  return (
    <li className="task-attempt">
      <div className="task-attempt-head">
        <strong>Attempt {job.attempt ?? index + 1}</strong>
        <span className={`task-job-state is-${job.state}`}>{job.state}</span>
        {job.resultReadAt ? <span className="task-tag">opened</span> : <span className="task-tag">not opened</span>}
      </div>
      <div className="task-attempt-meta">
        <span>{workerLabel(job.worker, workers)}</span>
        <span>{job.mode}</span>
        {typeof job.endedAt === "number" ? <span>ended {when(job.endedAt)}</span> : <span>running</span>}
        <span>{countLabel(job.changedFiles?.length ?? 0, "file")}</span>
      </div>
      <p>{job.summary || job.error || "No worker summary was recorded."}</p>
      <button type="button" className="task-link" onClick={onOpenOutput}>Open full job output</button>
    </li>
  );
}

function TaskDetail({ task, snapshot, jobs, workers, api, onBack, onRefresh, onSelectTask, onOpenJobOutput }: {
  task: TaskView; snapshot: TaskSnapshot; jobs: Job[]; workers: WorkerInfo[]; api: OverlayApi;
  onBack: () => void; onRefresh: () => void; onSelectTask: (id: string) => void; onOpenJobOutput: (jobId: string) => void;
}) {
  const [mode, setMode] = useState<"none" | "accept" | "changes" | "blocked" | "reopen">("none");
  const [note, setNote] = useState("");
  const [limitations, setLimitations] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attach, setAttach] = useState("");
  const [filesOpen, setFilesOpen] = useState(false);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const latest = task.latestJob;
  const failure = failedAttempt(task);
  const requiresNote = !!failure || task.acceptanceCriteria.length === 0
    || task.warnings.some((warning) => warning.code !== "no_acceptance_criteria");
  const linked = useMemo(() => new Set(snapshot.tasks.flatMap((entry) => entry.linkedJobIds)), [snapshot.tasks]);
  const attachable = useMemo(() => [...jobs]
    .filter((job) => !linked.has(job.id) && (!job.taskId || job.taskId === task.id))
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 30), [jobs, linked, task.id]);
  const validators = latest?.validators ?? [];
  const changedFiles = latest?.changedFiles ?? [];
  const attribution = latest
    ? latest.changedFilesError
      ? "Limited — the app could not compare the worktree reliably."
      : latest.unrestricted
        ? "Limited — this worker ran without the normal sandbox."
        : latest.unexpectedChange
          ? `${latest.unexpectedChange.confidence} confidence for unattributed changes.`
          : changedFiles.length
            ? "Per-job worktree delta recorded. A shared worktree delta does not prove who wrote a file."
            : "No file changes recorded for this attempt."
    : "No attempt has finished yet.";
  const result = async (call: () => Promise<TaskView | { error: string } | null>) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const next = await call();
      if (!next) { setError("The action returned no result."); return; }
      if ("error" in next) { setError(next.error); return; }
      setMode("none"); setNote(""); setLimitations(""); setReason("");
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  };
  const accept = () => void result(() => api.taskAccept!(task.id, {
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(limitations.trim() ? { limitations: limitations.trim() } : {}),
  }));
  const requestChanges = () => void result(() => api.taskRequestChanges!(task.id, { reason: reason.trim() }));
  const markBlocked = () => void result(() => api.taskMarkBlocked!(task.id, { reason: reason.trim() }));
  const reopen = () => void result(() => api.taskReopen!(task.id, { ...(reason.trim() ? { reason: reason.trim() } : {}) }));
  const archive = () => void result(async () => {
    const next = await api.taskArchive!(task.id);
    if (next && !("error" in next)) onBack();
    return next;
  });
  const attachJob = () => void result(async () => {
    if (!attach) return { error: "Choose a job to attach." };
    const next = await api.taskAttachJob!(task.id, attach);
    if (next && !("error" in next)) setAttach("");
    return next;
  });
  const canAct = !task.archived;
  const isCompleted = task.status === "completed";

  return (
    <article className="task-detail" aria-label={`Task ${task.title}`}>
      <div className="task-detail-bar">
        <button type="button" className="task-back" onClick={onBack}><ArrowLeft size={13} /> Tasks</button>
        {task.archived && <span className="task-tag">Archived {when(task.archivedAt)}</span>}
      </div>
      <header className="task-detail-head">
        <div>
          <span className="dash-eyebrow">Intended outcome</span>
          <h3>{task.title}</h3>
        </div>
        <StatusPill status={task.status} />
      </header>
      <p className="task-detail-reason">{task.reason}<span>{failure ? `Attempt failed: ${failure}. Request changes or delegate another attempt.` : task.nextAction}</span></p>
      <dl className="task-facts">
        <Fact label="Created" value={when(task.createdAt)} />
        <Fact label="Updated" value={when(task.updatedAt)} />
        <Fact label="Worker" value={workerLabel(task.worker, workers)} />
        <Fact label="Jobs" value={String(task.linkedJobCount)} />
        <Fact label="Result opened" value={task.resultReadAt ? when(task.resultReadAt) : "Not opened"} />
        <Fact label="Review accepted" value={task.review.acceptedAt ? when(task.review.acceptedAt) : "Not accepted"} />
      </dl>
      <p className="task-note">Opening a result is not acceptance. Task completion requires the explicit review decision below.</p>

      <Warnings warnings={task.warnings} />

      {task.reassessment && <p className="task-callout" role="status"><strong>Reassessment requested.</strong> {task.reassessment.reason}</p>}

      <section className="task-section">
        <header className="task-section-head"><div><span className="dash-eyebrow">Scope</span><h4>Outcome</h4></div></header>
        <p className="task-body-text">{task.description || "No description recorded."}</p>
        <h5>Acceptance criteria</h5>
        {task.acceptanceCriteria.length
          ? <ul className="task-list">{task.acceptanceCriteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul>
          : <p className="task-muted">None recorded. Accepting this task requires a short completion note describing what you verified.</p>}
        <h5>Dependencies</h5>
        {task.dependencies.length ? (
          <ul className="task-dependency-list">
            {task.dependencies.map((dependency) => (
              <li key={dependency.id}>
                <button type="button" className="task-link" onClick={() => onSelectTask(dependency.id)}>{dependency.title}</button>
                <span>{dependency.missing ? "missing" : STATUS_LABEL[dependency.status]}</span>
                {dependency.archived && <span>archived</span>}
              </li>
            ))}
          </ul>
        ) : <p className="task-muted">No dependencies.</p>}
        {task.planStep && <p className="task-plan-step"><span className="dash-eyebrow">plan.md step · read-only context</span>{task.planStep}</p>}
      </section>

      <section className="task-section task-review">
        <header className="task-section-head"><div><span className="dash-eyebrow">Review</span><h4>Claims, evidence and decision</h4></div></header>
        <div className="task-review-block">
          <h5>Worker-reported claims</h5>
          <p className="task-body-text">{latest?.summary || latest?.error || "No worker summary was recorded for the latest attempt."}</p>
          <p className="task-muted">Claims describe what the worker says happened. They are not verification.</p>
        </div>
        <div className="task-review-block">
          <h5>App-observed evidence</h5>
          {latest ? (
            <>
              <dl className="task-facts">
                <Fact label="Execution" value={latest.state} />
                <Fact label="Mode" value={latest.mode} />
                <Fact label="Ended" value={when(latest.endedAt)} />
                <Fact label="Changed files" value={String(changedFiles.length)} />
                <Fact label="Attribution" value={attribution} />
                <Fact label="Task spend" value={usageText(taskSpend(task.linkedJobIds, jobs) ?? undefined) || "not measured"} title={`Summed over ${countLabel(task.linkedJobIds.length, "linked job")}`} />
              </dl>
              {changedFiles.length > 0 && (
                <div className="task-files">
                  <button type="button" className="task-link" aria-expanded={filesOpen} onClick={() => setFilesOpen((v) => !v)}>
                    {filesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{countLabel(changedFiles.length, "changed file")}
                  </button>
                  {filesOpen && (
                    <ul className="task-list task-file-list">
                      {changedFiles.map((file) => (
                        <li key={file}>
                          <button type="button" className={`task-file-btn${diffFile === file ? " is-open" : ""}`} aria-expanded={diffFile === file} title="Show the diff"
                            onClick={() => setDiffFile((cur) => (cur === file ? null : file))}>{file}</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {filesOpen && diffFile && latest && changedFiles.includes(diffFile) && <DiffView api={api} jobId={latest.id} file={diffFile} />}
                </div>
              )}
              {latest.outOfScope?.length ? <p className="task-error">Changed outside scope: {latest.outOfScope.join(", ")}</p> : null}
              <h5>Validators</h5>
              {validators.length ? (
                <ul className="task-validator-list">
                  {validators.map((validator) => (
                    <li key={`${validator.name}-${validator.exitCode ?? validator.state}`}>
                      <span>{validator.name}</span>
                      <strong className={validator.exitCode !== undefined && validator.exitCode !== 0 ? "is-bad" : ""}>
                        {validator.exitCode !== undefined ? `exit ${validator.exitCode}` : validator.state}
                      </strong>
                      {validator.summary && <small>{validator.summary}</small>}
                    </li>
                  ))}
                </ul>
              ) : <p className="task-muted">No validator results were recorded. Tests are not confirmed by this task.</p>}
              <p className="task-muted"><FileWarning size={12} aria-hidden="true" /> {attribution}</p>
            </>
          ) : <p className="task-muted">No finished attempt yet. Evidence appears after a job ends.</p>}
        </div>
        <div className="task-review-block">
          <h5>Attempts</h5>
          {task.jobs.length ? (
            <ol className="task-attempt-list">
              {task.jobs.map((job, index) => (
                <Attempt key={job.id} job={job} index={index} workers={workers} onOpenOutput={() => onOpenJobOutput(job.id)} />
              ))}
            </ol>
          ) : <p className="task-muted">No jobs linked. Attach an existing job below or delegate one with this task id.</p>}
          {task.review.evidence.length > 0 && (
            <details className="task-evidence">
              <summary>Accepted evidence references ({task.review.evidence.length})</summary>
              <ul className="task-list">
                {task.review.evidence.map((entry) => (
                  <li key={entry.jobId}>{entry.worker} · {entry.state} · {when(entry.endedAt)} · {entry.jobId}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="task-review-block task-decision">
          <h5>Your review decision</h5>
          {task.review.state === "accepted" ? (
            <p className="task-body-text"><Check size={13} aria-hidden="true" /> Accepted by {task.review.reviewedBy || "you"} on {when(task.review.acceptedAt)}. This did not commit, push or publish anything.</p>
          ) : <p className="task-muted">Not accepted. A successful worker exit does not complete this task.</p>}
          {task.review.note && <p className="task-body-text"><strong>Completion note:</strong> {task.review.note}</p>}
          {task.review.acceptedLimitations && <p className="task-body-text"><strong>Accepted limitations:</strong> {task.review.acceptedLimitations}</p>}
          {error && <p className="task-error" role="alert">{error}</p>}
          {canAct && mode === "none" && (
            <div className="task-actions">
              {task.status === "awaiting_review" && !failure && <button type="button" className="task-primary" onClick={() => setMode("accept")}>Accept result</button>}
              {task.status === "awaiting_review" && failure && <button type="button" className="task-primary" onClick={() => setMode("changes")}>Request changes</button>}
              {latest && !failure && <button type="button" className="task-secondary" onClick={() => setMode("changes")}>Request changes</button>}
              {failure && <button type="button" className="task-secondary" onClick={() => setMode("accept")}>Accept anyway</button>}
              {task.status !== "blocked" && !isCompleted && <button type="button" className="task-secondary" onClick={() => setMode("blocked")}>Mark blocked</button>}
              {isCompleted && <button type="button" className="task-secondary" onClick={() => setMode("reopen")}>Reopen task</button>}
              {isCompleted && <button type="button" className="task-secondary" onClick={() => void archive()}>Archive</button>}
              {task.status === "blocked" && task.manualBlocked && <button type="button" className="task-secondary" onClick={() => setMode("reopen")}>Reopen task</button>}
            </div>
          )}
          {canAct && mode === "accept" && (
            <div className="task-action-form">
              {requiresNote && <p className="task-callout" role="status">{failure ? `The latest attempt failed (${failure}). Describe what you verified and why you accept it anyway.` : "This task has no acceptance criteria or has unresolved warnings. Describe what you verified and any limitations you accept."}</p>}
              <label className="task-field"><span>Completion note {requiresNote ? "(required)" : "(optional)"}</span><textarea rows={3} value={note} maxLength={1200} onChange={(e) => setNote(e.target.value)} placeholder="What did you check, and what remains unverified?" autoFocus /></label>
              <label className="task-field"><span>Accepted limitations (optional)</span><textarea rows={2} value={limitations} maxLength={1200} onChange={(e) => setLimitations(e.target.value)} placeholder="Known gaps you are accepting with this result." /></label>
              <div className="task-form-actions">
                <button type="button" className="task-primary" disabled={busy || (requiresNote && !note.trim())} onClick={accept}>{busy ? "Recording…" : "Accept and complete"}</button>
                <button type="button" className="task-secondary" disabled={busy} onClick={() => setMode("none")}>Cancel</button>
              </div>
              <p className="task-muted">Acceptance records your decision only. It does not commit, push, merge or publish.</p>
            </div>
          )}
          {canAct && mode === "changes" && (
            <div className="task-action-form">
              <label className="task-field"><span>What needs to change? (required)</span><textarea rows={3} value={reason} maxLength={1200} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
              <div className="task-form-actions">
                <button type="button" className="task-primary" disabled={busy || !reason.trim()} onClick={requestChanges}>{busy ? "Recording…" : "Request changes"}</button>
                <button type="button" className="task-secondary" disabled={busy} onClick={() => setMode("none")}>Cancel</button>
              </div>
              <p className="task-muted">This starts no retry. Delegate another attempt when you are ready.</p>
            </div>
          )}
          {canAct && mode === "blocked" && (
            <div className="task-action-form">
              <label className="task-field"><span>Blocker (required)</span><textarea rows={3} value={reason} maxLength={1200} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
              <div className="task-form-actions">
                <button type="button" className="task-primary" disabled={busy || !reason.trim()} onClick={markBlocked}>{busy ? "Recording…" : "Mark blocked"}</button>
                <button type="button" className="task-secondary" disabled={busy} onClick={() => setMode("none")}>Cancel</button>
              </div>
            </div>
          )}
          {canAct && mode === "reopen" && (
            <div className="task-action-form">
              <label className="task-field"><span>Reason (optional)</span><textarea rows={2} value={reason} maxLength={1200} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
              <div className="task-form-actions">
                <button type="button" className="task-primary" disabled={busy} onClick={reopen}>{busy ? "Reopening…" : "Reopen task"}</button>
                <button type="button" className="task-secondary" disabled={busy} onClick={() => setMode("none")}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      </section>

      {canAct && !isCompleted && (
        <section className="task-section">
          <header className="task-section-head"><div><span className="dash-eyebrow">Linking</span><h4>Attach an existing job</h4></div></header>
          <p className="task-note">Historical jobs are never converted automatically. Attaching keeps the job record intact.</p>
          {attachable.length ? (
            <div className="task-attach">
              <label className="task-field"><span>Unlinked job</span>
                <select value={attach} onChange={(e) => setAttach(e.target.value)}>
                  <option value="">Choose a job…</option>
                  {attachable.map((job) => (
                    <option key={job.id} value={job.id}>{workerLabel(job.worker, workers)} · {job.state} · {job.task.replace(/\s+/g, " ").slice(0, 70)}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="task-secondary" disabled={busy || !attach} onClick={attachJob}>Attach</button>
            </div>
          ) : <p className="task-muted">No unlinked jobs in this project.</p>}
        </section>
      )}
    </article>
  );
}

export function TasksJobsPanel({
  api, snapshot, jobs, workers, now, tab, onTab, selectedTaskId, onSelectTask, selectedJobId, onSelectJob, onOpenJobOutput, onRefresh,
}: {
  api: OverlayApi;
  snapshot: TaskSnapshot | null;
  jobs: Job[];
  workers: WorkerInfo[];
  now: number;
  tab: "tasks" | "jobs";
  onTab: (tab: "tasks" | "jobs") => void;
  selectedTaskId: string | null;
  onSelectTask: (id: string | null) => void;
  selectedJobId: string | null;
  onSelectJob: (id: string | null) => void;
  onOpenJobOutput: (id: string) => void;
  onRefresh: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [local, setLocal] = useState<TaskSnapshot | null>(snapshot);
  useEffect(() => { setLocal(snapshot); }, [snapshot]);
  const data = local;
  const selected = data && selectedTaskId ? data.tasks.find((task) => task.id === selectedTaskId) ?? null : null;
  const refresh = () => {
    onRefresh();
    void Promise.resolve(api.tasksList?.()).then((next) => {
      if (next && isTaskSnapshot(next)) setLocal(next);
    }).catch(() => { /* the next tasks:update retries */ });
  };
  const labelOf = (id: string) => workers.find((w) => w.id === id)?.label ?? id;
  const counts = data?.summary;

  return (
    <div className="tasks-jobs">
      <div className="task-tabs" role="tablist" aria-label="Tasks and jobs">
        <button type="button" role="tab" aria-selected={tab === "tasks"} className={tab === "tasks" ? "is-active" : ""} onClick={() => onTab("tasks")}>
          Tasks{counts && counts.total > 0 ? <span>{counts.total}</span> : null}
        </button>
        <button type="button" role="tab" aria-selected={tab === "jobs"} className={tab === "jobs" ? "is-active" : ""} onClick={() => onTab("jobs")}>
          Jobs{jobs.length ? <span>{jobs.length}</span> : null}
        </button>
        <span className="task-tabs-note">{tab === "tasks" ? "Outcomes and review" : "Worker executions"}</span>
      </div>
      {tab === "jobs" ? (
        jobs.length === 0
          ? <div className="task-empty"><strong>No jobs yet</strong><span>Delegated jobs appear here. Tasks describe outcomes; jobs record each execution.</span></div>
          : <JobsPanel jobs={jobs} api={{ jobsOutput: api.jobsOutput, jobsCancel: api.jobsCancel }} now={now} labelOf={labelOf} sel={selectedJobId} onSel={onSelectJob} />
      ) : !data ? (
        <div className="task-empty"><strong>Task state unavailable</strong><span>The task store is not loaded for this project.</span></div>
      ) : creating ? (
        <TaskForm snapshot={data} api={api} onDone={() => { setCreating(false); refresh(); }} onCancel={() => setCreating(false)} />
      ) : selected ? (
        <TaskDetail task={selected} snapshot={data} jobs={jobs} workers={workers} api={api}
          onBack={() => onSelectTask(null)} onRefresh={refresh} onSelectTask={onSelectTask} onOpenJobOutput={onOpenJobOutput} />
      ) : (
        <Board snapshot={data} workers={workers} onSelect={onSelectTask} onCreate={() => setCreating(true)} />
      )}
      {tab === "tasks" && <p className="task-footer-note">{data ?`${counts?.running ?? 0} running · ${counts?.blocked ?? 0} blocked · ${counts?.awaiting_review ?? 0} awaiting review · ${counts?.completed ?? 0} completed. Task counts, not a work estimate.` : "Task state loads with the project."}</p>}
    </div>
  );
}

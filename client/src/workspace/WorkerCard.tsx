import { useEffect, useState } from "react";
import type { CliStatus, Job, OverlayApi, PaneInfo, PtyState } from "./api";
import { workerStatus } from "./brain/status";
import { TerminalPane } from "./TerminalPane";

const FINAL = new Set(["done", "no_changes", "no_output", "error", "timeout", "cancelled"]);
const TAIL_LINES = 30;
// first real line of a task; skips handoff headings like "TASK" / "## TASK:" and strips a "TASK:" prefix
export const firstLine = (t: string) => {
  for (const raw of t.split("\n")) {
    const l = raw.replace(/^[#*\s]+/, "").replace(/^TASK\s*(:\s*|$)/, "").trim();
    if (l) return l;
  }
  return "";
};
/** "DeepSeek V4.1 Flash" -> "DeepSeek Flash": version tokens dropped so it fits a node label */
export const shortModel = (m?: string) => (m ? m.split(" ").filter((w) => !/^v?\d[\d.]*$/i.test(w)).join(" ") : "Freebuff default");
/** model of a job: chosen model, else the one Freebuff's footer shows, else "Freebuff default" (never the bare word "default") */
export const jobModel = (j: { model?: string }, fallback?: string) => j.model || fallback || "Freebuff default";
// worker id -> CLI ids shown on its card (mirrors electron/cli-updates.js)
const WORKER_CLI: Record<string, string[]> = { freebuff: ["freebuff", "freebuff-mcp"], "claude-sonnet": ["claude"], "claude-haiku": ["claude"], codex: ["codex"], copilot: ["copilot"], antigravity: ["agy"] };
export const tailOf = (out: string) => out.replace(/\s+$/, "").split("\n").slice(-TAIL_LINES).join("\n");

/** One enabled worker: state, live tail of its current job, recent jobs and an optional manual terminal. Output is always rendered as text. */
export function WorkerCard({ worker, jobs, pane, paneState, api, onOpenJob, onOpenTerminal, getInitial, defaultModel, externalTerminal = false }: {
  worker: { id: string; label: string; apiOnly?: boolean }; jobs: Job[]; pane?: PaneInfo; paneState?: PtyState;
  api: OverlayApi; onOpenJob: (id: string) => void; onOpenTerminal: () => void; getInitial: () => string; defaultModel?: string;
  /** dashboard mode: the pane lives in the right-column console, never inside this card */
  externalTerminal?: boolean;
}) {
  const mine = jobs.filter((j) => j.worker === worker.id).sort((a, b) => b.startedAt - a.startedAt);
  const cur = mine.find((j) => j.state === "running") ?? mine.find((j) => j.state === "queued");
  const running = mine.filter((j) => j.state === "running");
  const recent = mine.filter((j) => j !== cur && FINAL.has(j.state)).slice(0, 3);
  // Last 12 finished jobs as ticks, oldest left, with the success share (29 Nov).
  const strip = mine.filter((j) => FINAL.has(j.state)).slice(0, 12).reverse();
  const okCount = strip.filter((j) => j.state === "done" || j.state === "no_changes").length;
  let state = workerStatus(worker.id, undefined, mine);
  if (state === "idle" && mine[0] && (mine[0].state === "error" || mine[0].state === "timeout")) state = "error";
  const [tail, setTail] = useState("");
  const [shown, setShown] = useState(true);
  const ids = WORKER_CLI[worker.id] ?? [];
  const [cli, setCli] = useState<CliStatus[]>([]);
  const [upd, setUpd] = useState<{ id: string; msg: string; busy: boolean } | null>(null);
  const loadCli = async () => {
    try { const r = await api.cliStatus(); if (Array.isArray(r)) setCli(r.filter((c) => ids.includes(c.id))); } catch { /* version stays hidden */ }
  };
  useEffect(() => { if (ids.length) void loadCli(); }, [api, worker.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const runUpdate = async (c: CliStatus) => {
    setUpd({ id: c.id, msg: "Updating…", busy: true });
    let msg = "Update failed";
    try {
      const r = await api.cliUpdate(c.id);
      if (r && "ok" in r) msg = r.ok ? "Updated" : `Update failed: ${r.output.split("\n").filter(Boolean).pop() ?? ""}`.trim();
    } catch { /* keep generic message */ }
    setUpd({ id: c.id, msg, busy: false });
    void loadCli();
  };

  // refetch on every update of the current job (main throttles updates to a few per second)
  useEffect(() => {
    if (!cur) { setTail(""); return; }
    let stale = false;
    void (async () => {
      try { const r = await api.jobsOutput(cur.id); if (!stale) setTail(typeof r === "string" ? tailOf(r) : ""); } catch { /* keep previous text */ }
    })();
    return () => { stale = true; };
  }, [api, cur]);

  return (
    <section className={`ws-wcard ${state}`} aria-label={`${worker.label} worker`}>
      <header className="ws-wcard-head">
        <span className="truncate ws-wcard-name">{worker.label}</span>
        <span className={`ws-wpill ${state}`}>{state}</span>
        {pane && <span className={`ws-wpill term ${paneState ?? "starting"}`} title="Manual terminal">terminal {paneState ?? "starting"}</span>}
      </header>
      {cli.some((c) => c.installed) && (
        <div className="ws-wcli">
          <span className="ws-wver" title={cli.map((c) => `${c.id} ${c.installed ?? "?"}${c.launcher && c.launcher !== c.installed ? ` (launcher ${c.launcher})` : ""}${c.note ? ` — ${c.note}` : ""}`).join(" · ")}>
            {cli.filter((c) => c.installed).map((c) => (c.id === ids[0] ? `v${c.installed}` : `${c.id} v${c.installed}`)).join(" · ")}
          </span>
          {cli.filter((c) => c.updateAvailable && c.updatable !== false).map((c) => (
            <button key={c.id} type="button" className="ws-btn" disabled={!!cur || !!upd?.busy} onClick={() => void runUpdate(c)}>
              {upd?.busy && upd.id === c.id ? "Updating…" : `Update ${c.id === ids[0] ? "" : `${c.id} `}to v${c.latest}`}
            </button>
          ))}
          {upd && !upd.busy && <span className="ws-wupd" role="status">{upd.msg}</span>}
        </div>
      )}
      {worker.id === "freebuff" && running.length > 1 && (
        <ul className="ws-wrunning" aria-label="Freebuff running jobs">
          {running.map((j) => (
            <li key={j.id}><button type="button" className="ws-wrecent-btn" title={jobModel(j, defaultModel)} onClick={() => onOpenJob(j.id)}>
              <span className="ws-job-state running ws-wmodel">{shortModel(jobModel(j, defaultModel))}</span><span className="truncate" title={j.task}>{firstLine(j.task)}</span>
            </button></li>
          ))}
        </ul>
      )}
      {cur && (
        <div className="ws-wcard-job">
          <span className="truncate ws-job-task">{cur.model && <span className="ws-job-model" title={jobModel(cur, defaultModel)}>{shortModel(jobModel(cur, defaultModel))} · </span>}{firstLine(cur.task)}</span>
          <pre className="ws-wtail" aria-label={`${worker.label} live output`}>{tail || cur.lastLine}</pre>
          <button type="button" className="ws-btn" onClick={() => onOpenJob(cur.id)}>Open job</button>
        </div>
      )}
      {strip.length > 0 && (
        <div className="ws-wstrip" aria-label={`${worker.label}: ${okCount} of ${strip.length} recent jobs succeeded`}>
          {strip.map((j) => (
            <button type="button" key={j.id} className={`ws-wtick ${j.state}`} title={`${j.state} · ${firstLine(j.task)}`} aria-label={`${j.state} job`} onClick={() => onOpenJob(j.id)} />
          ))}
          <span className="ws-wstrip-n">{Math.round((okCount / strip.length) * 100)}% ok</span>
        </div>
      )}
      {recent.length > 0 && (
        <ul className="ws-wrecent" aria-label={`${worker.label} recent jobs`}>
          {recent.map((j) => (
            <li key={j.id}>
              <button type="button" className="ws-wrecent-btn" onClick={() => onOpenJob(j.id)}>
                <span className={`ws-job-state ${j.state}`}>{j.state}</span>
                <span className="truncate">{firstLine(j.task)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!worker.apiOnly && !externalTerminal && <div className="ws-wcard-term">
        {pane ? (
          <button type="button" className="ws-btn" aria-expanded={shown} onClick={() => setShown((v) => !v)}>{shown ? "Hide terminal" : "Show terminal"}</button>
        ) : (
          <button type="button" className="ws-btn" onClick={onOpenTerminal}>Open manual terminal</button>
        )}
        {pane && (
          <div className="ws-wterm" hidden={!shown}>
            <TerminalPane paneId={pane.paneId} label={pane.label} state={paneState ?? "starting"} api={api} getInitial={getInitial} active={shown} visible={shown} defaultFontSize={12} header={<></>} />
          </div>
        )}
      </div>}
      {!worker.apiOnly && externalTerminal && (
        <div className="ws-wcard-term"><button type="button" className="ws-btn" onClick={onOpenTerminal}>{pane ? "Open terminal tab" : "Open manual terminal"}</button></div>
      )}
      {worker.apiOnly && <span className="ws-wapi" title="This is an API-only worker; it has no CLI terminal">API only · no CLI terminal</span>}
    </section>
  );
}

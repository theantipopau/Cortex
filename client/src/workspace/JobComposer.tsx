import { useEffect, useState } from "react";
import { guideSummary } from "./modelGuide";
import { ago } from "../overlay/shared";
import type { OverlayApi, WorkerInfo } from "./api";

const NO_MODELS: string[] = [];
const FREEBUFF_DEFAULT = "DeepSeek V4.1 Flash";
const DEFAULT_MODEL: Record<string, string> = { freebuff: FREEBUFF_DEFAULT, copilot: "auto", antigravity: "gemini-3.8-flash-low" };

export interface FreebuffReading {
  left: number;
  unit?: string;
  used?: number;
  limit?: number;
  capturedAt?: string;
}

/** Start one job on a specific worker without going through Cortex. */
const DRAFT_KEY = "cortex.draft.job";
const MODEL_WORKERS = new Set(["freebuff", "copilot", "antigravity"]);

export function JobComposer({ workers, api, now, freebuff, initialWorker, onStarted }: {
  workers: WorkerInfo[];
  api: Pick<OverlayApi, "jobsStart">;
  now: number;
  freebuff?: FreebuffReading;
  initialWorker?: string;
  onStarted: (id: string) => void;
}) {
  const [worker, setWorker] = useState(() => (workers.find((w) => w.enabled && w.id === initialWorker) ?? workers.find((w) => w.enabled && w.id === "freebuff") ?? workers.find((w) => w.enabled))?.id ?? "");
  const [mode, setMode] = useState<"read" | "edit">("edit");
  const [model, setModel] = useState("");
  // The unsent task survives closing the composer or restarting the app (29 Nov); cleared once the job starts.
  const [task, setTaskState] = useState(() => { try { return localStorage.getItem(DRAFT_KEY) ?? ""; } catch { return ""; } });
  const setTask = (v: string) => {
    setTaskState(v);
    try { if (v) localStorage.setItem(DRAFT_KEY, v); else localStorage.removeItem(DRAFT_KEY); } catch { /* storage unavailable */ }
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // workers arrive after the first render; keep the selection valid
  useEffect(() => {
    const enabled = workers.filter((w) => w.enabled);
    if (!enabled.length) return;
    if (!enabled.some((w) => w.id === worker)) {
      const preferred = enabled.find((w) => w.id === "freebuff") ?? enabled[0];
      if (preferred) setWorker(preferred.id);
    }
  }, [workers, worker]);

  const selected = workers.find((w) => w.id === worker);
  const modelLabel = `${worker === "freebuff" ? "Freebuff" : selected?.label ?? worker} model`;
  // Freebuff, Copilot and Antigravity offer a model choice (30 Nov: Antigravity has Gemini 4 Hydrogen and Claude 4.6).
  const models = MODEL_WORKERS.has(worker) ? selected?.models ?? NO_MODELS : NO_MODELS;
  useEffect(() => {
    if (models.length) {
      const preferred = DEFAULT_MODEL[worker];
      if (!models.includes(model)) setModel(preferred && models.includes(preferred) ? preferred : (models[0] ?? ""));
    } else if (model) {
      setModel("");
    }
  }, [worker, models, model]);

  useEffect(() => {
    if (worker === "antigravity" && mode === "edit") setMode("read");
  }, [worker, mode]);

  const start = async () => {
    const text = task.trim();
    if (!text) { setError("Describe the task first."); return; }
    setBusy(true); setError(null);
    try {
      const r = await api.jobsStart({ worker, task: text, mode, ...(MODEL_WORKERS.has(worker) && model ? { model } : {}) });
      if (!r || "error" in r) { setError(r?.error || "could not start the job"); return; }
      setTask("");
      onStarted(r.jobId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not start the job");
    } finally {
      setBusy(false);
    }
  };

  if (!workers.some((w) => w.enabled)) return null;
  const freebuffText = (() => {
    if (!freebuff) return "No Freebuff reading yet";
    const unit = (freebuff.unit ?? "h").trim();
    const suffix = unit === "h" ? "h" : unit ? ` ${unit}` : "";
    const amount = typeof freebuff.used === "number" && typeof freebuff.limit === "number" ? ` · ${freebuff.used}/${freebuff.limit}${suffix}` : "";
    const at = typeof freebuff.capturedAt === "string" ? Date.parse(freebuff.capturedAt) : NaN;
    const age = Number.isFinite(at) ? ` · as of ${ago(Math.max(0, now - at))}` : "";
    return `${Math.round(freebuff.left * 10) / 10}${suffix} left${amount}${age}`;
  })();
  return (
    <section className="ws-composer" aria-label="Start a job">
      <header className="ws-composer-head">
        <strong>Start a job</strong>
        <span>Direct to selected worker</span>
      </header>
      <div className="ws-composer-row">
        <label className="ws-composer-field">
          <span>Worker</span>
          <select aria-label="Worker" value={worker} onChange={(e) => setWorker(e.target.value)}>
            {workers.filter((w) => w.enabled).map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
          </select>
        </label>
        <label className="ws-composer-field">
          <span>Mode</span>
          <select aria-label="Mode" value={mode} onChange={(e) => setMode(e.target.value === "edit" ? "edit" : "read")}>
            <option value="read">read</option>
            <option value="edit" disabled={worker === "antigravity"}>edit</option>
          </select>
        </label>
        {models.length > 0 && (
          <label className="ws-composer-field ws-composer-model">
            <span>{modelLabel}</span>
            <select aria-label={modelLabel} value={model} onChange={(e) => setModel(e.target.value)}>
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {worker === "freebuff" && guideSummary(model) && <small className="ws-composer-guide">{guideSummary(model)}</small>}
          </label>
        )}
      </div>
      <label className="ws-composer-field">
        <span>Task</span>
        <textarea aria-label="Task" value={task} rows={3} placeholder="What should this worker do?" disabled={busy}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void start(); } }} />
      </label>
      <div className="ws-composer-foot">
        <span className="ws-composer-hours">
          {worker === "freebuff" ? freebuffText : mode === "edit" ? "Edits the loaded project" : "Read-only review"}
        </span>
        <button type="button" className="ws-btn" disabled={busy || !task.trim()} onClick={() => void start()}>
          {busy ? "Starting…" : "Start job"}
        </button>
      </div>
      {error && <p className="ws-err" role="alert">{error}</p>}
    </section>
  );
}

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Job, PaneInfo, WorkerInfo } from "../api";
import { CortexMark } from "../CortexMark";
import { PULSE_MS, type ActivitySnapshot } from "./activity";
import { cortexActivity } from "../cortexActivity";
import { workerStatus } from "./status";
import { firstLine, jobModel, shortModel } from "../WorkerCard";
import { guideFor } from "../modelGuide";
import { ProviderLogo } from "../dashboard/icons";
import { fanLayout } from "./layout";
import "./brain.css";

interface Sub { key: string; label: string; tip: string; x: number; y: number; px: number; py: number }
interface Sat { key: string; workerId: string; paneId?: string; enabled: boolean; label: string; state: string; x: number; y: number; pct?: number }
const CX = 50, CY = 46, RX = 35, RY = 36; // percent of the brain region
const FINAL = new Set(["done", "no_changes", "no_output", "error", "timeout", "cancelled"]);

/** Radial map: Cortex core with one satellite per worker, stems in between. Positions are percentages so it scales with the region. */
export function Brain({ panes, states, activity, workers = [], jobs = [], model, defaultModel, quota, onSelect, now = Date.now() }: {
  panes: PaneInfo[]; states: Record<string, string>; activity: ActivitySnapshot;
  /** every configured worker: enabled ones are available (idle) even without a manual pane; disabled ones are greyed and not clickable */
  workers?: WorkerInfo[];
  jobs?: Job[];
  /** engine model shown next to the Cortex name */
  model?: string;
  /** Freebuff model read from its usage footer, for jobs without a chosen model */
  defaultModel?: string;
  /** percentage of each worker's most constrained quota window, when a source exists */
  quota?: Record<string, number>;
  /** a pane id, or the worker id when the worker has no pane yet */
  onSelect: (id: string) => void; now?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 640, h: 420 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (el.clientWidth && el.clientHeight) setSize({ w: el.clientWidth, h: el.clientHeight }); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const advisor = panes.find((p) => p.kind === "advisor");
  const cortex = cortexActivity({ advisor, pty: advisor ? states[advisor.paneId] ?? "starting" : undefined, jobs, activity, now });
  const items = workers.map((w) => {
    const p = panes.find((x) => x.kind === "worker" && x.workerId === w.id);
    const state = w.enabled ? workerStatus(w.id, p ? states[p.paneId] ?? "starting" : undefined, jobs) : "off";
    return { key: w.id, workerId: w.id, paneId: p?.paneId, enabled: w.enabled, label: w.label, state, pct: quota?.[w.id] };
  });
  const sats: Sat[] = items.map((it, i) => {
    const a = ((-90 + (360 * (i + 0.5)) / items.length) * Math.PI) / 180;
    return { ...it, x: CX + RX * Math.cos(a), y: CY + RY * Math.sin(a) };
  });
  const cState = cortex.state;
  const working = cortex.working;
  const status = cortex.label === "delegating" ? `delegating (${cortex.open})` : cortex.label;
  const runningJob = (s: Sat) => jobs.find((j) => j.worker === s.workerId && j.state === "running");
  const runningJobs = (s: Sat) => jobs.filter((j) => j.worker === s.workerId && j.state === "running");
  // a completed job gets a short return pulse in the worker's colour
  const recentFinal = (s: Sat) => jobs
    .filter((j) => j.worker === s.workerId && FINAL.has(j.state) && Number.isFinite(j.endedAt) && now - j.endedAt! <= PULSE_MS)
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
  // 2+ running Freebuff jobs: the node splits into one sub-node per job on a short stem beyond it
  const subs: Sub[] = sats.filter((s) => s.workerId === "freebuff").flatMap((s) => {
    const rj = runningJobs(s);
    if (rj.length < 2) return [];
    const { w, h } = size, pct = (v: number, t: number) => (v / t) * 100;
    const pos = fanLayout({ x: (CX / 100) * w, y: (CY / 100) * h }, { x: (s.x / 100) * w, y: (s.y / 100) * h }, rj.length, w, h,
      { w: Math.min(144, w * 0.3), h: 26 }, { w: Math.min(168, w * 0.29), h: 56 });
    return rj.map((j, k) => {
      const m = jobModel(j, defaultModel);
      const guide = guideFor(m);
      return {
        key: `${s.key}:${j.id}`, label: `${shortModel(m)}: ${firstLine(j.task)}`,
        tip: `${m}: ${firstLine(j.task).slice(0, 80)}${guide ? ` · ${guide.bestFor.slice(0, 2).join(", ")}` : ""}`,
        x: pct(pos[k]!.x, w), y: pct(pos[k]!.y, h), px: s.x, py: s.y,
      };
    });
  });
  const tipText = (s: Sat) => {
    const j = runningJob(s);
    if (j && j.worker === "freebuff") {
      const m = jobModel(j, defaultModel);
      const guide = guideFor(m);
      return `${m}: ${firstLine(j.task).slice(0, 80)}${j.lastLine ? ` — ${j.lastLine}` : ""}${guide ? ` · ${guide.bestFor.slice(0, 2).join(", ")}` : ""}`;
    }
    if (j) return `${j.task.split("\n")[0]!.trim().slice(0, 80)}${j.lastLine ? ` — ${j.lastLine}` : ""}`;
    return `${activity[s.paneId ?? ""]?.lastLine || (s.paneId ? "no output yet" : s.enabled ? "idle" : "off")}${typeof s.pct === "number" ? ` · quota ${Math.round(s.pct)}% used` : ""}`;
  };
  const tip = sats.find((s) => s.key === hover);
  const subTip = subs.find((s) => s.key === hover);

  return (
    <div className="ws-brainmap" ref={ref}>
      <div className="ws-brain-halo" aria-hidden="true" />
      <svg className="ws-stems" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <g className="ws-aura-rings">
          <ellipse cx={CX} cy={CY} rx="42" ry="40" />
          <ellipse cx={CX} cy={CY} rx="29" ry="27" />
          <path d={`M 16 ${CY} C 28 ${CY - 22}, 41 ${CY - 26}, ${CX} ${CY - 31} S 72 ${CY - 22}, 84 ${CY}`} />
        </g>
        {sats.map((s) => {
          const on = !!runningJob(s); // only real jobs light a stem; idle TUIs redraw and would give false pulses
          const back = !on && recentFinal(s);
          return (
            <g key={s.key} className={`ws-stem ${s.state}${on ? " pulse job-active" : ""}${back ? " job-return" : ""}`} data-worker={s.workerId}>
              <line x1={CX} y1={CY} x2={s.x} y2={s.y} vectorEffect="non-scaling-stroke" />
              {on && (
                <path className="ws-packet" d="M0 0h0" vectorEffect="non-scaling-stroke">
                  <animateMotion dur="1.2s" repeatCount="indefinite" path={`M${CX} ${CY} L${s.x} ${s.y}`} />
                </path>
              )}
              {back && (
                <path className="ws-packet ws-packet-return" d="M0 0h0" vectorEffect="non-scaling-stroke">
                  <animateMotion dur=".8s" repeatCount="1" path={`M${s.x} ${s.y} L${CX} ${CY}`} />
                </path>
              )}
            </g>
          );
        })}
        {subs.map((u) => (
          <g key={u.key} className="ws-stem running pulse job-active" data-worker="freebuff">
            <line x1={u.px} y1={u.py} x2={u.x} y2={u.y} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <div className="ws-core-wrap" style={{ left: `${CX}%`, top: `${CY}%` }}>
        <button type="button" className={`ws-core ${cState}${working ? " pulse" : ""}`} aria-label="Cortex core" onClick={() => advisor && onSelect(advisor.paneId)} disabled={!advisor}>
          <CortexMark label="Cortex" size={52} />
        </button>
        <p className="ws-core-status">Cortex{model ? ` (${model})` : ""} · {status}</p>
      </div>
      {sats.map((s) => (
        <button key={s.key} type="button" className={`ws-node ${s.state}${s.state === "working" ? " pulse" : ""}`}
          data-worker={s.workerId}
          style={{ left: `${s.x}%`, top: `${s.y}%`, "--q": `${s.pct ?? 0}%` } as CSSProperties}
          aria-label={`${s.label}, ${s.state}${typeof s.pct === "number" ? `, quota ${Math.round(s.pct)} percent used` : ""}`} aria-disabled={!s.enabled || undefined}
          onClick={() => s.enabled && onSelect(s.paneId ?? s.workerId)}
          onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(s.key)} onBlur={() => setHover(null)}>
          <span className="ws-node-icon" aria-hidden="true"><ProviderLogo id={s.workerId} size={20} /></span>
          <span className="ws-node-label truncate" title={s.label}>{s.label.replace(/\s*\([^)]*\)\s*$/, "")}</span>
          <span className="ws-node-pill">{s.state}{typeof s.pct === "number" ? ` · ${Math.round(s.pct)}%` : ""}</span>
        </button>
      ))}
      {subs.map((u) => (
        <button key={u.key} type="button" className="ws-node ws-sub running pulse" data-worker="freebuff" style={{ left: `${u.x}%`, top: `${u.y}%` }} aria-label={u.tip}
          onMouseEnter={() => setHover(u.key)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(u.key)} onBlur={() => setHover(null)}>
          <span className="ws-node-label truncate" title={u.tip}>{u.label}</span>
        </button>
      ))}
      {subTip && (
        <div role="tooltip" className={`ws-tip${subTip.y > 50 ? " ws-tip-up" : ""}`} style={{ left: `${subTip.x}%`, top: `${subTip.y}%`, ["--tx" as string]: `-${Math.round(subTip.x)}%` }}>
          {subTip.tip}
        </div>
      )}
      {tip && (
        <div role="tooltip" className={`ws-tip${tip.y > 50 ? " ws-tip-up" : ""}`} style={{ left: `${tip.x}%`, top: `${tip.y}%`, ["--tx" as string]: `-${Math.round(tip.x)}%` }}>
          {tip.label}: {tipText(tip)}
        </div>
      )}
    </div>
  );
}

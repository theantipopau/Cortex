import { Fragment } from "react";
import { X } from "lucide-react";
import type { TelemetryMetric, TelemetrySnapshot } from "../api";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function gb(value: number | null): string {
  return value === null ? "Unavailable" : (value / GB).toFixed(1);
}

function pct(value: number | null, digits = 1): string {
  return value === null ? "Unavailable" : `${value.toFixed(digits)}%`;
}

function bytes(value: number | null): string {
  if (value === null) return "Unavailable";
  if (value >= GB) return `${(value / GB).toFixed(1)} GB`;
  if (value >= MB) return `${(value / MB).toFixed(1)} MB`;
  return `${Math.round(value)} B`;
}

function uptime(seconds: number | null): string {
  if (seconds === null) return "Unavailable";
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${total % 60}s`;
  return `${total}s`;
}

function valueOf(metric?: TelemetryMetric | null): number | null {
  return metric && typeof metric.value === "number" ? metric.value : null;
}

function reasonOf(metric?: TelemetryMetric | null): string | null {
  return metric && typeof metric.reason === "string" && metric.reason.trim() ? metric.reason : null;
}

function metricTitle(metric?: TelemetryMetric | null): string | undefined {
  return reasonOf(metric) || undefined;
}

interface RuntimeBarProps {
  telemetry: TelemetrySnapshot | null;
  /** What the collapsed session panels would say, e.g. "Plan 3/9"; empty while they are open. */
  extras?: { label: string; value: string; warn?: boolean }[];
  open: boolean;
  onOpen: () => void;
  bottomOpen: boolean;
  onToggleBottom: () => void;
}

/** The compact bar is intentionally one line: the details live in Runtime. */
export function RuntimeBar({ telemetry, extras = [], open, onOpen, bottomOpen, onToggleBottom }: RuntimeBarProps) {
  const cpu = telemetry?.system.cpu;
  const memory = telemetry?.system.memory;
  const gpu = telemetry?.gpu;
  const ram = memory && memory.usedBytes !== null && memory.totalBytes !== null
    ? `${gb(memory.usedBytes)}/${gb(memory.totalBytes)} GB`
    : "Unavailable";
  const vram = gpu && gpu.dedicatedUsed.value !== null && gpu.dedicatedTotal.value !== null
    ? `${gb(gpu.dedicatedUsed.value)}/${gb(gpu.dedicatedTotal.value)} GB`
    : "Unavailable";
  return (
    <div className="dash-statusbar">
      <button type="button" className="dash-statusbar-main" onClick={onOpen} aria-haspopup="dialog" aria-expanded={open} title="Open Runtime details">
        <span className="dash-statusbar-item" title={metricTitle(cpu)}>CPU <strong>{pct(valueOf(cpu), 0)}</strong></span>
        <span className="dash-statusbar-sep" aria-hidden="true">|</span>
        <span className="dash-statusbar-item" title={memory?.reason || undefined}>RAM <strong>{ram}</strong></span>
        <span className="dash-statusbar-sep" aria-hidden="true">|</span>
        <span className="dash-statusbar-item" title={metricTitle(gpu?.utilization)}>GPU <strong>{pct(valueOf(gpu?.utilization), 0)}</strong></span>
        <span className="dash-statusbar-sep" aria-hidden="true">|</span>
        <span className="dash-statusbar-item" title={reasonOf(gpu?.dedicatedUsed) || reasonOf(gpu?.dedicatedTotal) || undefined}>VRAM <strong>{vram}</strong></span>
        {extras.map((x) => (
          <Fragment key={x.label}>
            <span className="dash-statusbar-sep" aria-hidden="true">|</span>
            <span className="dash-statusbar-item">{x.label} <strong className={x.warn ? "dash-warn-text" : undefined}>{x.value}</strong></span>
          </Fragment>
        ))}
      </button>
      <button type="button" className="dash-statusbar-toggle" aria-label={bottomOpen ? "Collapse session panels" : "Expand session panels"} aria-expanded={bottomOpen} title={bottomOpen ? "Collapse session panels" : "Expand session panels"} onClick={onToggleBottom}>
        <svg className={`dash-statusbar-chevron${bottomOpen ? " is-open" : ""}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </div>
  );
}

function Metric({ label, value, reason, mono = true }: { label: string; value: string | null; reason?: string | null; mono?: boolean }) {
  return (
    <div className="runtime-metric">
      <dt>{label}</dt>
      <dd>
        <span className={`runtime-value${value === null ? " is-unavailable" : ""}${mono ? "" : " is-ui"}`}>{value ?? "Unavailable"}</span>
        {value === null && <small>{reason || "Telemetry is not available yet."}</small>}
      </dd>
    </div>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <section className="runtime-section" aria-label={title}>
      <header><span className="dash-eyebrow">{subtitle}</span><h3>{title}</h3></header>
      <dl className="runtime-list">{children}</dl>
    </section>
  );
}

export function Sparkline({ values, label, max = 100, compact = false }: { values: (number | null)[]; label: string; max?: number; compact?: boolean }) {
  const points: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const x = values.length <= 1 ? 0 : (i / (values.length - 1)) * 120;
    const y = 32 - Math.max(0, Math.min(max, value)) / max * 30;
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return (
    <div className={`runtime-spark${compact ? " is-compact" : ""}`} aria-label={`${label} session history`}>
      {points.length > 1 ? (
        <svg viewBox="0 0 120 32" preserveAspectRatio="none" role="img" aria-label={`${label} history`}>
          <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : <span>Collecting…</span>}
    </div>
  );
}

function History({ telemetry }: { telemetry: TelemetrySnapshot | null }) {
  const history = telemetry?.history;
  if (!history || history.at.length < 2) return <p className="dash-muted">Session history is collecting. It is held in memory only and never written to disk.</p>;
  const last = (values: (number | null)[]) => [...values].reverse().find((v) => typeof v === "number") ?? null;
  return (
    <div className="runtime-history">
      <header><span className="dash-eyebrow">Session history</span><span className="dash-muted">{history.at.length} samples · 5s · 30 min max</span></header>
      <div className="runtime-history-grid">
        <div><span>CPU</span><strong>{pct(last(history.cpu))}</strong><Sparkline values={history.cpu} label="CPU" /></div>
        <div><span>RAM</span><strong>{pct(last(history.ram))}</strong><Sparkline values={history.ram} label="RAM" /></div>
        <div><span>GPU</span><strong>{pct(last(history.gpu))}</strong><Sparkline values={history.gpu} label="GPU" /></div>
        <div><span>VRAM</span><strong>{pct(last(history.vram))}</strong><Sparkline values={history.vram} label="VRAM" /></div>
        <div><span>Disk free</span><strong>{pct(last(history.diskFreePct))}</strong><Sparkline values={history.diskFreePct} label="Disk free" /></div>
      </div>
    </div>
  );
}

export function RuntimeDetails({ telemetry, onClose }: { telemetry: TelemetrySnapshot | null; onClose: () => void }) {
  const system = telemetry?.system;
  const cortex = telemetry?.cortex;
  const gpu = telemetry?.gpu;
  const memoryUsedPct = system && system.memory.usedBytes !== null && system.memory.totalBytes
    ? (system.memory.usedBytes / system.memory.totalBytes) * 100
    : null;
  return (
    <div className="dash-overlay" role="dialog" aria-modal="true" aria-label="Runtime details" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="dash-drawer runtime-drawer">
        <header className="dash-drawer-head">
          <div><span className="dash-eyebrow">System telemetry</span><h2>Runtime</h2><p className="dash-muted">Live samples from the main process. Unavailable values keep their reason.</p></div>
          <button type="button" className="dash-icon-btn" aria-label="Close runtime details" onClick={onClose}><X size={17} /></button>
        </header>
        {!telemetry ? <p className="dash-muted runtime-empty">Waiting for the first telemetry snapshot…</p> : (
          <div className="runtime-grid">
            <Section title="System" subtitle="Machine">
              <Metric label="CPU" value={pct(valueOf(system?.cpu))} reason={reasonOf(system?.cpu)} />
              <Metric label="RAM" value={system && system.memory.usedBytes !== null && system.memory.totalBytes !== null ? `${gb(system.memory.usedBytes)}/${gb(system.memory.totalBytes)} GB (${pct(memoryUsedPct)})` : null} reason={system?.memory.reason} />
              <Metric label="GPU" value={gpu?.utilization.value !== null && gpu?.utilization.value !== undefined ? pct(gpu.utilization.value) : null} reason={reasonOf(gpu?.utilization)} />
              <Metric label="VRAM" value={gpu && gpu.dedicatedUsed.value !== null && gpu.dedicatedTotal.value !== null ? `${gb(gpu.dedicatedUsed.value)}/${gb(gpu.dedicatedTotal.value)} GB` : null} reason={reasonOf(gpu?.dedicatedUsed) || reasonOf(gpu?.dedicatedTotal)} />
              <Metric label="Project disk" value={system && system.disk.freeBytes !== null && system.disk.totalBytes !== null ? `${bytes(system.disk.freeBytes)} free / ${bytes(system.disk.totalBytes)}` : null} reason={system?.disk.reason} />
            </Section>
            <Section title="Cortex" subtitle="This process tree">
              <Metric label="Process CPU" value={pct(valueOf(cortex?.mainCpu))} reason={reasonOf(cortex?.mainCpu)} />
              <Metric label="Renderer CPU" value={pct(valueOf(cortex?.rendererCpu))} reason={reasonOf(cortex?.rendererCpu)} />
              <Metric label="Process-tree RAM" value={bytes(valueOf(cortex?.treeRam))} reason={reasonOf(cortex?.treeRam)} />
              <Metric label="Renderer RAM" value={bytes(valueOf(cortex?.rendererRam))} reason={reasonOf(cortex?.rendererRam)} />
              <Metric label="Child processes" value={cortex?.childProcesses.value !== null && cortex?.childProcesses.value !== undefined ? String(cortex.childProcesses.value) : null} reason={reasonOf(cortex?.childProcesses)} />
              <Metric label="Uptime" value={uptime(valueOf(cortex?.uptimeSec))} reason={reasonOf(cortex?.uptimeSec)} />
            </Section>
            <Section title="GPU" subtitle="Adapter">
              <Metric label="Adapter" value={gpu?.adapter || null} reason={gpu?.reason || "Electron did not report a GPU adapter."} mono={false} />
              <Metric label="Driver" value={gpu?.driver || null} reason={gpu?.reason || "The driver version is unavailable."} />
              <Metric label="Hardware acceleration" value={gpu?.hardwareAcceleration === null || gpu?.hardwareAcceleration === undefined ? null : gpu.hardwareAcceleration ? "Enabled" : "Disabled"} reason={gpu?.hardwareAccelerationReason} mono={false} />
              <Metric label="Live utilisation" value={gpu?.utilization.value !== null && gpu?.utilization.value !== undefined ? pct(gpu.utilization.value) : null} reason={reasonOf(gpu?.utilization)} />
              <Metric label="Dedicated VRAM" value={gpu && gpu.dedicatedUsed.value !== null ? bytes(gpu.dedicatedUsed.value) : null} reason={reasonOf(gpu?.dedicatedUsed)} />
              <Metric label="Dedicated total" value={gpu && gpu.dedicatedTotal.value !== null ? bytes(gpu.dedicatedTotal.value) : null} reason={reasonOf(gpu?.dedicatedTotal)} />
              <Metric label="Shared memory" value={gpu && gpu.sharedUsed.value !== null ? bytes(gpu.sharedUsed.value) : null} reason={reasonOf(gpu?.sharedUsed)} />
              <Metric label="Telemetry health" value={gpu?.health ? (gpu.health === "live" ? "Live" : gpu.health === "partial" ? "Partial" : "Unavailable") : null} reason={gpu?.reason} mono={false} />
            </Section>
          </div>
        )}
        <History telemetry={telemetry} />
      </aside>
    </div>
  );
}

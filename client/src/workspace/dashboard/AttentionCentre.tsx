import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertCircle, AlertTriangle, Check, Info, X } from "lucide-react";
import { ageLabel } from "./model";
import { ATTENTION_GROUPS, splitAttention, type AttentionItem, type AttentionSeverity } from "./attention";
import type { AttentionSnapshot } from "../api";

const ICON: Record<AttentionSeverity, typeof AlertTriangle> = {
  critical: AlertTriangle, action: AlertCircle, degraded: Activity, info: Info,
};
const SEVERITY_LABEL: Record<AttentionSeverity, string> = {
  critical: "Critical", action: "Action", degraded: "Degraded", info: "Info",
};

function Row({ item, now, onAction, onAcknowledge }: {
  item: AttentionItem & { resolvedAt?: number }; now: number;
  onAction?: (item: AttentionItem) => void; onAcknowledge?: (item: AttentionItem) => void;
}) {
  const Icon = ICON[item.severity];
  const status = item.state === "resolved" ? `Resolved ${ageLabel(now - (item.resolvedAt ?? now))}` : item.state === "acknowledged" ? "Acknowledged" : SEVERITY_LABEL[item.severity];
  return (
    <li className={`dash-attention-item ${item.severity}`}>
      <span className="dash-attention-icon" aria-hidden="true"><Icon size={14} /></span>
      <div className="dash-attention-body">
        <div className="dash-attention-headline">
          <strong className="dash-attention-title">{item.title}</strong>
          <span className="dash-attention-age">{ageLabel(now - item.detectedAt)}</span>
        </div>
        <span className="dash-attention-source">{item.category} · {item.sourceId}</span>
        <span className="dash-attention-detail">{item.detail}</span>
        <span className="dash-attention-hint">{item.fixHint}</span>
        <div className="dash-attention-row-actions">
          <span className={`dash-attention-status ${item.state}`}>{status}</span>
          {item.state === "active" && onAction && (
            <button type="button" className="dash-attention-action" onClick={() => onAction(item)}>{item.action.label}</button>
          )}
          {item.state === "active" && onAcknowledge && (
            <button type="button" className="dash-attention-ack" onClick={() => onAcknowledge(item)}>Acknowledge</button>
          )}
        </div>
      </div>
    </li>
  );
}

function Grouped({ items, now, onAction, onAcknowledge }: {
  items: AttentionItem[]; now: number; onAction: (item: AttentionItem) => void; onAcknowledge: (item: AttentionItem) => void;
}) {
  return (
    <>
      {ATTENTION_GROUPS.map((group) => {
        const list = items.filter((i) => i.severity === group.severity);
        if (!list.length) return null;
        return (
          <section key={group.severity} className="dash-attention-group" aria-label={group.label}>
            <h4>{group.label}<span>{list.length}</span></h4>
            <ul>{list.map((item) => <Row key={item.id} item={item} now={now} onAction={onAction} onAcknowledge={onAcknowledge} />)}</ul>
          </section>
        );
      })}
    </>
  );
}

/** How long the emptied popup stays before closing itself. */
export const AUTO_CLOSE_MS = 500;

/**
 * One status control for every current condition. The main process owns the
 * acknowledgement fingerprints and the last 20 resolved departures, so a
 * renderer reload cannot forget them. This component only renders that
 * revisioned snapshot and requests changes through the desktop callbacks.
 */
export function AttentionCentre({ snapshot, now, onAction, onAcknowledge, onAcknowledgeAll, onReactivate, initialOpen = false }: {
  snapshot: AttentionSnapshot; now: number; onAction: (item: AttentionItem) => void;
  onAcknowledge?: (item: AttentionItem) => void;
  onAcknowledgeAll?: (items: AttentionItem[]) => void;
  onReactivate?: () => void;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [full, setFull] = useState<"active" | "acknowledged" | "resolved" | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const items = snapshot.items;
  const resolved = snapshot.resolved;
  const { active, acknowledged: acked } = useMemo(() => splitAttention(items, snapshot.acknowledged), [items, snapshot.acknowledged]);

  useEffect(() => {
    if (initialOpen) setOpen(true);
  }, [initialOpen]);

  // 3.1.5: once nothing is left to acknowledge, the popup tidies itself away. Only on a fall from
  // some to none, so opening an empty popup keeps it open; a new matter inside the delay cancels it.
  const prevActive = useRef(active.length);
  useEffect(() => {
    const prev = prevActive.current;
    prevActive.current = active.length;
    if (!open || prev === 0 || active.length > 0) return;
    const t = setTimeout(() => setOpen(false), AUTO_CLOSE_MS);
    return () => clearTimeout(t);
  }, [active.length, open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const acknowledge = (item: AttentionItem) => onAcknowledge?.(item);
  const acknowledgeAll = () => onAcknowledgeAll?.(active);

  const badge = active.length;
  const label = `${badge} item${badge === 1 ? "" : "s"}`;

  return (
    <div className="dash-attention-wrap" ref={wrap}>
      <button
        type="button"
        className={`dash-attention-btn${items.length ? " has-items" : " is-nominal"}${badge === 0 && items.length ? " is-acknowledged" : ""}`}
        aria-label={`Attention, ${badge} item${badge === 1 ? "" : "s"}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={badge ? `${label} need attention` : items.length ? "All current conditions are acknowledged" : "No current problems"}
        onClick={() => setOpen((v) => !v)}
      >
        <i aria-hidden="true" />
        <span>Attention {badge}</span>
      </button>

      {open && (items.length > 0 || resolved.length > 0) && (
        <div className="dash-attention-pop" role="dialog" aria-label="Attention centre">
          <header className="dash-attention-header">
            <div>
              <span className="dash-eyebrow">Attention</span>
              <strong>{label} need attention</strong>
            </div>
            <div className="dash-attention-header-actions">
              {active.length > 0 && <button type="button" className="dash-attention-ack" onClick={acknowledgeAll}>Acknowledge all</button>}
              <button type="button" className="dash-icon-btn" aria-label="Close attention" onClick={() => setOpen(false)}><X size={14} /></button>
            </div>
          </header>
          <div className="dash-attention-scroll">
            {active.length === 0
              ? <p className="dash-attention-empty"><Check size={14} /> Every current condition is acknowledged. A changed condition returns here automatically.</p>
              : <Grouped items={active} now={now} onAction={onAction} onAcknowledge={acknowledge} />}
          </div>
          <footer className="dash-attention-footer">
            <span>{items.length} current · {acked.length} acknowledged · {resolved.length} resolved this session</span>
            <button type="button" onClick={() => { setFull("active"); setOpen(false); }}>View all</button>
          </footer>
        </div>
      )}

      {full && (
        <div className="dash-attention-overlay" role="dialog" aria-modal="true" aria-label="Attention centre, all items" onMouseDown={(e) => { if (e.target === e.currentTarget) setFull(null); }}>
          <div className="dash-attention-dialog">
            <header className="dash-attention-header">
              <div><span className="dash-eyebrow">Attention</span><strong>{items.length} current condition{items.length === 1 ? "" : "s"}</strong></div>
              <button type="button" className="dash-icon-btn" aria-label="Close attention centre" onClick={() => setFull(null)}><X size={15} /></button>
            </header>
            <div className="dash-attention-tabs" role="tablist" aria-label="Attention groups">
              <button type="button" role="tab" aria-selected={full === "active"} onClick={() => setFull("active")}>Active<span>{active.length}</span></button>
              <button type="button" role="tab" aria-selected={full === "acknowledged"} onClick={() => setFull("acknowledged")}>Acknowledged<span>{acked.length}</span></button>
              <button type="button" role="tab" aria-selected={full === "resolved"} onClick={() => setFull("resolved")}>Recently resolved<span>{resolved.length}</span></button>
            </div>
            <div className="dash-attention-scroll dash-attention-full">
              {full === "active" && (active.length
                ? <Grouped items={active} now={now} onAction={onAction} onAcknowledge={acknowledge} />
                : <p className="dash-attention-empty"><Check size={14} /> No active conditions.</p>)}
              {full === "acknowledged" && (acked.length
                ? <ul className="dash-attention-plain">{acked.map((item) => <Row key={item.id} item={item} now={now} onAction={onAction} onAcknowledge={acknowledge} />)}</ul>
                : <p className="dash-attention-empty">No acknowledged conditions.</p>)}
              {full === "resolved" && (resolved.length
                ? <ul className="dash-attention-plain">{resolved.map((item) => <Row key={`${item.id}:${item.resolvedAt}`} item={item} now={now} />)}</ul>
                : <p className="dash-attention-empty">Nothing has resolved in this session yet.</p>)}
            </div>
            <footer className="dash-attention-footer">
              <span>Persistent faults cannot be dismissed permanently.</span>
              <button type="button" onClick={() => { setFull("active"); onReactivate?.(); }}>Reactivate acknowledged</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

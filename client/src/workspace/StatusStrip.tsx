import type { ReactNode } from "react";
export type ItemState = "working" | "queued" | "idle" | "running" | "starting" | "exited" | "error" | "off" | "connected" | "unreachable" | "unauthorized" | "not-configured" | "loading";
export interface StripItem { id: string; label: string; model?: string; state: ItemState; stateLabel?: string; title?: string; icon?: ReactNode; onClick?: () => void }

export function StatusStrip({ items }: { items: StripItem[] }) {
  return (
    <ul className="ws-strip" aria-label="Status">
      {items.map((i) => {
        const text = `${i.label}${i.model ? ` (${i.model})` : ""}`;
        const stateText = i.stateLabel ?? i.state;
        const shown = i.state !== "running" && i.state !== "starting";
        return (
          <li key={i.id} className="ws-strip-item" data-state={i.state} title={i.title ?? `${text}: ${i.state}`}>
            {i.onClick ? (
              <button type="button" className="ws-strip-btn" onClick={i.onClick}>
                {i.icon ?? <span className="ws-dot" aria-hidden="true" />}
                <span className="truncate">{text}{shown ? ` · ${stateText}` : ""}</span>
              </button>
            ) : (
              <>
                {i.icon ?? <span className="ws-dot" aria-hidden="true" />}
                <span className="truncate">{text}{shown ? ` · ${stateText}` : ""}</span>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

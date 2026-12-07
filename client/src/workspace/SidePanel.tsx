import type { ReactNode } from "react";
import { TerminalVisibilityContext } from "./TerminalPane";

export const SIDE_TABS = ["workers", "usage", "skills", "plugins", "memory", "activity"] as const;
export type SideTab = (typeof SIDE_TABS)[number];
const NAMES: Record<SideTab, string> = { workers: "Workers", usage: "Usage", skills: "Skills", plugins: "Plugins", memory: "Memory", activity: "Activity" };
const SOON = <p className="ov-none">Coming in the next task</p>;

/** Every panel stays mounted (hidden when inactive) so terminals keep running. */
export function SidePanel({ tab, onTab, panels }: { tab: SideTab; onTab: (t: SideTab) => void; panels: Partial<Record<SideTab, ReactNode>> }) {
  return (
    <aside className="ws-side" aria-label="Side panel">
      <div className="ws-sidetabs" role="tablist" aria-label="Side panel tabs">
        {SIDE_TABS.map((t) => (
          <button key={t} type="button" role="tab" id={`side-tab-${t}`} aria-controls={`side-${t}`} aria-selected={t === tab}
            className={`ws-tab${t === tab ? " is-active" : ""}`} onClick={() => onTab(t)}>{NAMES[t]}</button>
        ))}
      </div>
      {SIDE_TABS.map((t) => (
        <div key={t} className="ws-sidebody" role="tabpanel" id={`side-${t}`} aria-labelledby={`side-tab-${t}`} hidden={t !== tab}>
          <TerminalVisibilityContext.Provider value={t === tab}>{panels[t] ?? SOON}</TerminalVisibilityContext.Provider>
        </div>
      ))}
    </aside>
  );
}

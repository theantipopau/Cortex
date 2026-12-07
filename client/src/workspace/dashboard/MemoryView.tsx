import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import type { Decision, OverlayApi } from "../api";

const DOCS = [["CORTEX.md", "What Cortex knows"], ["plan.md", "Current plan"]] as const;

/** Read-only view of Cortex's memory: its project notes, the plan and recently answered decisions. */
export function MemoryView({ api, activeId, recentDecisions }: { api: Pick<OverlayApi, "cortexDocRead">; activeId: string | null; recentDecisions: Decision[] }) {
  const [doc, setDoc] = useState<(typeof DOCS)[number][0]>("CORTEX.md");
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => { try { const t = await api.cortexDocRead?.(doc); if (live) setText(typeof t === "string" ? t : null); } catch { /* keep the last one */ } };
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => { live = false; clearInterval(t); };
  }, [api, doc, activeId]);
  return (
    <section className="dash-panel dash-memory" aria-label="Memory">
      <header className="dash-panel-head">
        <div><span className="dash-eyebrow">Read only, from .cortex</span><h2>Memory</h2></div>
        <div className="dash-tabs" role="tablist" aria-label="Memory files">
          {DOCS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={doc === id} className={`dash-tab${doc === id ? " is-active" : ""}`} onClick={() => setDoc(id)}>{label}</button>)}
        </div>
      </header>
      {text ? <pre className="dash-memory-doc">{text}</pre> : <div className="dash-empty"><BookOpen size={28} /><strong>Nothing here yet</strong><span>Cortex writes .cortex/{doc} as it works.</span></div>}
      {recentDecisions.length > 0 && (
        <div className="dash-summary-sec">
          <h3>Recent decisions</h3>
          <ul>{recentDecisions.slice(0, 12).map((d) => <li key={d.id}><div><span><strong>{d.id}</strong> {d.question}{d.answer?.label ? ` → ${d.answer.label}` : ""}</span></div></li>)}</ul>
        </div>
      )}
    </section>
  );
}

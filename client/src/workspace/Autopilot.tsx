import { useEffect, useState } from "react";
import type { ErrorResult, OverlayApi, RunStatus } from "./api";

const POLL_MS = 5000;
const isErr = (r: unknown): r is ErrorResult => !!r && typeof r === "object" && "error" in r;
const fmt = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

/** Banner while an autopilot run is active, with the read-only checklist from .cortex/plan.md. */
export function Autopilot({ api }: { api: OverlayApi }) {
  const [run, setRun] = useState<RunStatus | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    const poll = async () => {
      try {
        const r = await api.runStatus();
        if (!live) return;
        const cur = r && !isErr(r) ? r : null;
        setRun(cur); setNow(Date.now());
        if (!cur) { setPlan(null); return; }
        const p = await api.planRead();
        if (live) setPlan(typeof p === "string" ? p : null);
      } catch { /* banner stays as it was */ }
    };
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  if (!run) return null;
  const items = (plan ?? "").split(/\r?\n/).map((l) => /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  return (
    <section className="ws-autopilot ov-frame" aria-label="Autopilot">
      <p><strong>Autopilot</strong> · {run.goal} · elapsed {fmt(now - run.startedAt)} · {fmt(run.deadline - now)} left</p>
      {items.length > 0 && (
        <ul className="ws-plan">
          {items.map((m, i) => <li key={i}><input type="checkbox" checked={m[1] !== " "} readOnly disabled aria-label={m[2]} /> {m[2]}</li>)}
        </ul>
      )}
    </section>
  );
}

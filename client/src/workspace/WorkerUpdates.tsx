import { useEffect, useState } from "react";
import type { CliStatus, OverlayApi } from "./api";

const SOURCE: Record<string, string> = { winget: "winget", npm: "npm", native: "native" };

/** One collapsed CLI panel for the Workers view: installed versions, source, and updates. */
export function WorkerUpdates({ api }: { api: Pick<OverlayApi, "cliStatus" | "cliUpdate"> }) {
  const [cli, setCli] = useState<CliStatus[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = async () => {
    try { const r = await api.cliStatus(); if (Array.isArray(r)) setCli(r); } catch { /* unknown */ }
  };
  useEffect(() => { void load(); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps
  const found = cli.filter((c) => c.installed || c.updateAvailable);
  if (!found.length) return null;
  const updates = found.filter((c) => c.updateAvailable && c.updatable !== false);
  const run = async (c: CliStatus) => {
    setBusy(c.id);
    try { await api.cliUpdate(c.id); } catch { /* refresh reports the state */ }
    setBusy(null);
    void load();
  };
  return (
    <details className="ws-updates" aria-label="CLI versions and updates">
      <summary>CLIs ({found.length}){updates.length ? ` · ${updates.length} update${updates.length === 1 ? "" : "s"}` : ""}</summary>
      <div className="ws-updates-body">
        {found.map((c) => (
          <div key={c.id} className="ws-updates-row">
            <span className="ws-updates-name" title={[c.path, c.note].filter(Boolean).join(" · ") || undefined}>
              {c.id} · {c.installed ?? "?"}
              {c.latest && c.latest !== c.installed ? ` → ${c.latest}` : ""}
              {c.source ? <span className="ws-updates-src"> {SOURCE[c.source] ?? c.source}</span> : null}
              {c.note ? <span className="ws-updates-note"> · {c.note}</span> : null}
            </span>
            {c.updateAvailable && c.updatable !== false ? (
              <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void run(c)}>
                {busy === c.id ? "Updating…" : "Update"}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </details>
  );
}

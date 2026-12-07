import { useEffect, useState } from "react";
import type { OverlayApi } from "../api";
import { highlightLine } from "./highlight";

export interface DiffLine { kind: "add" | "del" | "ctx" | "hunk" | "note"; text: string; old?: number; new?: number }

/** Unified diff to rows with old/new line numbers; git's file headers are dropped (29 Nov). */
export function parseDiff(diff: string): DiffLine[] {
  const rows: DiffLine[] = [];
  let oldN = 0;
  let newN = 0;
  let inHunk = false;
  for (const line of diff.replace(/\r/g, "").split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) {
      oldN = Number(h[1]); newN = Number(h[2]); inHunk = true;
      rows.push({ kind: "hunk", text: h[3]?.trim() || `line ${newN}` });
    } else if (!inHunk) {
      if (line.startsWith("Binary files")) rows.push({ kind: "note", text: "Binary file" });
    } else if (line.startsWith("+")) rows.push({ kind: "add", text: line.slice(1), new: newN++ });
    else if (line.startsWith("-")) rows.push({ kind: "del", text: line.slice(1), old: oldN++ });
    else if (line.startsWith(" ")) rows.push({ kind: "ctx", text: line.slice(1), old: oldN++, new: newN++ });
    else if (line.startsWith("\\")) rows.push({ kind: "note", text: line.slice(2) });
    else if (line.startsWith("diff --git")) inHunk = false;
    else if (line.startsWith("…")) rows.push({ kind: "note", text: line });
  }
  return rows;
}

/** One changed file's diff, loaded when shown. Green added, red removed, with line numbers. */
export function DiffView({ api, jobId, file }: { api: Pick<OverlayApi, "jobsDiff">; jobId: string; file: string }) {
  const [state, setState] = useState<{ rows: DiffLine[] } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    if (!api.jobsDiff) { setState({ error: "Diffs need a newer app build." }); return; }
    api.jobsDiff(jobId, file).then((r) => {
      if (!live) return;
      if (!r || "error" in r) setState({ error: r?.error || "Could not read the diff." });
      else setState({ rows: parseDiff(r.diff) });
    }).catch(() => { if (live) setState({ error: "Could not read the diff." }); });
    return () => { live = false; };
  }, [api, jobId, file]);
  if (!state) return <p className="dash-muted diff-status" role="status">Loading diff…</p>;
  if ("error" in state) return <p className="task-error diff-status" role="alert">{state.error}</p>;
  if (!state.rows.length) return <p className="dash-muted diff-status">No difference from the last commit: the change may already be committed.</p>;
  const added = state.rows.filter((r) => r.kind === "add").length;
  const removed = state.rows.filter((r) => r.kind === "del").length;
  return (
    <div className="diff-view" aria-label={`Diff of ${file}`}>
      <div className="diff-head"><span className="truncate" title={file}>{file}</span><b className="diff-add-n">+{added}</b><b className="diff-del-n">−{removed}</b></div>
      <div className="diff-body" role="table">
        {state.rows.map((r, i) => (
          <div key={i} role="row" className={`diff-row is-${r.kind}`}>
            <span className="diff-n" aria-hidden="true">{r.old ?? ""}</span>
            <span className="diff-n" aria-hidden="true">{r.new ?? ""}</span>
            <span className="diff-sign" aria-hidden="true">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : r.kind === "hunk" ? "@@" : ""}</span>
            <code role="cell" aria-label={r.kind === "add" ? "added" : r.kind === "del" ? "removed" : undefined}>{r.kind === "hunk" || r.kind === "note" ? r.text : r.text ? highlightLine(r.text) : " "}</code>
          </div>
        ))}
      </div>
    </div>
  );
}

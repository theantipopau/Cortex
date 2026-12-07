import { ago, Frame, projectName, SOURCE_LABEL } from "../shared";
import type { Row, Snapshot } from "../types";

export function Ticker({ rows, snaps, now }: { rows: Row[]; snaps: (Snapshot | undefined)[]; now: number }) {
  const list = rows.filter((r) => r.lastActivity > 0).sort((a, b) => b.lastActivity - a.lastActivity).slice(0, 12);
  return (
    <Frame name="Ticker" snaps={snaps} className="ov-bottom">
      {list.length === 0 ? <p className="ov-none">No recent sessions</p> : (
        <ol className="ov-ticker">
          {list.map((r) => (
            <li key={r.id}>
              <span className="ov-num ov-sub">{ago(now - r.lastActivity)}</span>
              <span className="ov-badge">{SOURCE_LABEL[r.source]}</span>
              <span className="truncate" title={`${r.project} · ${r.label}`}>{projectName(r.project)} · {r.label}</span>
            </li>
          ))}
        </ol>
      )}
    </Frame>
  );
}

import type { ReactNode } from "react";

/** Mission-control grid: top bar, left | centre | right, bottom strip. */
export function Layout({ top, left, centre, right, bottom, wall = false, brainOnly = false, titlebar }: { wall?: boolean; brainOnly?: boolean; titlebar?: ReactNode; top: ReactNode; left: ReactNode; centre: ReactNode; right: ReactNode; bottom: ReactNode }) {
  return (
    <div className={`ws${wall ? " is-wall" : ""}${brainOnly ? " is-brain" : ""}`}>
      {titlebar}
      <div className="ws-top">{top}</div>
      <div className="ws-left">{left}</div>
      <main className="ws-centre">{centre}</main>
      {right}
      <div className="ws-bottom">{bottom}</div>
    </div>
  );
}

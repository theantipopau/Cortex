import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Play, SplitSquareHorizontal, X } from "lucide-react";
import type { EvidenceItem, EvidenceRun, OverlayApi } from "../api";

/** Full-size evidence (images, GIFs, videos) loads through the app's project-only protocol. */
export const evidenceUrl = (rel: string) => `cortex-evidence://file/${rel.split("/").map(encodeURIComponent).join("/")}`;

const shortName = (rel: string) => rel.split("/").pop() ?? rel;
const when = (at: number) => new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A before/after pair in a run, by file name (before.png / after.png, *_before_* / *_after_*). */
export function comparePair(items: EvidenceItem[]): [EvidenceItem, EvidenceItem] | null {
  const pick = (re: RegExp) => items.find((i) => i.kind === "image" && re.test(shortName(i.rel)));
  const before = pick(/(^|[_\-. ])before([_\-. ]|$)/i);
  const after = pick(/(^|[_\-. ])after([_\-. ]|$)/i);
  return before && after ? [before, after] : null;
}

function Tile({ item, onOpen }: { item: EvidenceItem; onOpen: () => void }) {
  return (
    <button type="button" className={`dash-evidence is-${item.kind}`} title={`${item.rel}\nClick to view`} onClick={onOpen}>
      {item.kind === "video"
        ? <span className="dash-evidence-video"><video src={evidenceUrl(item.rel)} muted preload="metadata" /><Play size={22} aria-hidden="true" /></span>
        : <img src={item.kind === "gif" ? evidenceUrl(item.rel) : item.thumb ?? evidenceUrl(item.rel)} alt={shortName(item.rel)} loading="lazy" />}
      <span className="dash-evidence-cap">{shortName(item.rel)}<small>{when(item.at)}</small></span>
    </button>
  );
}

/** In-app viewer: arrows step through the run, Esc closes, a second button opens the system viewer. */
function Viewer({ api, items, index, compare, onClose, onIndex }: {
  api: Pick<OverlayApi, "evidenceOpen">; items: EvidenceItem[]; index: number; compare: [EvidenceItem, EvidenceItem] | null;
  onClose: () => void; onIndex: (i: number) => void;
}) {
  const [split, setSplit] = useState(50);
  const item = items[index];
  const step = useCallback((d: number) => onIndex((index + d + items.length) % items.length), [index, items.length, onIndex]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
      else if (!compare && e.key === "ArrowRight") step(1);
      else if (!compare && e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [compare, onClose, step]);
  if (!item && !compare) return null;
  return (
    <div className="dash-viewer" role="dialog" aria-modal="true" aria-label="Evidence viewer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dash-viewer-bar">
        <span>{compare ? `Before / after: ${shortName(compare[0].rel)} · ${shortName(compare[1].rel)}` : `${index + 1} / ${items.length} · ${item!.rel}`}</span>
        {!compare && <button type="button" onClick={() => void api.evidenceOpen?.(item!.rel)} title="Open in the Windows viewer"><ExternalLink size={15} /> Open in viewer</button>}
        <button type="button" onClick={onClose} aria-label="Close viewer"><X size={16} /></button>
      </div>
      <div className="dash-viewer-stage">
        {compare ? (
          <div className="dash-compare" style={{ ["--split" as string]: `${split}%` }}>
            <img src={evidenceUrl(compare[1].rel)} alt="After" />
            <img src={evidenceUrl(compare[0].rel)} alt="Before" className="dash-compare-before" />
            <span className="dash-compare-line" aria-hidden="true" />
            <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Before and after split" />
            <span className="dash-compare-tag is-before">Before</span><span className="dash-compare-tag is-after">After</span>
          </div>
        ) : item!.kind === "video"
          ? <video key={item!.rel} src={evidenceUrl(item!.rel)} controls autoPlay />
          : <img key={item!.rel} src={evidenceUrl(item!.rel)} alt={shortName(item!.rel)} />}
        {!compare && items.length > 1 && <>
          <button type="button" className="dash-viewer-nav is-prev" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={28} /></button>
          <button type="button" className="dash-viewer-nav is-next" onClick={() => step(1)} aria-label="Next"><ChevronRight size={28} /></button>
        </>}
      </div>
    </div>
  );
}

/** Evidence grouped by run folder: what the run showed (its report or the job that wrote it), then its media. */
export function EvidenceRuns({ api, runs, onOpenJob }: { api: Pick<OverlayApi, "evidenceOpen">; runs: EvidenceRun[]; onOpenJob: (id: string) => void }) {
  const [open, setOpen] = useState<{ run: number; index: number; compare: boolean } | null>(null);
  if (!runs.length) return null;
  const run = open ? runs[open.run] : null;
  return (
    <div className="dash-summary-sec is-evidence">
      <h3>Latest evidence by run</h3>
      <div className="dash-runs">
        {runs.map((r, ri) => {
          const pair = comparePair(r.items);
          const caption = r.caption ?? r.jobSummary ?? null;
          return (
            <section key={r.dir} className="dash-run" aria-label={r.dir}>
              <header>
                <strong title={r.dir}>{r.dir.split("/").slice(-2).join(" / ")}</strong>
                <span>{when(r.at)} · {r.count} file{r.count === 1 ? "" : "s"}{r.status ? ` · ${r.status}` : ""}</span>
                {pair && <button type="button" onClick={() => setOpen({ run: ri, index: 0, compare: true })}><SplitSquareHorizontal size={14} /> Compare</button>}
                {r.jobId && <button type="button" onClick={() => onOpenJob(r.jobId!)}>Open job</button>}
              </header>
              {caption && <p>{caption}</p>}
              <div className="dash-evidence-grid">
                {r.items.map((it, ii) => <Tile key={it.rel} item={it} onOpen={() => setOpen({ run: ri, index: ii, compare: false })} />)}
              </div>
            </section>
          );
        })}
      </div>
      {open && run && <Viewer api={api} items={run.items} index={open.index} compare={open.compare ? comparePair(run.items) : null}
        onClose={() => setOpen(null)} onIndex={(i) => setOpen({ ...open, index: i })} />}
    </div>
  );
}

import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

/** The text with every case-insensitive match of q wrapped in <mark> (3.1.6 chat v2: find in chat). */
export function markText(text: string, q: string | undefined): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase(); const needle = q.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0; let at = lower.indexOf(needle);
  while (at >= 0) {
    if (at > from) out.push(text.slice(from, at));
    out.push(<mark key={at} className="chat-find-hit">{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  if (!out.length) return text;
  if (from < text.length) out.push(text.slice(from));
  return <Fragment>{out}</Fragment>;
}

/** Find bar: Enter next, Shift+Enter previous, Esc closes. */
export function FindBar({ query, count, index, onQuery, onStep, onClose }: {
  query: string; count: number; index: number; onQuery: (q: string) => void; onStep: (by: 1 | -1) => void; onClose: () => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); box.current?.select(); }, []);
  return (
    <div className="chat-find" role="search" aria-label="Find in chat">
      <input ref={box} value={query} aria-label="Find in chat" placeholder="Find in chat" spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onStep(e.shiftKey ? -1 : 1); }
          else if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }} />
      <span className="chat-find-count" aria-live="polite">{query ? (count ? `${index + 1} of ${count}` : "No matches") : ""}</span>
      <button type="button" aria-label="Previous match" disabled={!count} onClick={() => onStep(-1)}><ChevronUp size={13} /></button>
      <button type="button" aria-label="Next match" disabled={!count} onClick={() => onStep(1)}><ChevronDown size={13} /></button>
      <button type="button" aria-label="Close find" onClick={onClose}><X size={13} /></button>
    </div>
  );
}

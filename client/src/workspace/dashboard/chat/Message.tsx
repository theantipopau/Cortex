import { useState, type ReactNode } from "react";
import { Copy, FileText, Quote, Scissors } from "lucide-react";

/** 24-hour HH:MM, as the spec writes times ("Context compacted at 14:07"). */
export const hhmm = (at: number | null | undefined) => (at ? new Date(at).toTimeString().slice(0, 5) : "");

/** "> " before every line, then a blank line, ready to answer under. */
export const quoteText = (text: string) => `${text.replace(/\r/g, "").split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;

/** Claude Code's compaction, shown as one divider instead of a long message (3.1.6 chat v2). */
export function CompactDivider({ at, summary }: { at: number | null; summary?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`chat-compact${open ? " is-open" : ""}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} disabled={!summary}>
        <Scissors size={11} />Context compacted{at ? ` at ${hhmm(at)}` : ""}{summary ? ` · ${open ? "hide" : "show"} summary` : ""}
      </button>
      {open && summary ? <div className="chat-compact-summary">{summary}</div> : null}
    </div>
  );
}

/** A user or Cortex message with hover actions: Copy, Quote, Open in summary. */
export function Message({ className, text, children, onCopy, onQuote, onOpenSummary }: {
  className: string; text: string; children: ReactNode;
  onCopy?: (text: string) => unknown; onQuote?: (text: string) => void; onOpenSummary?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={`chat-msg ${className}`}>
      {children}
      <span className="chat-actions">
        {onCopy && <button type="button" aria-label="Copy message" title={copied ? "Copied" : "Copy"} onClick={() => { void onCopy(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}><Copy size={12} /></button>}
        {onQuote && <button type="button" aria-label="Quote" title="Quote in your reply" onClick={() => onQuote(text)}><Quote size={12} /></button>}
        {onOpenSummary && <button type="button" aria-label="Open in summary" title="Open the Summary tab" onClick={onOpenSummary}><FileText size={12} /></button>}
      </span>
    </div>
  );
}

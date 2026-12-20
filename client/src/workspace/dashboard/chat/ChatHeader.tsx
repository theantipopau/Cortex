import { useEffect, useRef, useState } from "react";
import { ChevronDown, History, Search } from "lucide-react";
import type { ChatSession } from "../../api";

const k = (n: number) => `${Math.round(n / 1000)}k`;
const when = (at: number | null) => (at ? new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** Chat header (3.1.6 chat v2): how full Cortex's context is, and its sessions (earlier ones read-only). */
export function ChatHeader({ tokens, compactAt, sessions, viewing, onPick, onFresh, onBackToLive, onOpenMenu, onFind }: {
  tokens: number | null | undefined; compactAt: number | undefined; sessions: ChatSession[]; viewing: ChatSession | null;
  onPick: (file: string) => void; onFresh: () => unknown; onBackToLive: () => void; onOpenMenu?: () => void; onFind?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 3.2.1: the menu closes on Escape anywhere or a click outside it, like any other menu.
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setConfirm(false); } };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setConfirm(false); } };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  const limit = compactAt || 150000; // Dashboard's /compact hint uses the same default
  const pct = tokens ? Math.min(100, Math.round((tokens / limit) * 100)) : 0;
  const close = () => { setOpen(false); setConfirm(false); };
  return (
    <div className="chat-head" ref={box}>
      <div className="chat-head-bar">
        {tokens ? (
          <span className={`chat-meter${pct >= 90 ? " is-high" : ""}`} title="Cortex compacts its context when it reaches this point">
            <span className="chat-meter-track" role="progressbar" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>
            <span>{k(tokens)} of {k(limit)}</span>
          </span>
        ) : <span className="chat-meter is-empty">Context not measured yet</span>}
        <span className="chat-head-actions">
        {onFind && <button type="button" className="chat-sessions-btn" aria-label="Find in chat" title="Find in chat (Ctrl+F)" onClick={onFind}><Search size={13} /></button>}
        <button type="button" className="chat-sessions-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => { if (!open) onOpenMenu?.(); setOpen((v) => !v); setConfirm(false); }}>
          <History size={13} /> Sessions <ChevronDown size={12} />
        </button>
        </span>
      </div>
      {open && (
        <div className="chat-sessions" role="menu" aria-label="Cortex sessions">
          <button type="button" role="menuitem" className={viewing ? undefined : "is-current"} onClick={() => { onBackToLive(); close(); }}>This session</button>
          {confirm ? (
            <div className="chat-sessions-confirm">
              <span>Start a fresh Cortex session? This conversation's context is dropped; plan.md and CORTEX.md carry over.</span>
              <button type="button" onClick={() => { void onFresh(); close(); }}>Start fresh</button>
              <button type="button" onClick={() => setConfirm(false)}>Cancel</button>
            </div>
          ) : <button type="button" role="menuitem" onClick={() => setConfirm(true)}>Start a fresh session</button>}
          {sessions.length > 0 && <span className="chat-sessions-label">Earlier sessions</span>}
          {sessions.map((s) => (
            <button key={s.file} type="button" role="menuitem" className={viewing?.file === s.file ? "is-current" : undefined} onClick={() => { onPick(s.file); close(); }}>
              <span>{s.firstLine || s.file}</span><small>{when(s.startedAt ?? s.lastAt)}</small>
            </button>
          ))}
        </div>
      )}
      {viewing && (
        <div className="chat-viewing" role="status">
          <span>Earlier session, read-only · {viewing.firstLine || viewing.file} · {when(viewing.startedAt ?? viewing.lastAt)}</span>
          <button type="button" onClick={onBackToLive}>Back to live</button>
        </div>
      )}
    </div>
  );
}

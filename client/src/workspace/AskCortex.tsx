import { useEffect, useRef, useState } from "react";
import type { AskTurn } from "./useVoice";

/**
 * Title-bar side chat: type (or Ctrl+Shift+Space to speak) a question and Cortex answers out loud
 * from live status. Read-only, and the Cortex CLI and running jobs never see it.
 */
export function AskCortex({ chat, asking, listening, onAsk, onMic }: { chat: AskTurn[]; asking: boolean; listening: boolean; onAsk: (text: string) => void; onMic: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const log = useRef<HTMLOListElement>(null);
  useEffect(() => { if (listening) setOpen(true); }, [listening]);
  useEffect(() => { const el = log.current; if (el) el.scrollTop = el.scrollHeight; }, [chat, open]);
  const send = () => { const q = text.trim(); if (!q || asking) return; onAsk(q); setText(""); };
  return (
    <span className="ws-tb-ask">
      <button type="button" className={`ws-tb-ask-btn${asking ? " is-busy" : ""}`} aria-expanded={open} title="Ask Cortex how things are going (Ctrl+Shift+Space to ask by voice)" onClick={() => setOpen((v) => !v)}>Ask Cortex</button>
      {open && (
        <div className="ws-tb-ask-pop" role="dialog" aria-label="Ask Cortex" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          <strong>Ask Cortex</strong>
          <p className="ws-ask-note">A side chat. Cortex answers out loud from live status. The CLI and running jobs are not interrupted.</p>
          {chat.length > 0 && (
            <ol className="ws-ask-log" ref={log} aria-live="polite">
              {chat.map((t) => (
                <li key={t.id}>
                  <p className="ws-ask-q">{t.q}</p>
                  {t.a ? <p className="ws-ask-a">{t.a}</p> : t.error ? <p className="ws-ask-err">{t.error}</p> : <p className="ws-ask-a is-wait">Thinking…</p>}
                </li>
              ))}
            </ol>
          )}
          <form className="ws-ask-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input autoFocus value={text} maxLength={1000} placeholder="How are we looking?" aria-label="Question for Cortex" onChange={(e) => setText(e.target.value)} />
            <button type="button" className={`ws-ask-mic${listening ? " is-on" : ""}`} aria-label="Ask by voice" aria-pressed={listening} title={listening ? "Listening: press again (or Ctrl+Shift+Space) to send" : "Ask by voice (Ctrl+Shift+Space)"} onClick={onMic}>
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 1.5a1.5 1.5 0 011.5 1.5v3a1.5 1.5 0 01-3 0V3A1.5 1.5 0 016 1.5zM3 6a3 3 0 006 0M6 9v2" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
            </button>
            <button type="submit" className="settings-btn primary" disabled={asking || !text.trim()}>Ask</button>
          </form>
        </div>
      )}
    </span>
  );
}

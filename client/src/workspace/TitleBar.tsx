import { useEffect, useState, type ReactNode } from "react";
import type { OverlayApi, UpdateState } from "./api";
import { CortexMark } from "./CortexMark";

const Ico = ({ d }: { d: string }) => <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>;

/** Frameless-window title bar: drag area plus wall display, minimise, maximise/restore and close (close hides to tray). */
export function TitleBar({ api, project, wall, onWall, onSettings, voice = "idle", onVoice, ask }: { api: OverlayApi; project?: string; wall: boolean; onWall: () => void; onSettings?: () => void; voice?: string; onVoice?: () => void; ask?: ReactNode }) {
  const [max, setMax] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const [upd, setUpd] = useState<UpdateState | null>(null);
  const [updOpen, setUpdOpen] = useState(false);
  const [updMsg, setUpdMsg] = useState("");
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.updateStatus?.()).then((r) => { if (live && r && "available" in r) setUpd(r); }).catch(() => {});
    const off = api.on("update:state", (s) => setUpd(s));
    return () => { live = false; off(); };
  }, [api]);
  const install = async () => {
    const idle = !!upd?.idleSession;
    setUpdMsg(idle ? "Closing the idle session and installing…" : "Closing to install…");
    const r = await api.updateInstall?.(idle ? { closeIdle: true } : undefined);
    if (!r) return;
    if ("ok" in r && r.ok) return;
    setUpdMsg(r.error || "Update refused");
  };
  useEffect(() => {
    let live = true;
    void Promise.resolve(api.winIsMaximized?.()).then((m) => { if (live && typeof m === "boolean") setMax(m); }).catch(() => {});
    const off = api.on("win:state", (s) => setMax(!!s.maximized));
    return () => { live = false; off(); };
  }, [api]);
  return (
    <header className="ws-titlebar">
      <CortexMark className="ws-tb-logo" size={18} label="" />
      <span className="ws-tb-name">Cortex</span>
      {project && <span className="ws-tb-proj" title={project}>{project}</span>}
      {upd?.available && upd.latest && (
        <span className="ws-tb-update">
          <button type="button" className="ws-tb-update-btn" aria-expanded={updOpen} onClick={() => setUpdOpen((v) => !v)}>
            Cortex {upd.latest.version} available
          </button>
          {updOpen && (
            <div className="ws-tb-update-pop" role="dialog" aria-label="Cortex update">
              <strong>Cortex {upd.latest.version}</strong>
              {upd.latest.date && <span className="ws-tb-update-date">{upd.latest.date}</span>}
              {upd.latest.notes && <p>{upd.latest.notes}</p>}
              {upd.idleSession && <p className="ws-tb-update-note">The Cortex session is idle. It will be closed, and your project reopens after the update.</p>}
              <button type="button" className="settings-btn primary" onClick={() => void install()}>{upd.idleSession ? "Close idle session and update" : "Restart to update"}</button>
              {updMsg && <span className="ws-tb-update-msg" role="status">{updMsg}</span>}
            </div>
          )}
        </span>
      )}
      {ask}
      <span className="ws-tb-clock" title={clock.toLocaleString()}>
        <span>{clock.toLocaleDateString([], { weekday: "short", day: "2-digit", month: "short" })}</span>
        <span>{clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </span>
      <span className="ws-tb-btns">
        {onVoice && <button type="button" aria-label="Talk to Cortex" aria-pressed={voice === "listening"} className={`ws-tb-voice is-${voice}`} title={voice === "listening" ? "Listening: press again (or Ctrl+Space) to send" : voice === "transcribing" ? "Turning speech into text" : "Talk to Cortex (Ctrl+Space). Esc stops it speaking"} onClick={onVoice}><Ico d="M6 1.5a1.5 1.5 0 011.5 1.5v3a1.5 1.5 0 01-3 0V3A1.5 1.5 0 016 1.5zM3 6a3 3 0 006 0M6 9v2" /></button>}
        <button type="button" aria-label="Wall display" aria-pressed={wall} title="Open or focus the separate read-only wall display (Ctrl+Shift+W)" onClick={onWall}><Ico d="M1 2h10v6H1zM4 11h4M6 8v3" /></button>
        {onSettings && <button type="button" aria-label="Settings" title="Settings" onClick={onSettings}><Ico d="M6 4a2 2 0 100 4 2 2 0 000-4zM6 1v1.5M6 9.5V11M1 6h1.5M9.5 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1" /></button>}
        <button type="button" aria-label="Minimise" onClick={() => void api.winMinimize()}><Ico d="M2 9h8" /></button>
        <button type="button" aria-label={max ? "Restore" : "Maximise"} onClick={() => void api.winToggleMaximize().then((m) => { if (typeof m === "boolean") setMax(m); })}>
          <Ico d={max ? "M3 4h6v5H3zM5 4V2h5v5H9" : "M2 2h8v8H2z"} /></button>
        <button type="button" className="is-close" aria-label="Close" onClick={() => void api.winClose()}><Ico d="M2 2l8 8M10 2l-8 8" /></button>
      </span>
    </header>
  );
}

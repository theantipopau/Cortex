import { useCallback, useEffect, useState } from "react";
import type { OverlayApi, SetupState, WorkerInfo } from "./api";
import { fixCommand } from "./setupCheck";
import "./settings.css";

/** Shown once on a fresh profile: name and default project folder. */
export function FirstRun({ api, state, onDone }: { api: OverlayApi; state: SetupState; onDone: () => void }) {
  const [name, setName] = useState(state.userName === "the user" ? "" : state.userName);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Which AI tools this machine can use: a new user sees what to install or sign in to. Recheck waits for the
  // probe; the plain list calls every tool ready until that has finished.
  const [tools, setTools] = useState<WorkerInfo[] | null>(null);
  const check = useCallback(() => { void (api.workersRecheck ?? api.workersList)?.().then((w) => setTools(Array.isArray(w) ? w.filter((x) => x.id !== "cortex") : [])).catch(() => setTools([])); }, [api]);
  useEffect(check, [check]);
  const claude = tools?.find((w) => w.id === "claude-sonnet");
  const claudeCmd = claude ? fixCommand(claude) : null;
  const [copied, setCopied] = useState("");
  const copy = (cmd: string) => void (api.clipboardWrite ? api.clipboardWrite(cmd) : navigator.clipboard.writeText(cmd).then(() => true)).then((ok) => { if (ok) setCopied(cmd); }).catch(() => {});

  const browse = async () => {
    const p = await api.projectAdd();
    if (p && "path" in p) setFolder(p.path);
  };
  const save = async () => {
    setBusy(true);
    setError("");
    const r = await api.setupComplete?.({
      userName: name.trim() || "the user",
      ...(folder ? { projectPath: folder } : {}),
    });
    setBusy(false);
    if (!r || !("needed" in r)) { setError(r?.error || "Setup failed"); return; }
    onDone();
  };

  return (
    <div className="settings-modal firstrun-backdrop" role="dialog" aria-modal="true" aria-labelledby="firstrun-title">
      <form className="firstrun" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2 id="firstrun-title">Welcome to Cortex</h2>
        <p className="firstrun-sub">Two quick choices and a check of your AI tools. Everything can change later in Settings.</p>
        <label className="settings-field"><span>Your name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="the user" maxLength={50} autoFocus />
        </label>
        <label className="settings-field"><span>Default project folder</span>
          <span className="firstrun-folder">
            <input value={folder} readOnly placeholder="No folder chosen" />
            <button type="button" className="settings-btn secondary" onClick={() => void browse()}>Browse</button>
          </span>
        </label>
        <div className="settings-field"><span>Your AI tools</span>
          {tools === null ? <p className="firstrun-sub">Checking…</p> : (
            <ul className="firstrun-tools" aria-label="AI tools found">
              {tools.map((w) => <li key={w.id} data-ok={w.available && !w.authFailed ? "1" : "0"}><b>{w.label}</b> {w.available && !w.authFailed ? `ready${w.account ? `: ${w.account}` : ""}` : (w.reason || "not found")}</li>)}
            </ul>
          )}
          {claudeCmd && (
            <div className="firstrun-claude">
              <p className="firstrun-sub"><b>{claude?.authFailed ? "Use your Claude plan." : "Install Claude Code."}</b> Run <code>{claudeCmd}</code> in a terminal{claude?.authFailed ? " and sign in on the page it opens" : ", then check again"}. Cortex uses Claude Code's own sign-in and never sees your password.</p>
              <button type="button" className="settings-btn secondary" onClick={() => copy(claudeCmd)}>{copied === claudeCmd ? "Copied" : "Copy command"}</button>
            </div>
          )}
          {tools !== null && <button type="button" className="settings-btn secondary firstrun-check" onClick={() => { setTools(null); check(); }}>Check again</button>}
          <p className="firstrun-sub">Cortex itself runs on Claude Code, Codex, Copilot or Freebuff. The other tools are optional helpers; add their keys later in Settings, Providers.</p>
        </div>
        {error && <p className="settings-status settings-status-error" role="alert">{error}</p>}
        <div className="settings-actions">
          <button type="submit" className="settings-btn primary" disabled={busy}>{busy ? "Saving…" : "Start"}</button>
        </div>
      </form>
    </div>
  );
}

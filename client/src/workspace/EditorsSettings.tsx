import { useEffect, useState } from "react";
import type { EditorConfig, EditorStatus, OverlayApi } from "./api";

const LIGHT: Record<EditorStatus["state"], string> = { closed: "Closed", opening: "Opening", starting: "Starting", ready: "Ready", closing: "Closing" };

/** Settings, Editors: let Cortex open and close Unreal Editor and Blender for editor jobs. */
export function EditorsSettings({ api }: { api: OverlayApi }) {
  const [cfg, setCfg] = useState<EditorConfig | null>(null);
  const [paths, setPaths] = useState({ unrealPath: "", blenderPath: "" });
  const [status, setStatus] = useState<{ unreal: EditorStatus; blender: EditorStatus } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api.editorConfigGet?.().then((c) => { if (live && c && !("error" in c)) { setCfg(c); setPaths({ unrealPath: c.unrealPath, blenderPath: c.blenderPath }); } });
    const read = () => void api.editorStatus?.().then((s) => { if (live && s) setStatus(s); });
    read();
    const t = setInterval(read, 10_000);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  if (!api.editorConfigGet) return null;
  const save = async (patch: Partial<EditorConfig>) => {
    setErr(null);
    const r = await api.editorConfigSet?.(patch);
    if (!r) return;
    if ("error" in r) setErr(r.error); else { setCfg(r); setPaths({ unrealPath: r.unrealPath, blenderPath: r.blenderPath }); }
  };
  const dirty = !!cfg && (paths.unrealPath !== cfg.unrealPath || paths.blenderPath !== cfg.blenderPath);

  return (
    <div className="settings-card">
      <div className="settings-card-head">
        <h4>Unreal Editor and Blender</h4>
        <p>When on, Cortex opens a closed editor before an editor job and closes it after the last one. It never closes an editor you opened, and never forces one closed: a save prompt comes to Your input.</p>
      </div>
      {status && (
        <div className="settings-editor-status" aria-label="Editor status">
          {(["unreal", "blender"] as const).map((k) => (
            <span key={k} className={`settings-editor-light is-${status[k].state}`}>
              <i aria-hidden="true" />{k === "unreal" ? "Unreal" : "Blender"}: {LIGHT[status[k].state]}{status[k].openedByCortex ? " (opened by Cortex)" : ""}{k === "unreal" && status[k].running && status[k].mcp === false ? " · MCP not answering" : ""}
            </span>
          ))}
        </div>
      )}
      <label className="settings-check"><input type="checkbox" checked={!!cfg?.editorAuto} disabled={!cfg} onChange={(e) => void save({ editorAuto: e.target.checked })} /><span>Let Cortex open and close Unreal Editor and Blender for editor jobs</span></label>
      <label className="settings-check"><input type="checkbox" checked={cfg?.closeWhenIdle !== false} disabled={!cfg || !cfg.editorAuto} onChange={(e) => void save({ closeWhenIdle: e.target.checked })} /><span>Close an editor Cortex opened 2 minutes after its last job</span></label>
      <label className="settings-field"><span>Unreal Editor path</span><input value={paths.unrealPath} onChange={(e) => setPaths((p) => ({ ...p, unrealPath: e.target.value }))} placeholder="Found from the .uproject engine version" spellCheck={false} /></label>
      <label className="settings-field"><span>Blender path</span><input value={paths.blenderPath} onChange={(e) => setPaths((p) => ({ ...p, blenderPath: e.target.value }))} placeholder="Newest under Program Files\Blender Foundation" spellCheck={false} /></label>
      <div className="settings-actions"><button type="button" className="settings-btn primary" disabled={!dirty} onClick={() => void save(paths)}>Save paths</button></div>
      {err && <p className="settings-note" role="alert">{err}</p>}
    </div>
  );
}

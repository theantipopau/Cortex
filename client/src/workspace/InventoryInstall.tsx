import { useCallback, useEffect, useMemo, useState } from "react";
import type { ErrorResult, InstalledInventory, OverlayApi } from "./api";

export type InstallApi = Partial<Pick<OverlayApi,
  "inventoryPickSkill" | "inventoryAddSkillUrl" | "inventoryRemoveSkill" | "inventoryAddMcp" | "inventoryRemoveMcp" | "inventorySetMcpKey" | "inventoryInstalled">>;

export interface Install {
  installed: InstalledInventory | null;
  msg: { ok: boolean; text: string } | null;
  /** Runs one install call, shows its result and reloads the installed list. */
  act: (p: Promise<unknown> | undefined, okText: string | ((r: Record<string, unknown>) => string)) => Promise<boolean>;
}

const isErr = (r: unknown): r is ErrorResult => !!r && typeof r === "object" && typeof (r as ErrorResult).error === "string";

/** `project`: the open project's name; a switch reloads the list (key state is per project). */
export function useInstall(api?: InstallApi, project?: string | null): Install {
  const [installed, setInstalled] = useState<InstalledInventory | null>(null);
  const [msg, setMsg] = useState<Install["msg"]>(null);
  const reload = useCallback(async () => {
    if (!api?.inventoryInstalled) return;
    try { const r = await api.inventoryInstalled(); if (r && !isErr(r)) setInstalled(r); } catch { /* keep the last list */ }
  }, [api]);
  useEffect(() => { void reload(); }, [reload, project]);
  const act: Install["act"] = async (p, okText) => {
    if (!p) return false;
    try {
      const r = await p;
      if (r === null) return false; // dialog cancelled
      if (isErr(r)) { setMsg({ ok: false, text: r.error }); return false; }
      setMsg({ ok: true, text: typeof okText === "function" ? okText(r as Record<string, unknown>) : okText });
      void reload();
      return true;
    } catch { setMsg({ ok: false, text: "Something went wrong" }); return false; }
  };
  return { installed, msg, act };
}

export function AddSkill({ api, inst }: { api: InstallApi; inst: Install }) {
  const [open, setOpen] = useState(false);
  const [git, setGit] = useState(false);
  const [url, setUrl] = useState("");
  const added = (r: Record<string, unknown>) => `Added "${String(r.name)}"`;
  const pick = (kind: "folder" | "zip") => { setOpen(false); void inst.act(api.inventoryPickSkill?.(kind), added); };
  return (
    <div className="ws-inv-add">
      <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setGit(false); }}>+ Add skill</button>
      {open && (
        <div className="ws-inv-menu">
          <button type="button" onClick={() => pick("folder")}>Folder…</button>
          <button type="button" onClick={() => pick("zip")}>.zip…</button>
          <button type="button" onClick={() => setGit(true)}>Git URL</button>
        </div>
      )}
      {open && git && (
        <form className="ws-inv-form" onSubmit={(e) => { e.preventDefault(); void inst.act(api.inventoryAddSkillUrl?.(url.trim()), added).then((ok) => { if (ok) { setOpen(false); setUrl(""); } }); }}>
          <input type="url" aria-label="Git URL" placeholder="https://github.com/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" disabled={!/^https:\/\//i.test(url.trim())}>Add</button>
        </form>
      )}
    </div>
  );
}

// Same idea as the main process's check; only decides which boxes start ticked.
const SECRET_HINT = /key|token|secret|pass|auth|pat|credential/i;
interface Entry { kind: "env" | "header"; name: string; secretDefault: boolean }

/** The one server in a pasted snippet: its entries, and whether it still needs a name. */
function parse(text: string): { entries: Entry[]; needsName: boolean } | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  const obj = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);
  const isDef = (o: unknown): o is Record<string, unknown> => obj(o) && (typeof o.command === "string" || typeof o.url === "string");
  let def: Record<string, unknown> | null = null;
  let needsName = false;
  const one = (o: unknown) => { if (!obj(o)) return null; const v = Object.values(o); return v.length === 1 && isDef(v[0]) ? v[0] : null; };
  if (obj(j) && j.mcpServers) def = one(j.mcpServers);
  else if (isDef(j)) { def = j; needsName = true; } else def = one(j);
  if (!def) return null;
  const entries: Entry[] = [];
  if (obj(def.env)) for (const k of Object.keys(def.env)) entries.push({ kind: "env", name: k, secretDefault: SECRET_HINT.test(k) });
  if (obj(def.headers)) for (const k of Object.keys(def.headers)) entries.push({ kind: "header", name: k, secretDefault: /^authorization$/i.test(k) || SECRET_HINT.test(k) });
  return { entries, needsName };
}

export function AddMcp({ api, inst }: { api: InstallApi; inst: Install }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const parsed = useMemo(() => parse(text), [text]);
  const noProject = inst.installed?.project === false;
  const ticked = (e: Entry) => ticks[e.name] ?? e.secretDefault;
  const reset = () => { setOpen(false); setText(""); setName(""); setTicks({}); setValues({}); };
  const submit = () => {
    const entries = parsed?.entries ?? [];
    const secrets = entries.filter(ticked).map((e) => e.name);
    // a ticked env entry's typed value is keyed by its env name; headers are named by the main process
    const keys: Record<string, string> = {};
    for (const e of entries) { const v = values[e.name]; if (ticked(e) && e.kind === "env" && v) keys[e.name] = v; }
    void inst.act(api.inventoryAddMcp?.({ snippet: text, name: parsed?.needsName ? name.trim() || undefined : undefined, secrets, keys }),
      (r) => `Added "${String(r.name)}"`).then((ok) => { if (ok) reset(); });
  };
  return (
    <div className="ws-inv-add">
      <button type="button" disabled={noProject} aria-expanded={open} onClick={() => setOpen(!open)}>+ Add MCP server</button>
      {noProject && <span className="ov-sub"> Open a project first</span>}
      {open && !noProject && (
        <form className="ws-inv-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <label className="ov-sub" htmlFor="ws-mcp-json">Paste the server JSON from its README</label>
          <textarea id="ws-mcp-json" aria-label="Server JSON" rows={5} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          {text.trim() && !parsed && <p className="ov-none">Paste one MCP server's JSON</p>}
          {parsed?.needsName && <input aria-label="Server name" placeholder="Name, e.g. github" value={name} onChange={(e) => setName(e.target.value)} />}
          {parsed && parsed.entries.length > 0 && (
            <fieldset className="ws-inv-secrets">
              <legend className="ov-sub">Tick the secrets (stored encrypted, never in .mcp.json)</legend>
              {parsed.entries.map((e) => (
                <div key={`${e.kind}:${e.name}`} className="ws-inv-secret">
                  <label><input type="checkbox" checked={ticked(e)} onChange={(ev) => setTicks({ ...ticks, [e.name]: ev.target.checked })} /> {e.kind} {e.name}</label>
                  {ticked(e) && e.kind === "env" && (
                    <input type="password" autoComplete="off" aria-label={`${e.name} value`} placeholder="leave empty to use the pasted value"
                      value={values[e.name] ?? ""} onChange={(ev) => setValues({ ...values, [e.name]: ev.target.value })} />
                  )}
                </div>
              ))}
            </fieldset>
          )}
          <div>
            <button type="submit" disabled={!parsed || (parsed.needsName && !name.trim())}>Add</button>
            <button type="button" onClick={reset}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

export function KeyForm({ server, name, onSave }: { server: string; name: string; onSave: (value: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form className="ws-inv-form" onSubmit={(e) => { e.preventDefault(); if (v) onSave(v); }}>
      <input type="password" autoComplete="off" aria-label={`${name} value`} placeholder={`${name} for ${server}`} value={v} onChange={(e) => setV(e.target.value)} />
      <button type="submit" disabled={!v}>Save key</button>
    </form>
  );
}

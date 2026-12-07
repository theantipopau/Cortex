import { useEffect, useState } from "react";
import type { ApiWorkerCatalogEntry, ApiWorkerStatus, OverlayApi } from "./api";

// Z.AI and Alibaba keep their own cards; Groq has its own handling. Every other registry provider gets a row here.
const OWN_CARD = new Set(["zai", "alibaba"]);
const TRAINS_NOTE = "This free tier may use your prompts for training";
const isErr = (v: unknown): v is { error: string } => !!v && typeof v === "object" && "error" in v;

/**
 * One box for any free AI key: the main process recognises the provider from the key's format,
 * makes one tiny test call to that provider only, and stores and switches it on when it works.
 * The key never comes back (last 4 only).
 */
export function AddAiCard({ api }: { api: OverlayApi }) {
  const [catalog, setCatalog] = useState<ApiWorkerCatalogEntry[]>([]);
  const [status, setStatus] = useState<Record<string, ApiWorkerStatus>>({});
  const [msg, setMsg] = useState<Record<string, { text: string; bad: boolean }>>({});
  const [key, setKey] = useState("");
  const [pick, setPick] = useState<string[] | null>(null);
  const [boxMsg, setBoxMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = async (id: string) => {
    const s = await api.apiWorkerStatus?.(id);
    if (s && !isErr(s)) setStatus((prev) => ({ ...prev, [id]: s }));
  };
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const c = await api.apiWorkerCatalog?.();
        if (!live || !Array.isArray(c)) return;
        setCatalog(c);
        await Promise.all(c.map((x) => refresh(x.id)));
      } catch { /* the rows stay empty */ }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const labelOf = (id: string) => catalog.find((c) => c.id === id)?.label ?? (id === "groq" ? "Groq" : id);
  const rows = catalog.filter((c) => !OWN_CARD.has(c.id));

  const add = async (id?: string) => {
    if (busy || !key.trim()) return;
    setBusy(true); setBoxMsg("");
    try {
      const r = await api.apiWorkerAdd?.(key, id);
      if (!r) setBoxMsg("Adding keys is not available");
      else if ("added" in r) {
        setMsg((prev) => ({ ...prev, [r.added]: { text: `Works · ${r.model}`, bad: false } }));
        setBoxMsg(`${labelOf(r.added)} added and switched on`);
        setKey(""); setPick(null);
        await refresh(r.added);
      } else if ("pick" in r) setPick(r.pick);
      else {
        const failed = (r as { id?: string }).id;
        if (failed) setMsg((prev) => ({ ...prev, [failed]: { text: `Failed: ${r.error}`, bad: true } }));
        setBoxMsg(r.error); setPick(null);
      }
    } catch (e) { setBoxMsg(e instanceof Error ? e.message : "request failed"); }
    finally { setBusy(false); }
  };
  const test = async (id: string) => {
    setBusy(true);
    try {
      const r = await api.apiWorkerTest?.(id);
      if (r && "ok" in r) setMsg((prev) => ({ ...prev, [id]: r.ok ? { text: `Works · ${r.model}`, bad: false } : { text: `Failed: ${r.error}`, bad: true } }));
      else if (isErr(r)) setMsg((prev) => ({ ...prev, [id]: { text: `Failed: ${r.error}`, bad: true } }));
    } finally { setBusy(false); }
  };
  const apply = async (id: string, call: Promise<ApiWorkerStatus | { error: string } | null> | undefined) => {
    setBusy(true);
    try {
      const r = await call;
      if (isErr(r)) setMsg((prev) => ({ ...prev, [id]: { text: r.error, bad: true } }));
      else if (r) setStatus((prev) => ({ ...prev, [id]: { ...prev[id], authFailed: undefined, reason: undefined, ...r } }));
    } finally { setBusy(false); }
  };

  const line = (id: string) => {
    const s = status[id];
    if (msg[id]) return msg[id];
    if (s?.authFailed) return { text: s.reason || "auth failed: replace key", bad: true };
    if (s?.configured) return { text: `Key saved · ••••${s.last4 || "••••"}${s.source === "image key" ? " · using the Gemini image key" : s.source === "env" ? " · env" : ""}`, bad: false };
    return { text: "No key", bad: false };
  };

  return (
    <form className="settings-card" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <div className="settings-card-head"><h4>Add AI</h4><p>Paste a key from any free provider below. Cortex recognises it, makes one tiny test call, and switches it on as a read-only worker.</p></div>
      <label className="settings-field"><span>Paste an API key</span><input type="password" aria-label="Paste an API key" value={key} onChange={(e) => { setKey(e.target.value); setPick(null); }} autoComplete="off" spellCheck={false} /></label>
      <div className="settings-actions">
        <button type="submit" className="settings-btn" aria-label="Add AI" disabled={busy || !key.trim()}>{busy ? "Testing…" : "Add"}</button>
      </div>
      {pick && (
        <div className="settings-ai-pick" role="group" aria-label="Which provider is this key for?">
          <p className="settings-status">Which provider is this key for?</p>
          <div className="settings-actions">
            {pick.map((id) => <button key={id} type="button" className="settings-btn secondary" disabled={busy} onClick={() => void add(id)}>{labelOf(id)}</button>)}
          </div>
        </div>
      )}
      {boxMsg && <p className="settings-status" aria-live="polite">{boxMsg}</p>}
      {rows.map((c) => {
        const s = status[c.id];
        const l = line(c.id);
        const https = /^https:\/\//i.test(c.keyUrl);
        return (
          <div key={c.id} className="settings-ai-row" role="group" aria-label={c.label}>
            <div className="settings-card-head"><h4>{c.label}</h4><p>{c.limits}</p></div>
            <p className={`settings-status${l.bad ? " settings-status-error" : ""}`} aria-live="polite">{l.text}</p>
            {c.id === "freellmapi" && <p className="settings-note">{s?.port ? `FreeLLMAPI is running on port ${s.port}.${s.configured ? "" : " Copy its key (right-click its tray icon, Show Compact Panel, Copy Key) and paste it above."}` : "FreeLLMAPI must be running on this PC (port 31415, or 3001 for Docker)."} Cortex never installs or starts it; your provider keys stay in FreeLLMAPI.</p>}
            {c.id === "gemini" && s?.source === "image key" && <p className="settings-note">Uses your Gemini image key. Paste another Gemini key above to use a separate one.</p>}
            {c.trains && <p className="settings-note settings-note-warn">{TRAINS_NOTE}</p>}
            <div className="settings-actions">
              <label className="settings-check"><input type="checkbox" aria-label={`Enable ${c.label}`} checked={!!s?.enabled && !!s?.configured} disabled={busy || !s?.configured} onChange={(e) => void apply(c.id, api.apiWorkerSetEnabled?.(c.id, e.target.checked))} /><span>On</span></label>
              <button type="button" className="settings-btn secondary" aria-label={`Test ${c.label}`} disabled={busy || !s?.configured} onClick={() => void test(c.id)}>Test</button>
              {https && <a className="settings-btn secondary" href={c.keyUrl} target="_blank" rel="noreferrer">{c.id === "freellmapi" ? "Get FreeLLMAPI" : "Get a free key"}</a>}
              <button type="button" className="settings-btn danger" aria-label={`Clear ${c.label} key`} disabled={busy || s?.source !== "keychain"} onClick={() => { setMsg((prev) => { const { [c.id]: _gone, ...rest } = prev; return rest; }); void apply(c.id, api.apiWorkerClear?.(c.id)); }}>Clear</button>
            </div>
          </div>
        );
      })}
    </form>
  );
}

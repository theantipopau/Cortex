import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Snapshot } from "../overlay/types";
import { hasData } from "../overlay/shared";
import { backendsFor } from "./backends";
import { AddMcp, AddSkill, KeyForm, useInstall, type InstallApi, type Install } from "./InventoryInstall";

type Tool = "claude" | "freebuff" | "antigravity" | "shared";
const TOOLS: { id: Tool; label: string }[] = [
  { id: "claude", label: "Claude" }, { id: "freebuff", label: "Freebuff" }, { id: "antigravity", label: "Antigravity" },
];
/** Skills only: ~/.agents, Codex and Copilot skill folders. */
const SKILL_TOOLS = [...TOOLS, { id: "shared" as Tool, label: "Other tools" }];
interface Item { tool: Tool; name: string; description?: string; kind?: string; scope?: string; cortex?: boolean }
interface InvData { skills: Item[]; plugins: Item[]; memory: { project: string | null; files: { name: string; bytes: number }[] }; missing: string[] }

const arr = (v: unknown): Item[] => (Array.isArray(v) ? v.filter((x): x is Item => !!x && typeof x.name === "string" && typeof x.tool === "string") : []);

function read(snap?: Snapshot): InvData | null {
  if (!snap || !hasData(snap)) return null;
  const d = (snap.data ?? {}) as Partial<InvData>;
  const m = d.memory;
  return {
    skills: arr(d.skills), plugins: arr(d.plugins),
    memory: { project: m && typeof m.project === "string" ? m.project : null, files: m && Array.isArray(m.files) ? m.files.filter((f) => f && typeof f.name === "string") : [] },
    missing: Array.isArray(d.missing) ? d.missing : [],
  };
}

const NoData = () => <p className="ov-none">No data</p>;

function Groups({ items, missing, used, empty, extra, tools = TOOLS }: { items: Item[]; missing: string[]; used?: Set<string>; empty: string; extra?: (i: Item) => ReactNode; tools?: { id: Tool; label: string }[] }) {
  return (
    <>
      {tools.map((t) => {
        const list = items.filter((i) => i.tool === t.id);
        return (
          <section key={t.id} role="group" aria-label={t.label} className="ws-inv-group">
            <h3 className="ws-inv-h"><span className={`ws-tool ws-tool-${t.id}`}>{t.label}</span><span className="ov-sub">{list.length}</span></h3>
            {missing.includes(t.id) ? <p className="ov-none">Not found</p> : list.length === 0 ? <p className="ov-none">{empty}</p> : (
              <ul className="ov-list ws-inv-list">
                {list.map((i) => (
                  <li key={`${i.kind ?? ""}:${i.name}`} className={t.id === "claude" && used?.has(i.name) ? "is-used" : undefined}>
                    <span className="truncate" title={i.description ? `${i.name}: ${i.description}` : i.name}>{i.name}</span>
                    {i.description && <span className="ws-inv-desc truncate">{i.description}</span>}
                    {i.kind === "mcp" && <span className="ov-badge">mcp</span>}
                    {t.id === "claude" && used?.has(i.name) && <span className="ov-badge ws-used">used</span>}
                    {extra?.(i)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

/** Badges for the backends that can use an item (title says why); "no" entries are left out. */
function Badges({ item, keyed }: { item: Item; keyed: boolean }) {
  return (
    <>
      {backendsFor(item, keyed).filter((b) => b.state !== "no").map((b) => (
        <span key={b.id} className={`ov-badge ws-backend${b.state === "no key" ? " is-nokey" : ""}`} title={`${b.label}: ${b.why}`}>{b.state === "no key" ? `${b.label}: no key` : b.label}</span>
      ))}
    </>
  );
}

function Remove({ name, run }: { name: string; run: () => void }) {
  return <button type="button" className="ws-inv-remove" onClick={() => { if (window.confirm(`Remove ${name}?`)) run(); }} aria-label={`Remove ${name}`}>Remove</button>;
}

function Result({ inst }: { inst: Install }) {
  if (!inst.msg) return null;
  return inst.msg.ok ? <p className="ov-sub" role="status">{inst.msg.text}</p> : <p className="ov-none" role="alert">{inst.msg.text}</p>;
}

/** `used` = names of Claude skills seen in recent claude-logs sessions. `api` enables add/remove. */
export function SkillsTab({ snap, used, api }: { snap?: Snapshot; used: Set<string>; api?: InstallApi }) {
  const [q, setQ] = useState("");
  const d = read(snap);
  const inst = useInstall(api, d?.memory.project);
  if (!d) return <NoData />;
  const needle = q.trim().toLowerCase();
  const items = needle ? d.skills.filter((s) => `${s.name} ${s.description ?? ""}`.toLowerCase().includes(needle)) : d.skills;
  const extra = api ? (i: Item) => (
    <>
      <Badges item={i} keyed={false} />
      {i.tool === "claude" && i.cortex && api.inventoryRemoveSkill && <Remove name={i.name} run={() => void inst.act(api.inventoryRemoveSkill!(i.name), `Removed "${i.name}"`)} />}
    </>
  ) : undefined;
  return (
    <>
      {api && <AddSkill api={api} inst={inst} />}
      <Result inst={inst} />
      <input type="search" className="ws-search" aria-label="Search skills" placeholder="Search skills" value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="ov-sub">Cortex can hand any skill listed here to any worker with the job.</p>
      <Groups items={items} missing={d.missing} used={used} empty={needle ? "No matches" : "None"} extra={extra} tools={SKILL_TOOLS} />
    </>
  );
}

export function PluginsTab({ snap, api }: { snap?: Snapshot; api?: InstallApi }) {
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const d = read(snap);
  const inst = useInstall(api, d?.memory.project);
  if (!d) return <NoData />;
  const mcpInfo = (name: string) => inst.installed?.mcp.find((m) => m.name === name);
  const extra = api ? (i: Item) => {
    const m = i.kind === "mcp" && i.scope === "project" ? mcpInfo(i.name) : undefined;
    const missing = m ? Object.entries(m.vars).filter(([, ok]) => !ok).map(([v]) => v) : [];
    const need = missing[0];
    return (
      <>
        <Badges item={i} keyed={!!m && Object.keys(m.vars).length > 0} />
        {m?.stale && <span className="ov-badge is-nokey" title="Its definition changed after it was added; remove and add it again">changed</span>}
        {!m?.stale && missing.length > 0 && <button type="button" className="ws-inv-key" onClick={() => setKeyFor(keyFor === i.name ? null : i.name)}>needs key</button>}
        {i.tool === "claude" && i.kind === "mcp" && i.cortex && api.inventoryRemoveMcp && <Remove name={i.name} run={() => void inst.act(api.inventoryRemoveMcp!(i.name), `Removed "${i.name}"`)} />}
        {keyFor === i.name && need && api.inventorySetMcpKey && (
          <KeyForm server={i.name} name={need} onSave={(value) => { setKeyFor(null); void inst.act(api.inventorySetMcpKey!({ server: i.name, var: need, value }), `Saved ${need}`); }} />
        )}
      </>
    );
  } : undefined;
  return (
    <>
      {api && <AddMcp api={api} inst={inst} />}
      <Result inst={inst} />
      <Groups items={d.plugins} missing={d.missing} empty="None" extra={extra} />
    </>
  );
}

export function MemoryTab({ snap, read: readFile }: { snap?: Snapshot; read: (name: string) => Promise<{ text: string; truncated: boolean } | { error: string } | null> }) {
  const [open, setOpen] = useState<{ name: string; text: string; truncated: boolean } | null>(null);
  const [err, setErr] = useState(false);
  const token = useRef(0); // only the latest read may update state
  const d = read(snap);
  const files = d?.memory.files;
  const project = d?.memory.project;
  // a project switch invalidates the open file
  useEffect(() => { token.current++; setOpen(null); setErr(false); }, [project]);
  if (!d) return <NoData />;
  if (d.missing.includes("claude")) return <p className="ov-none">Not found</p>;
  if (!files || files.length === 0) return <p className="ov-none">No memory for this project</p>;
  const show = async (name: string) => {
    setErr(false);
    const mine = ++token.current;
    try {
      const r = await readFile(name);
      if (mine !== token.current) return;
      if (r && "text" in r) setOpen({ name, text: r.text, truncated: r.truncated }); else { setOpen(null); setErr(true); }
    } catch { if (mine === token.current) { setOpen(null); setErr(true); } }
  };
  return (
    <>
      <ul className="ov-list ws-inv-list">
        {files.map((f) => (
          <li key={f.name}>
            <button type="button" className={`ws-memfile${open?.name === f.name ? " is-active" : ""}`} onClick={() => void show(f.name)}>
              <span className="truncate">{f.name}</span><span className="ov-sub">{f.bytes < 1024 ? `${f.bytes} B` : `${(f.bytes / 1024).toFixed(1)} KB`}</span>
            </button>
          </li>
        ))}
      </ul>
      {err && <p className="ov-none" role="alert">Could not read file</p>}
      {open && (
        <>
          {open.truncated && <p className="ov-sub">Truncated to 256 KB</p>}
          <pre className="ws-memtext" tabIndex={0} aria-label={open.name}>{open.text}</pre>
        </>
      )}
    </>
  );
}

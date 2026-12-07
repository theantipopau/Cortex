import { useState } from "react";
import { ChevronRight, Wrench } from "lucide-react";
import type { ChatMessage } from "../../api";

export type ToolMsg = Extract<ChatMessage, { role: "tool" }>;

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
const base = (p: string) => norm(p).split("/").pop() || p;
const absolute = (p: string) => /^([a-z]:)?\//i.test(norm(p));

/** A path as the chat shows it: relative inside the project, only the file name outside it (3.1.6 chat v2). */
export function relPath(p: string, root: string | null | undefined): string {
  if (!absolute(p)) return norm(p);
  const r = root ? norm(root) : "";
  if (r && norm(p).toLowerCase().startsWith(`${r.toLowerCase()}/`)) return norm(p).slice(r.length + 1);
  return base(p);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const EDITS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;

/** One sentence for a tool group: "Edited plan.md, shadow.rs · ran 1 command · read 2 files". */
export function toolSummary(list: ToolMsg[], _root?: string | null): string {
  const edited = [...new Set(list.filter((t) => EDITS.test(t.name)).map((t) => base(t.input?.path || t.label)))];
  const count = (re: RegExp) => list.filter((t) => re.test(t.name)).length;
  const ran = count(/^(Bash|PowerShell)$/); const read = count(/^Read$/); const searched = count(/^(Grep|Glob)$/); const web = count(/^Web(Fetch|Search)$/);
  const others = [...new Set(list.filter((t) => !EDITS.test(t.name) && !/^(Bash|PowerShell|Read|Grep|Glob|WebFetch|WebSearch)$/.test(t.name)).map((t) => t.name))];
  const parts = [
    edited.length ? `edited ${edited.slice(0, 3).join(", ")}${edited.length > 3 ? ` +${edited.length - 3}` : ""}` : "",
    ran ? `ran ${plural(ran, "command", "commands")}` : "",
    read ? `read ${plural(read, "file", "files")}` : "",
    searched ? `searched ${plural(searched, "time", "times")}` : "",
    web ? `looked up ${plural(web, "page", "pages")}` : "",
    others.length ? `used ${others.slice(0, 3).join(", ")}${others.length > 3 ? ` +${others.length - 3}` : ""}` : "",
  ].filter(Boolean).join(" · ");
  return parts ? parts[0]!.toUpperCase() + parts.slice(1) : `Used ${plural(list.length, "tool", "tools")}`;
}

function Chip({ path, root }: { path: string; root?: string | null }) {
  return <span className="chat-chip" title={path}>{relPath(path, root)}</span>;
}

function Lines({ lines, more, kind }: { lines: string[]; more: number; kind: "is-del" | "is-add" | "is-out" }) {
  return (
    <>
      {lines.map((l, i) => <div key={i} className={`chat-diff-line ${kind}`}><span>{l || " "}</span></div>)}
      {more > 0 && <div className="chat-diff-more">+{more} more</div>}
    </>
  );
}

/** One tool call. Expanded: Edit as a red/green diff, Write as its first lines, Bash as command and output. */
function ToolCard({ m, root }: { m: ToolMsg; root?: string | null }) {
  const [open, setOpen] = useState(false);
  const i = m.input;
  const body = i?.old ? <div className="chat-diff"><Lines lines={i.old} more={i.oldMore ?? 0} kind="is-del" /><Lines lines={i.new ?? []} more={i.newMore ?? 0} kind="is-add" /></div>
    : i?.content ? <div className="chat-diff"><Lines lines={i.content} more={i.contentMore ?? 0} kind="is-add" /></div>
    : null;
  const canOpen = !!(body || m.result || i?.command);
  return (
    <div className={`chat-tool${m.error ? " is-error" : ""}${open ? " is-open" : ""}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} disabled={!canOpen}>
        <ChevronRight size={13} className="chat-tool-chev" /><Wrench size={12} />
        <strong>{toolSummary([m], root)}</strong>
        {i?.path ? <Chip path={i.path} root={root} /> : i?.command ? <code className="chat-tool-cmd">{i.command}</code> : <span>{m.label}</span>}
      </button>
      {open && (
        <div className="chat-tool-body">
          {i?.command && <pre className="chat-tool-cmdline">$ {i.command}</pre>}
          {body}
          {m.result && (!body || m.error) && <pre>{m.result}</pre>}
        </div>
      )}
    </div>
  );
}

/** Consecutive tool calls as one plain-words row (3.1.6 chat v2). */
export function ToolGroup({ list, live, projectRoot }: { list: ToolMsg[]; live: boolean; projectRoot?: string | null }) {
  const [open, setOpen] = useState(false);
  if (list.length === 1) return <ToolCard m={list[0]!} root={projectRoot} />;
  const errors = list.filter((t) => t.error).length;
  return (
    <div className={`chat-tools${open ? " is-open" : ""}${live ? " is-live" : ""}`}>
      <button type="button" className="chat-tools-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronRight size={13} className="chat-tool-chev" /><Wrench size={12} />
        <strong>{toolSummary(list, projectRoot)}</strong>
        {errors ? <em>{errors} failed</em> : null}
      </button>
      {open && <div className="chat-tools-list">{list.map((m, i) => <ToolCard key={i} m={m} root={projectRoot} />)}</div>}
    </div>
  );
}

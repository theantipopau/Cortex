import { Fragment, isValidElement, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Briefcase, Check, Copy, HelpCircle, Square, TerminalSquare, Zap } from "lucide-react";
import { CortexMark } from "../CortexMark";
import type { ChatMessage, ChatSession, Decision, Job, OverlayApi } from "../api";
import { highlightCode } from "./highlight";
import { ChatHeader } from "./chat/ChatHeader";
import { CompactDivider, Message, hhmm, quoteText } from "./chat/Message";
import { FindBar, markText } from "./chat/FindBar";
import { PictureChips, atQuery, removeImage, type Picture } from "./chat/ChatInput";
import "./chat/chat.css";

/** What a click in a message may open (3.1.6 chat v2). Without these, links stay plain text. */
export type Links = { onOpenUrl?: (url: string) => unknown; onOpenPath?: (path: string) => unknown; find?: string };
const SAFE_URL = /^https?:\/\/[^\s]+$/i;
// A backticked word that looks like a file path: no spaces, and a folder separator or a file extension.
const PATH_LIKE = /^(?![a-z][a-z0-9+.-]*:\/\/)[^\s`]+$/i;
const looksLikePath = (t: string) => PATH_LIKE.test(t) && (/[\\/]/.test(t) || /\.[a-z][a-z0-9]{0,7}$/i.test(t)) && !/^[a-z][a-z0-9+.-]*:(?![\\/])/i.test(t);

function Link({ url, label, onOpen }: { url: string; label: ReactNode; onOpen: (url: string) => unknown }) {
  // No href: the window can never navigate, and nothing opens without this click.
  return <a role="link" tabIndex={0} className="chat-link is-live" title={url} onClick={(e) => { e.preventDefault(); void onOpen(url); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void onOpen(url); } }}>{label}</a>;
}

/** Inline Markdown: `code`, **bold**, *italic*, [text](url) and bare http(s) URLs. React elements only, never HTML. */
function inline(text: string, links: Links = {}): ReactNode[] {
  const out: ReactNode[] = [];
  const mk = (t: string) => markText(t, links.find);
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s<>()[\]`]+)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(mk(text.slice(last, m.index)));
    let t = m[0];
    if (/^https?:/i.test(t)) {
      const trail = /[.,;:!?'"]+$/.exec(t)?.[0] ?? "";
      t = t.slice(0, t.length - trail.length);
      out.push(links.onOpenUrl ? <Link key={i++} url={t} label={mk(t)} onOpen={links.onOpenUrl} /> : mk(t));
      if (trail) out.push(trail);
      last = m.index + m[0].length;
      continue;
    }
    if (t.startsWith("`")) {
      const code = t.slice(1, -1);
      out.push(links.onOpenPath && looksLikePath(code)
        ? <button key={i++} type="button" className="chat-path" aria-label={`Open ${code}`} title="Open in the project" onClick={() => void links.onOpenPath!(code)}><code>{mk(code)}</code></button>
        : <code key={i++}>{mk(code)}</code>);
    } else if (t.startsWith("**")) out.push(<strong key={i++}>{mk(t.slice(2, -2))}</strong>);
    else if (t.startsWith("[")) {
      const url = t.slice(t.indexOf("](") + 2, -1).trim(); const label = t.slice(1, t.indexOf("]"));
      out.push(links.onOpenUrl && SAFE_URL.test(url) ? <Link key={i++} url={url} label={mk(label)} onOpen={links.onOpenUrl} /> : <span key={i++} className="chat-link" title={url}>{mk(label)}</span>);
    } else out.push(<em key={i++}>{mk(t.slice(1, -1))}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(mk(text.slice(last)));
  return out.map((n, k) => (typeof n === "string" || isValidElement(n) ? n : <Fragment key={`f${k}`}>{n}</Fragment>));
}

/** A fenced block as Claude desktop shows it: language label and a Copy button (29 Nov). */
function CodeBlock({ lang, code, onCopy }: { lang: string; code: string; onCopy?: (text: string) => unknown }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="chat-code">
      <div className="chat-code-head">
        <span>{lang || "text"}</span>
        {onCopy && (
          <button type="button" aria-label={copied ? "Copied" : "Copy code"} onClick={() => { void onCopy(code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      <pre><code>{highlightCode(code)}</code></pre>
    </div>
  );
}

/** Block Markdown: fenced code, headings, bullet and numbered lists, tables as monospace, paragraphs. */
export function Markdown({ text, onCopy, onOpenUrl, onOpenPath, find }: { text: string; onCopy?: (text: string) => unknown } & Links) {
  const il = (t: string) => inline(t, { onOpenUrl, onOpenPath, find });
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) { blocks.push(<p key={blocks.length}>{il(para.join(" "))}</p>); para = []; }
    if (list) { const items = list.items.map((it, j) => <li key={j}>{il(it)}</li>); blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>); list = null; }
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^```/.test(l)) {
      flush();
      const lang = l.slice(3).trim().split(/\s+/)[0] ?? "";
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]!); i++) code.push(lines[i]!);
      blocks.push(<CodeBlock key={blocks.length} lang={lang} code={code.join("\n")} onCopy={onCopy} />);
      continue;
    }
    if (/^\|.*\|\s*$/.test(l)) {
      flush();
      const rows: string[] = [];
      for (; i < lines.length && /^\|.*\|\s*$/.test(lines[i]!); i++) if (!/^\|[\s:|-]+\|\s*$/.test(lines[i]!)) rows.push(lines[i]!);
      i--;
      const cells = rows.map((r) => r.trim().slice(1, -1).split("|").map((c) => c.trim()));
      blocks.push(<table key={blocks.length} className="chat-table"><tbody>{cells.map((r, ri) => <tr key={ri}>{r.map((c, ci) => (ri === 0 ? <th key={ci}>{il(c)}</th> : <td key={ci}>{il(c)}</td>))}</tr>)}</tbody></table>);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) { flush(); blocks.push(<h4 key={blocks.length} className={`chat-h${h[1]!.length}`}>{il(h[2]!)}</h4>); continue; }
    const li = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(l);
    if (li) {
      if (para.length) { blocks.push(<p key={blocks.length}>{il(para.join(" "))}</p>); para = []; }
      const ordered = !!li[2];
      if (!list || list.ordered !== ordered) { if (list) flush(); list = { ordered, items: [] }; }
      list.items.push(li[3]!);
      continue;
    }
    if (!l.trim()) { flush(); continue; }
    if (list && /^\s{2,}\S/.test(l)) { list.items[list.items.length - 1] += ` ${l.trim()}`; continue; }
    if (list) flush();
    para.push(l.trim());
  }
  flush();
  return <div className="chat-md">{blocks}</div>;
}

import { ToolGroup, type ToolMsg } from "./chat/ToolGroup";
type Row = { kind: "msg"; m: ChatMessage } | { kind: "tools"; list: ToolMsg[] } | { kind: "job"; m: ToolMsg };

/** Consecutive tool calls fold into one row, as Claude desktop shows "Used 4 tools". */
export function groupRows(msgs: ChatMessage[]): Row[] {
  const rows: Row[] = [];
  for (const m of msgs) {
    const last = rows[rows.length - 1];
    if (m.role === "tool" && m.name === "delegate") { rows.push({ kind: "job", m }); continue; }
    if (m.role === "tool") {
      if (last?.kind === "tools") last.list.push(m); else rows.push({ kind: "tools", list: [m] });
    } else rows.push({ kind: "msg", m });
  }
  return rows;
}

/** Job reports and app notes: one quiet line, expandable when long. */
function AppLine({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const body = text.replace(/^\[cortex\]\s*/i, "");
  const long = body.length > 140;
  return (
    <button type="button" className={`chat-app${open ? " is-open" : ""}`} disabled={!long} onClick={() => setOpen((v) => !v)} title={long && !open ? "Show all" : undefined}>
      <Zap size={11} />{open || !long ? body : `${body.slice(0, 140)}…`}
    </button>
  );
}

const dur = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
export const jobIdOf = (m: ToolMsg) => /"jobId"\s*:\s*"([^"]+)"/.exec(m.result ?? "")?.[1] ?? null;

/** A delegate call as a live card: worker, state, time running, latest line, and Open (1 Dec). */
function JobCard({ m, job, now, onOpenJob }: { m: ToolMsg; job: Job | undefined; now: number; onOpenJob?: (id: string) => void }) {
  const id = jobIdOf(m);
  const state = m.error ? "refused" : job?.state ?? (id ? "queued" : "sending");
  const worker = job?.worker ?? m.label.split(/[ :(]/)[0];
  const task = m.label.replace(/^[^:]*:\s*/, "");
  const live = state === "running" || state === "queued";
  return (
    <div className={`chat-job is-${state}`}>
      <div className="chat-job-head">
        <Briefcase size={13} /><strong>{worker}</strong>
        <span className="chat-job-state">{state}</span>
        {job ? <small>{dur((job.endedAt ?? now) - job.startedAt)}</small> : null}
        {id && onOpenJob ? <button type="button" onClick={() => onOpenJob(id)} aria-label={`Open job ${id}`}>Open</button> : null}
      </div>
      <span className="chat-job-task">{task}</span>
      {m.error && m.result ? <span className="chat-job-line">{m.result}</span>
        : live && job?.lastLine ? <span className="chat-job-line">{job.lastLine}</span>
        : job?.error ? <span className="chat-job-line">{job.error}</span> : null}
    </div>
  );
}

/** Open decision cards, answerable where you are reading (1 Dec). */
function DecisionCard({ d, onAnswer }: { d: Decision; onAnswer: (id: string, optionId: string) => unknown }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`chat-decision${d.blocking ? " is-blocking" : ""}`} role="group" aria-label={`Decision ${d.id}`}>
      <span className="chat-decision-q"><HelpCircle size={13} /><strong>{d.id}</strong> {d.question}</span>
      <div className="chat-decision-opts">
        {d.options.map((o) => (
          <button key={o.id} type="button" disabled={busy} className={o.id === d.recommended ? "is-rec" : undefined} title={o.detail || undefined}
            onClick={async () => { setBusy(true); try { await onAnswer(d.id, o.id); } finally { setBusy(false); } }}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

type SlashPick = { name: string; hint: string; insert: string };
const COMMANDS: SlashPick[] = [
  { name: "/compact", hint: "Summarise the conversation to free context", insert: "/compact" },
  { name: "/clear", hint: "Start a fresh conversation", insert: "/clear" },
  { name: "/context", hint: "Show how full the context is", insert: "/context" },
  { name: "/cost", hint: "Show this session's usage", insert: "/cost" },
];
export function slashPicks(draft: string, skills: { name: string; description?: string }[]): SlashPick[] {
  if (!/^\/\S*$/.test(draft)) return [];
  const q = draft.slice(1).toLowerCase();
  const all = [...COMMANDS, ...skills.map((s) => ({ name: `/${s.name}`, hint: s.description ?? "Skill", insert: `Use the ${s.name} skill: ` }))];
  // Names (or the part after plugin:) that start with the text come first; then any that contain it.
  const rank = (n: string) => (n.startsWith(q) || n.split(":").pop()!.startsWith(q) ? 0 : n.includes(q) ? 1 : 2);
  return all.map((p) => ({ p, r: rank(p.name.slice(1).toLowerCase()) })).filter((x) => x.r < 2)
    .sort((a, b) => a.r - b.r).map((x) => x.p).slice(0, q ? 20 : undefined);
}

/** A sent message until the transcript has it (3.1.6 chat v2): queued in the engine, then typed into the CLI. */
type Pending = { text: string; at: number; id: string | null; state: "queued" | "typed"; typedAt: number | null };
const NOT_DELIVERED_MS = 120_000; // counted from "typed" only: a long queue behind a busy Cortex is not a failure
const msgKey = (m: ChatMessage) => `${m.at ?? ""}|${m.role === "tool" ? "" : m.text}`;
const time = (at: number | null) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null);
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * Cortex's conversation as Claude Code desktop shows it (3.1.2: the main console tab, beside the raw CLI).
 * Read from Claude Code's own transcript; what you type is sent to the CLI as your message.
 */
export function ChatView({ api, active, userName, busy = false, engine, paneId, onSent, onTerminal, jobs = [], decisions = [], onOpenJob, onAnswer, tokens, compactAt, onOpenSummary, projectRoot }: {
  api: Pick<OverlayApi, "chatRead" | "chatSend" | "clipboardWrite"> & Partial<Pick<OverlayApi, "ptyWrite" | "chatSkills" | "chatPasteImage" | "chatSessions" | "chatReadSession" | "chatFresh" | "chatCancel" | "chatFiles" | "chatOpenUrl" | "chatOpenPath" | "on">>;
  active: boolean; userName: string; busy?: boolean; engine?: string; paneId?: string | null; onSent?: () => void; onTerminal: () => void;
  tokens?: number | null; compactAt?: number; onOpenSummary?: () => void; projectRoot?: string | null;
  jobs?: Job[]; decisions?: Decision[]; onOpenJob?: (id: string) => void; onAnswer?: (id: string, optionId: string) => unknown;
}) {
  const [skills, setSkills] = useState<{ name: string; description?: string }[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [caret, setCaret] = useState(0);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [findAt, setFindAt] = useState(0);
  const [findCount, setFindCount] = useState(0);
  const lastJump = useRef("");
  const [pick, setPick] = useState(0);
  const [pickClosed, setPickClosed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [busySince, setBusySince] = useState<number | null>(null);
  const history = useRef<string[]>([]);
  const histAt = useRef(-1);
  useEffect(() => { if (active) void api.chatSkills?.().then((s) => setSkills(Array.isArray(s) ? s : [])).catch(() => {}); }, [api, active]);
  useEffect(() => { setBusySince(busy ? Date.now() : null); }, [busy]);
  const [queued, setQueued] = useState<Pending[]>([]);
  const [delivered, setDelivered] = useState<Map<string, number>>(() => new Map());
  const ticking = busy || jobs.some((j) => j.state === "running" || j.state === "queued") || queued.some((q) => q.state === "typed");
  useEffect(() => { if (!ticking) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [ticking]);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const claude = !engine || engine.startsWith("claude");
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [viewing, setViewing] = useState<ChatSession | null>(null);
  const loadSessions = () => { void api.chatSessions?.().then((s) => setSessions(Array.isArray(s) ? s : [])).catch(() => {}); };
  useEffect(() => {
    if (!active || !viewing) return;
    let live = true;
    void api.chatReadSession?.(viewing.file).then((r) => { if (live && r) { setMsgs(r.messages); setNote(r.error ?? null); } }).catch(() => {});
    return () => { live = false; };
  }, [api, active, viewing]);
  useEffect(() => {
    if (!active || viewing) return;
    let live = true;
    const load = async () => {
      try {
        const r = await api.chatRead?.();
        if (!live || !r) return;
        setMsgs(r.messages);
        setNote(r.error ?? (r.file ? null : "No Cortex session yet."));
      } catch { /* keep the last one */ }
    };
    void load();
    const t = setInterval(() => void load(), busy ? 1200 : 2500);
    return () => { live = false; clearInterval(t); };
  }, [api, active, busy, viewing]);
  // A sent message shows at once, then gives way to the transcript's copy of it.
  useEffect(() => {
    if (!queued.length) return;
    const mine = msgs.filter((m): m is Extract<ChatMessage, { role: "user" | "cortex" }> => m.role === "user").slice(-6);
    // 3.1.6 chat v2: the transcript's copy carries the "Delivered HH:MM" tick; each copy answers one bubble.
    const used = new Set(delivered.keys());
    const hits = new Map<string, number>();
    const left = queued.filter((x) => {
      const m = mine.find((y) => !used.has(msgKey(y)) && same(y.text, x.text) && (y.at ?? 0) >= x.at - 60000);
      if (!m) return true;
      used.add(msgKey(m)); hits.set(msgKey(m), m.at ?? Date.now());
      return false;
    });
    if (hits.size) { setQueued(left); setDelivered((d) => new Map([...d, ...hits].slice(-50))); }
  }, [msgs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => api.on?.("chat:delivery", (p) => {
    setQueued((q) => q.map((x) => (x.id === p.id && x.state !== p.state && p.state === "typed" ? { ...x, state: "typed", typedAt: Date.now() } : x)));
  }), [api]);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [msgs, queued, busy]);
  useEffect(() => { const el = input.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(200, el.scrollHeight)}px`; } }, [draft]);
  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const r = await api.chatSend?.(text);
      if (r?.error) setNote(r.error);
      else { history.current = [...history.current.filter((h) => h !== text), text].slice(-30); histAt.current = -1; setDraft(""); setPictures([]); setNote(null); stick.current = true; setQueued((q) => [...q, { text, at: Date.now(), id: r?.id ?? null, state: "queued", typedAt: null }]); onSent?.(); }
    } finally { setSending(false); }
  };
  const resend = async (p: Pending) => {
    const r = await api.chatSend?.(p.text);
    if (r?.error) { setNote(r.error); return; }
    setQueued((q) => q.map((x) => (x === p ? { ...x, id: r?.id ?? null, state: "queued", typedAt: null } : x)));
  };
  const cancel = async (p: Pending) => {
    const r = p.id ? await api.chatCancel?.(p.id) : null;
    if (r?.ok) setQueued((q) => q.filter((x) => x !== p)); else setNote(r?.error ?? "That message could not be cancelled.");
  };
  const picks = pickClosed ? [] : slashPicks(draft, skills);
  const choose = (p: SlashPick) => { setDraft(p.insert); setPickClosed(true); input.current?.focus(); };
  // 3.1.6 chat v2: "@" opens a picker of project files; choosing one puts its path in place of the @word.
  const at = pickClosed || picks.length ? null : atQuery(draft, caret);
  const filePicks = at ? files : [];
  const listLen = picks.length || filePicks.length;
  const chooseFile = (f: string) => {
    if (!at) return;
    const next = `${draft.slice(0, at.start)}${f} ${draft.slice(at.start + 1 + at.query.length)}`;
    setDraft(next); setCaret(at.start + f.length + 1); setPickClosed(true); input.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (listLen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i + (e.key === "ArrowDown" ? 1 : listLen - 1)) % listLen); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); const i = Math.min(pick, listLen - 1); if (picks.length) choose(picks[i]!); else chooseFile(filePicks[i]!); return; }
      if (e.key === "Escape") { e.preventDefault(); setPickClosed(true); return; }
    }
    // Up on an empty box (or while stepping back) brings back what you sent, newest first.
    const past = history.current.length ? history.current : msgs.flatMap((m) => (m.role === "user" ? [m.text] : [])).slice(-30);
    if (e.key === "ArrowUp" && (!draft || histAt.current >= 0) && past.length) {
      e.preventDefault();
      histAt.current = Math.min(past.length - 1, histAt.current + 1);
      setDraft(past[past.length - 1 - histAt.current]!);
      return;
    }
    if (e.key === "ArrowDown" && histAt.current >= 0) {
      e.preventDefault();
      histAt.current -= 1;
      setDraft(histAt.current < 0 ? "" : past[past.length - 1 - histAt.current]!);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); }
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const file = [...e.clipboardData.items].find((it) => it.kind === "file" && it.type.startsWith("image/"))?.getAsFile();
    if (!file || !api.chatPasteImage) return;
    e.preventDefault();
    const reader = new FileReader();
    reader.onload = async () => {
      const b64 = String(reader.result).replace(/^data:[^,]*,/, "");
      const r = await api.chatPasteImage!(b64, file.type);
      if (r?.path) { const path = r.path; setDraft((d) => `${d}${d && !d.endsWith(" ") ? " " : ""}[image: ${path}] `); setPictures((p) => [...p.filter((x) => x.path !== path), { path, url: String(reader.result) }]); }
      else setNote(r?.error ?? "The picture could not be saved.");
    };
    reader.readAsDataURL(file);
  };
  useEffect(() => {
    if (!at || !api.chatFiles) { setFiles([]); return; }
    let live = true;
    void api.chatFiles(at.query).then((f) => { if (live) setFiles(Array.isArray(f) ? f : []); }).catch(() => {});
    return () => { live = false; };
  }, [api, at?.query, at?.start]); // eslint-disable-line react-hooks/exhaustive-deps
  // Count the marks the render produced, and point at the current one.
  useEffect(() => {
    const hits = [...(scroller.current?.querySelectorAll<HTMLElement>("mark.chat-find-hit") ?? [])];
    setFindCount(hits.length);
    const at = hits.length ? ((findAt % hits.length) + hits.length) % hits.length : 0;
    if (at !== findAt && hits.length) setFindAt(at);
    hits.forEach((h, k) => h.classList.toggle("is-current", k === at));
    const jump = `${findText}|${at}`;
    if (hits[at] && lastJump.current !== jump) { lastJump.current = jump; stick.current = false; hits[at]!.scrollIntoView?.({ block: "center" }); }
    if (!hits.length) lastJump.current = "";
  });
  const shownPictures = pictures.filter((p) => draft.includes(`[image: ${p.path}]`));
  const openDecisions = decisions.filter((d) => d.state === "open");
  const stop = () => { if (paneId) void api.ptyWrite?.(paneId, "\x1b"); };
  const rows = groupRows(msgs);
  // 3.1.6 chat v2: Ctrl+F inside the chat searches the loaded messages; it never reaches the app's own shortcuts.
  const findQ = findOpen ? findText : "";
  const onChatKey = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); e.stopPropagation(); setFindOpen(true); setFindAt(0); }
    else if (findOpen && e.key === "Escape") e.stopPropagation();
  };
  const closeFind = () => { setFindOpen(false); setFindText(""); input.current?.focus(); };
  // 3.1.6 chat v2: hover actions on your and Cortex's messages. Quote is for the live box only.
  const quote = (text: string) => { setDraft((d) => `${d && !d.endsWith("\n") ? `${d}\n` : d}${quoteText(text)}`); input.current?.focus(); };
  const openUrl = api.chatOpenUrl ? async (u: string) => { const r = await api.chatOpenUrl!(u); if (r?.error) setNote(`${u}: ${r.error}`); } : undefined;
  const openPath = api.chatOpenPath ? async (p: string) => { const r = await api.chatOpenPath!(p); if (r?.error) setNote(`${p}: ${r.error}`); } : undefined;
  const actions = { onCopy: api.clipboardWrite, onQuote: viewing ? undefined : quote, onOpenSummary };
  const lastCortex = [...msgs].reverse().find((m) => m.role !== "tool");
  return (
    <section className="chat-view" aria-label="Cortex chat" onKeyDown={onChatKey}>
      {!claude && (
        <p className="chat-banner">
          Cortex is on {engine}. Chat reads Claude sessions only, so its replies show in the CLI tab.
          <button type="button" onClick={onTerminal}><TerminalSquare size={13} /> Open CLI</button>
        </p>
      )}
      {claude && api.chatSessions && (
        <ChatHeader tokens={tokens} compactAt={compactAt} sessions={sessions} viewing={viewing} onOpenMenu={loadSessions}
          onPick={(f) => { const s = sessions.find((x) => x.file === f); if (s) { stick.current = true; setViewing(s); } }}
          onFresh={() => { setViewing(null); return api.chatFresh?.(); }} onBackToLive={() => { stick.current = true; setViewing(null); }} onFind={() => { setFindOpen(true); setFindAt(0); }} />
      )}
      {findOpen && <FindBar query={findText} count={findCount} index={findCount ? ((findAt % findCount) + findCount) % findCount : 0}
        onQuery={(q) => { setFindText(q); setFindAt(0); }} onStep={(by) => setFindAt((a) => a + by)} onClose={closeFind} />}
      <div className="chat-scroll" ref={scroller} onScroll={(e) => { const el = e.currentTarget; const end = el.scrollHeight - el.scrollTop - el.clientHeight < 40; stick.current = end; setAtEnd(end); }}>
        {!msgs.length && !queued.length && (
          <div className="chat-empty">
            <span className="chat-empty-mark"><CortexMark size={34} /></span>
            <strong>Talk to Cortex</strong>
            <span>{note ?? "Ask for a plan, start work, or check on jobs. Replies appear here as Cortex works."}</span>
          </div>
        )}
        {rows.map((r, i) => {
          if (r.kind === "tools") return <ToolGroup key={i} list={r.list} live={busy && i === rows.length - 1} projectRoot={projectRoot} />;
          if (r.kind === "job") { const id = jobIdOf(r.m); return <JobCard key={i} m={r.m} job={id ? jobs.find((j) => j.id === id) : undefined} now={now} onOpenJob={onOpenJob} />; }
          const m = r.m;
          if (m.role === "tool") return null;
          if (m.role === "app") return m.kind === "compact" ? <CompactDivider key={i} at={m.at} summary={m.summary} /> : <AppLine key={i} text={m.text} />;
          if (m.role === "user") { const tick = delivered.get(msgKey(m)); return (
            <Message key={i} className="is-user" text={m.text} {...actions}>
              <div className="chat-bubble">{markText(m.text, findQ)}</div>
              <span className="chat-who">{userName || "You"}{tick ? <small className="chat-delivered">Delivered {hhmm(tick)} ✓</small> : time(m.at) ? <small>{time(m.at)}</small> : null}</span>
            </Message>
          ); }
          return (
            <Message key={i} className={`is-cortex${m === lastCortex ? " is-latest" : ""}`} text={m.text} {...actions}>
              <span className="chat-who"><CortexMark size={14} label="" /> Cortex{time(m.at) ? <small>{time(m.at)}</small> : null}</span>
              <Markdown text={m.text} onCopy={api.clipboardWrite} onOpenUrl={openUrl} onOpenPath={openPath} find={findQ} />
            </Message>
          );
        })}
        {queued.map((q) => {
          const late = q.state === "typed" && q.typedAt !== null && now - q.typedAt >= NOT_DELIVERED_MS;
          return (
            <div key={q.at} className={`chat-msg is-user is-queued${late ? " is-late" : ""}`}>
              <div className="chat-bubble">{q.text}</div>
              <span className="chat-who chat-delivery">
                {late ? <>Not delivered yet
                  <button type="button" onClick={() => void resend(q)}>Resend</button>
                  <button type="button" title="Already typed into the CLI; this only hides it" onClick={() => setQueued((x) => x.filter((y) => y !== q))}>Discard</button></>
                  : q.state === "typed" ? "Sent"
                  : q.id ? <>Queued, Cortex is busy{api.chatCancel ? <button type="button" onClick={() => void cancel(q)}>Cancel</button> : null}</>
                  : busy ? "Queued, Cortex is busy" : "Sending to the CLI…"}
              </span>
            </div>
          );
        })}
        {busy && <div className="chat-thinking" role="status"><span className="chat-thinking-dots"><i /><i /><i /></span><span className="chat-shimmer">Cortex is working…</span>{busySince ? <small className="chat-thinking-time">{dur(now - busySince)}</small> : null}</div>}
      </div>
      {!atEnd && <button type="button" className="chat-jump" onClick={() => { const el = scroller.current; if (el) { el.scrollTop = el.scrollHeight; stick.current = true; setAtEnd(true); } }}><ArrowDown size={13} /> Latest</button>}
      {note && (msgs.length > 0 || queued.length > 0) && <p className="chat-note">{note}</p>}
      {openDecisions.length > 0 && onAnswer && (
        <div className="chat-decisions" aria-label="Decisions waiting on you">
          {openDecisions.slice(0, 3).map((d) => <DecisionCard key={d.id} d={d} onAnswer={onAnswer} />)}
          {openDecisions.length > 3 ? <small className="chat-decisions-more">{openDecisions.length - 3} more in Your input</small> : null}
        </div>
      )}
      {!viewing && <form className="chat-input" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {picks.length > 0 && (
          <ul className="chat-picker" role="listbox" aria-label="Commands and skills">
            {picks.map((p, i) => (
              <li key={p.name} role="option" aria-selected={i === Math.min(pick, picks.length - 1)} ref={i === Math.min(pick, picks.length - 1) ? (el) => el?.scrollIntoView?.({ block: "nearest" }) : undefined} onMouseDown={(e) => { e.preventDefault(); choose(p); }}>
                <strong>{p.name}</strong><span>{p.hint}</span>
              </li>
            ))}
          </ul>
        )}
        {filePicks.length > 0 && (
          <ul className="chat-picker" role="listbox" aria-label="Project files">
            {filePicks.map((f, i) => (
              <li key={f} role="option" aria-selected={i === Math.min(pick, filePicks.length - 1)} onMouseDown={(e) => { e.preventDefault(); chooseFile(f); }}>
                <strong>{f.split("/").pop()}</strong><span>{f}</span>
              </li>
            ))}
          </ul>
        )}
        <PictureChips pictures={shownPictures} onRemove={(p) => { setDraft((d) => removeImage(d, p.path)); setPictures((x) => x.filter((y) => y !== p)); input.current?.focus(); }} />
        <textarea ref={input} value={draft} rows={1} placeholder="Message Cortex… (/ commands, @ files)" title="Type / for commands and skills, @ for project files" aria-label="Message Cortex"
          onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); setPick(0); setPickClosed(false); histAt.current = -1; }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)} onKeyDown={onKey} onPaste={onPaste} />
        <div className="chat-input-bar">
          <button type="button" className="chat-skills-btn" disabled={!skills.length} title={skills.length ? `Browse ${skills.length} skills (or type /)` : "No skills found"}
            onClick={() => { setDraft("/"); setCaret(1); setPick(0); setPickClosed(false); input.current?.focus(); }}>Skills</button>
          <span className="chat-hint">Enter send · Shift+Enter new line · ↑ last · paste a picture</span>
          {busy && paneId && <button type="button" className="chat-stop" onClick={stop} aria-label="Stop Cortex" title="Interrupt Cortex (Esc in the CLI)"><Square size={12} /></button>}
          <button type="submit" className="chat-send" disabled={!draft.trim() || sending} aria-label="Send"><ArrowUp size={16} /></button>
        </div>
      </form>}
    </section>
  );
}

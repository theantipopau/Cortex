import type { ChatSkill } from "../../api";

export type SlashPick = { name: string; hint: string; insert: string; group?: string; skill?: string };
const COMMANDS: SlashPick[] = [
  { name: "/compact", hint: "Summarise the conversation to free context", insert: "/compact" },
  { name: "/clear", hint: "Start a fresh conversation", insert: "/clear" },
  { name: "/context", hint: "Show how full the context is", insert: "/context" },
  { name: "/cost", hint: "Show this session's usage", insert: "/cost" },
];

const RECENT_KEY = "cortex.chat.recentSkills";
/** The last five skills picked in the chat, newest first. */
export function recentSkills(): string[] {
  try { const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 5) : []; } catch { return []; }
}
export function rememberSkill(name: string): string[] {
  const next = [name, ...recentSkills().filter((n) => n !== name)].slice(0, 5);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
}

// The project's own skills first, then yours, then each plugin and tool by name.
const sourceRank = (s: string) => (s === "Project" ? 0 : s === "Personal" ? 1 : 2);

/** A bare "/" lists everything under group headings; typing narrows it to the 20 best matches. */
export function slashPicks(draft: string, skills: ChatSkill[], recent: string[] = []): SlashPick[] {
  if (!/^\/\S*$/.test(draft)) return [];
  const q = draft.slice(1).toLowerCase();
  const pick = (s: ChatSkill, group?: string): SlashPick => ({ name: `/${s.name}`, hint: s.description ?? "Skill", insert: `Use the ${s.name} skill: `, skill: s.name, ...(group ? { group } : {}) });
  if (!q) {
    const used = recent.flatMap((n) => { const s = skills.find((x) => x.name === n); return s ? [pick(s, "Recent")] : []; });
    const rest = skills.filter((s) => !recent.includes(s.name)).map((s) => pick(s, s.source ?? "Skills"))
      .sort((a, b) => sourceRank(a.group!) - sourceRank(b.group!) || a.group!.localeCompare(b.group!) || a.name.localeCompare(b.name));
    return [...COMMANDS.map((c) => ({ ...c, group: "Commands" })), ...used, ...rest];
  }
  const all = [...COMMANDS, ...skills.map((s) => pick(s))];
  // Names (or the part after plugin:) that start with the text come first; then any that contain it.
  const rank = (n: string) => (n.startsWith(q) || n.split(":").pop()!.startsWith(q) ? 0 : n.includes(q) ? 1 : 2);
  return all.map((p) => ({ p, r: rank(p.name.slice(1).toLowerCase()) })).filter((x) => x.r < 2)
    .sort((a, b) => a.r - b.r).map((x) => x.p).slice(0, 20);
}

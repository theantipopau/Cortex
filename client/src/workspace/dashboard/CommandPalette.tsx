import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";

export interface Command { id: string; label: string; hint?: string; group: string; run: () => void }

/** Every word typed must appear in the label, hint or group (any order, any case). */
export function matchCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  return commands.filter((c) => {
    const text = `${c.label} ${c.hint ?? ""} ${c.group}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Ctrl+K: type to find an action, arrows to move, Enter to run, Esc to close. */
export function CommandPalette({ commands }: { commands: Command[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => matchCommands(commands, query).slice(0, 12), [commands, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((v) => !v); setQuery(""); setIndex(0); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => { setIndex(0); }, [query]);
  if (!open) return null;

  const run = (c: Command | undefined) => { if (!c) return; setOpen(false); c.run(); };
  return (
    <div className="dash-palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="dash-palette" role="dialog" aria-label="Command palette">
        <label className="dash-palette-input"><Search size={15} aria-hidden="true" />
          <input ref={input} value={query} placeholder="Answer D-29, open a job, switch tab..." aria-label="Search commands"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(shown.length - 1, i + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); run(shown[index]); }
            }} />
          <kbd>Esc</kbd>
        </label>
        <ul role="listbox" aria-label="Commands">
          {shown.length === 0 && <li className="dash-palette-empty">Nothing matches</li>}
          {shown.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === index}>
              <button type="button" className={i === index ? "is-active" : ""} onMouseEnter={() => setIndex(i)} onClick={() => run(c)}>
                <span className="dash-palette-group">{c.group}</span>
                <span className="truncate">{c.label}</span>
                {c.hint && <small className="truncate">{c.hint}</small>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

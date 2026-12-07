import { X } from "lucide-react";

/** The @word that ends at the caret, if any: "look at @sha|" -> { start: 8, query: "sha" }. An email is not one. */
export function atQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return m ? { start: m.index + m[1]!.length, query: m[2]! } : null;
}

/** The draft with one picture's "[image: path]" (and the space after it) taken out. */
export const removeImage = (draft: string, path: string) => draft.split(`[image: ${path}] `).join("").split(`[image: ${path}]`).join("");

export type Picture = { path: string; url: string };
const name = (p: string) => p.split("/").pop() || p;

/** Pasted pictures above the box until the message is sent (3.1.6 chat v2). */
export function PictureChips({ pictures, onRemove }: { pictures: Picture[]; onRemove: (p: Picture) => void }) {
  if (!pictures.length) return null;
  return (
    <div className="chat-pictures">
      {pictures.map((p) => (
        <span key={p.path} className="chat-picture" title={p.path}>
          <img src={p.url} alt={name(p.path)} />
          <button type="button" aria-label={`Remove ${name(p.path)}`} onClick={() => onRemove(p)}><X size={11} /></button>
        </span>
      ))}
    </div>
  );
}

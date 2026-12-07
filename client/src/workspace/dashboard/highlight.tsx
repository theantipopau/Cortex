import type { ReactNode } from "react";

// ponytail: one-line regex tokenizer (comments, strings, numbers, keywords) for JS/TS, Python, C++ and shell.
// Block comments and strings spanning lines are not tracked; swap in a real highlighter if that matters.
const KEYWORDS = new Set((
  "const let var function return if else for while do switch case break continue new class extends import from export default "
  + "async await try catch finally throw typeof instanceof in of void null undefined true false this super yield static public private "
  + "protected interface type enum implements readonly def lambda None True False elif pass with as raise except global nonlocal and or not is "
  + "struct namespace using template typename auto virtual override nullptr include define unsigned int float double bool char"
).split(" "));
const TOKEN = /(\/\/.*$|#(?!include|define|pragma).*$|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;

/** One line of code as coloured spans; plain text when nothing matches. React elements only, never HTML. */
export function highlightLine(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(TOKEN)) {
    const t = m[0];
    const at = m.index ?? 0;
    const cls = t.startsWith("//") || t.startsWith("/*") || t.startsWith("#") ? "hl-com"
      : /^["'`]/.test(t) ? "hl-str"
        : /^\d/.test(t) ? "hl-num"
          : KEYWORDS.has(t) ? "hl-kw" : null;
    if (!cls) continue;
    if (at > last) out.push(line.slice(last, at));
    out.push(<span key={k++} className={cls}>{t}</span>);
    last = at + t.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

/** Whole block, line by line. */
export function highlightCode(code: string): ReactNode[] {
  return code.split("\n").flatMap((line, i) => (i ? ["\n", ...highlightLine(line)] : highlightLine(line)));
}
